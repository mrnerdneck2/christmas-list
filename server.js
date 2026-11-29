// Family Wishlist — Express + Postgres
// The one rule: a list owner never receives claim, chip-in or suggestion data
// about their own list. That filtering happens here, on the server.

const express = require('express');
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const path = require('path');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

const PORT = process.env.PORT || 3000;
const DATABASE_URL = process.env.DATABASE_URL;
const TOKEN_SECRET = process.env.TOKEN_SECRET;
if (!DATABASE_URL || !TOKEN_SECRET) {
  console.error('Set DATABASE_URL and TOKEN_SECRET (see .env.example).');
  process.exit(1);
}

const isLocalDb = /@(localhost|127\.0\.0\.1)[:/]/.test(DATABASE_URL) || /host=\/tmp/.test(DATABASE_URL);
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: isLocalDb || process.env.PGSSL === 'off' ? false : { rejectUnauthorized: false },
  max: 5,
});
const q = (text, params) => pool.query(text, params);

// ---------- schema (created on boot; safe to run every start) ----------
const SCHEMA = `
create table if not exists wl_users (
  id uuid primary key,
  email text unique not null,
  name text not null,
  pass_hash text not null,
  created_at timestamptz not null default now()
);
alter table wl_users add column if not exists sizes jsonb not null default '{}'::jsonb;
create table if not exists wl_groups (
  id uuid primary key,
  name text not null,
  join_code text unique not null,
  owner_id uuid not null references wl_users(id),
  created_at timestamptz not null default now()
);
create table if not exists wl_memberships (
  group_id uuid not null references wl_groups(id) on delete cascade,
  user_id uuid not null references wl_users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
create table if not exists wl_photos (
  id uuid primary key,
  user_id uuid not null references wl_users(id) on delete cascade,
  mime text not null,
  data bytea not null,
  created_at timestamptz not null default now()
);
create table if not exists wl_items (
  id uuid primary key,
  owner_id uuid not null references wl_users(id) on delete cascade,
  suggested_by uuid references wl_users(id) on delete set null,
  is_suggestion boolean not null default false,
  name text not null,
  url text,
  price_cents integer,
  priority smallint not null default 2,
  notes text,
  quantity integer not null default 1,
  photo_id uuid references wl_photos(id) on delete set null,
  image_url text,
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists wl_items_owner on wl_items(owner_id);
create table if not exists wl_claims (
  id uuid primary key,
  item_id uuid not null references wl_items(id) on delete cascade,
  user_id uuid not null references wl_users(id) on delete cascade,
  kind text not null check (kind in ('claim','chip')),
  quantity integer not null default 1,
  amount_cents integer,
  purchased boolean not null default false,
  created_at timestamptz not null default now(),
  unique (item_id, user_id)
);
create index if not exists wl_claims_user on wl_claims(user_id);
create table if not exists wl_login_links (
  token text primary key,
  user_id uuid not null references wl_users(id) on delete cascade,
  expires_at timestamptz not null
);
`;

// ---------- helpers ----------
const uuid = () => crypto.randomUUID();
const isUuid = (s) => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const TOKEN_DAYS = 180;
function makeToken(userId) {
  const exp = Date.now() + TOKEN_DAYS * 864e5;
  const body = `${userId}.${exp}`;
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}
function verifyToken(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [userId, exp, sig] = parts;
  const expect = crypto.createHmac('sha256', TOKEN_SECRET).update(`${userId}.${exp}`).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (!(Number(exp) > Date.now()) || !isUuid(userId)) return null;
  return userId;
}

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function makeJoinCode() {
  const bytes = crypto.randomBytes(8);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

function cleanText(v, max, { required = false, field = 'Field' } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw new HttpError(400, `${field} is required.`);
    return null;
  }
  if (typeof v !== 'string') throw new HttpError(400, `${field} must be text.`);
  const s = v.trim();
  if (!s) { if (required) throw new HttpError(400, `${field} is required.`); return null; }
  if (s.length > max) throw new HttpError(400, `${field} is too long (max ${max} characters).`);
  return s;
}
function cleanUrl(v, field = 'Link') {
  const s = cleanText(v, 2000, { field });
  if (!s) return null;
  let u;
  try { u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`); } catch { throw new HttpError(400, `${field} is not a valid web address.`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new HttpError(400, `${field} must start with http or https.`);
  return u.toString();
}
function cleanInt(v, { min, max, field, fallback = null }) {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${field} must be a whole number from ${min} to ${max}.`);
  return n;
}

async function sharesGroup(a, b) {
  if (a === b) return true;
  const r = await q(
    `select 1 from wl_memberships m1 join wl_memberships m2 on m1.group_id = m2.group_id
     where m1.user_id = $1 and m2.user_id = $2 limit 1`, [a, b]);
  return r.rowCount > 0;
}

// tiny in-memory rate limiter for auth and link-fetch routes
const hits = new Map();
function rateLimit(max, windowMs) {
  return (req, res, next) => {
    const key = `${req.path}|${req.ip}`;
    const now = Date.now();
    const rec = hits.get(key);
    if (!rec || rec.reset < now) { hits.set(key, { n: 1, reset: now + windowMs }); return next(); }
    if (++rec.n > max) return res.status(429).json({ error: 'Too many tries. Wait a few minutes and try again.' });
    next();
  };
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset < now) hits.delete(k); }, 6e4).unref();

// ---------- app ----------
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '3mb' }));
app.get('/health', (req, res) => res.json({ ok: true }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '5m' }));

const api = express.Router();
app.use('/api', api);

async function auth(req, res, next) {
  try {
    const h = req.headers.authorization || '';
    const userId = verifyToken(h.startsWith('Bearer ') ? h.slice(7) : '');
    if (!userId) throw new HttpError(401, 'Sign in to continue.');
    const r = await q('select id, name, email, sizes from wl_users where id = $1', [userId]);
    if (!r.rowCount) throw new HttpError(401, 'Sign in to continue.');
    req.user = r.rows[0];
    next();
  } catch (e) { next(e); }
}

async function joinByCode(userId, code) {
  const c = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const g = await q('select id, name from wl_groups where join_code = $1', [c]);
  if (!g.rowCount) throw new HttpError(404, 'That invite code doesn’t match a family. Check it and try again.');
  await q('insert into wl_memberships (group_id, user_id) values ($1, $2) on conflict do nothing', [g.rows[0].id, userId]);
  return g.rows[0];
}

// ----- auth -----
api.post('/auth/signup', rateLimit(20, 15 * 6e4), wrap(async (req, res) => {
  const name = cleanText(req.body.name, 60, { required: true, field: 'Name' });
  const email = cleanText(req.body.email, 200, { required: true, field: 'Email' }).toLowerCase();
  const password = String(req.body.password || '');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  if (password.length < 6) throw new HttpError(400, 'Use a password with at least 6 characters.');
  const exists = await q('select 1 from wl_users where email = $1', [email]);
  if (exists.rowCount) throw new HttpError(409, 'That email already has an account. Sign in instead.');
  const id = uuid();
  await q('insert into wl_users (id, email, name, pass_hash) values ($1,$2,$3,$4)', [id, email, name, await bcrypt.hash(password, 10)]);
  let joined = null;
  if (req.body.joinCode) { try { joined = await joinByCode(id, req.body.joinCode); } catch { /* account still created */ } }
  res.json({ token: makeToken(id), joined });
}));

api.post('/auth/login', rateLimit(20, 15 * 6e4), wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const r = await q('select id, pass_hash from wl_users where email = $1', [email]);
  const ok = r.rowCount && await bcrypt.compare(String(req.body.password || ''), r.rows[0].pass_hash);
  if (!ok) throw new HttpError(401, 'That email and password don’t match.');
  res.json({ token: makeToken(r.rows[0].id) });
}));

// Sign-in link made by a family organizer (for relatives who forget passwords)
api.post('/auth/link', rateLimit(30, 15 * 6e4), wrap(async (req, res) => {
  const r = await q('select user_id from wl_login_links where token = $1 and expires_at > now()', [String(req.body.token || '')]);
  if (!r.rowCount) throw new HttpError(401, 'This sign-in link has expired. Ask your family organizer for a new one.');
  res.json({ token: makeToken(r.rows[0].user_id) });
}));

api.use(auth);

api.post('/auth/password', wrap(async (req, res) => {
  const password = String(req.body.password || '');
  if (password.length < 6) throw new HttpError(400, 'Use a password with at least 6 characters.');
  await q('update wl_users set pass_hash = $1 where id = $2', [await bcrypt.hash(password, 10), req.user.id]);
  res.json({ ok: true });
}));

api.get('/me', wrap(async (req, res) => {
  const g = await q(
    `select g.id, g.name, g.owner_id = $1 as is_owner
     from wl_groups g join wl_memberships m on m.group_id = g.id
     where m.user_id = $1 order by g.created_at`, [req.user.id]);
  res.json({ user: req.user, groups: g.rows });
}));

// Clothing sizes people share with their family. Free text so "32x30" or "10.5 wide" both work.
const SIZE_KEYS = ['shirt', 'hoodie', 'shorts', 'waist', 'shoe', 'pants'];
function cleanSizes(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'Sizes couldn\u2019t be read.');
  const out = {};
  for (const k of SIZE_KEYS) { const v = cleanText(input[k], 20, { field: 'Size' }); if (v) out[k] = v; }
  return out;
}

api.patch('/me', wrap(async (req, res) => {
  const has = (k) => Object.prototype.hasOwnProperty.call(req.body, k);
  if (!has('name') && !has('sizes')) throw new HttpError(400, 'Nothing to save.');
  if (has('name')) await q('update wl_users set name = $1 where id = $2', [cleanText(req.body.name, 60, { required: true, field: 'Name' }), req.user.id]);
  if (has('sizes')) await q('update wl_users set sizes = $1::jsonb where id = $2', [JSON.stringify(cleanSizes(req.body.sizes)), req.user.id]);
  res.json({ ok: true });
}));

// ----- groups -----
api.post('/groups', wrap(async (req, res) => {
  const name = cleanText(req.body.name, 60, { required: true, field: 'Family name' });
  const id = uuid();
  await q('insert into wl_groups (id, name, join_code, owner_id) values ($1,$2,$3,$4)', [id, name, makeJoinCode(), req.user.id]);
  await q('insert into wl_memberships (group_id, user_id) values ($1,$2)', [id, req.user.id]);
  res.json({ id, name });
}));

api.post('/groups/join', rateLimit(30, 15 * 6e4), wrap(async (req, res) => {
  res.json(await joinByCode(req.user.id, req.body.code));
}));

async function requireMember(groupId, userId) {
  if (!isUuid(groupId)) throw new HttpError(404, 'Family not found.');
  const r = await q(
    `select g.id, g.name, g.join_code, g.owner_id from wl_groups g
     join wl_memberships m on m.group_id = g.id and m.user_id = $2 where g.id = $1`, [groupId, userId]);
  if (!r.rowCount) throw new HttpError(404, 'Family not found.');
  return r.rows[0];
}

api.get('/groups/:id', wrap(async (req, res) => {
  const g = await requireMember(req.params.id, req.user.id);
  // item_count: for other people it includes suggestions; for yourself it never does.
  // open_count (nothing claimed yet) is only computed for other people.
  const m = await q(
    `select u.id, u.name,
       (select count(*)::int from wl_items i where i.owner_id = u.id and i.deleted_at is null
          and (u.id <> $2 or i.is_suggestion = false)) as item_count,
       case when u.id = $2 then null else
         (select count(*)::int from wl_items i where i.owner_id = u.id and i.deleted_at is null
            and not exists (select 1 from wl_claims c where c.item_id = i.id)) end as open_count
     from wl_memberships ms join wl_users u on u.id = ms.user_id
     where ms.group_id = $1 order by lower(u.name)`, [g.id, req.user.id]);
  res.json({
    id: g.id, name: g.name, join_code: g.join_code, is_owner: g.owner_id === req.user.id, owner_id: g.owner_id,
    members: m.rows.map((r) => ({ ...r, is_me: r.id === req.user.id })),
  });
}));

async function requireOwner(groupId, userId) {
  const g = await requireMember(groupId, userId);
  if (g.owner_id !== userId) throw new HttpError(403, 'Only the family organizer can do that.');
  return g;
}

api.post('/groups/:id/code', wrap(async (req, res) => {
  const g = await requireOwner(req.params.id, req.user.id);
  const code = makeJoinCode();
  await q('update wl_groups set join_code = $1 where id = $2', [code, g.id]);
  res.json({ join_code: code });
}));

api.post('/groups/:id/login-link', wrap(async (req, res) => {
  const g = await requireOwner(req.params.id, req.user.id);
  const target = req.body.userId;
  const m = isUuid(target) && await q('select 1 from wl_memberships where group_id = $1 and user_id = $2', [g.id, target]);
  if (!m || !m.rowCount) throw new HttpError(404, 'That person isn’t in this family.');
  const token = crypto.randomBytes(24).toString('base64url');
  await q(`insert into wl_login_links (token, user_id, expires_at) values ($1,$2, now() + interval '7 days')`, [token, target]);
  res.json({ token });
}));

api.delete('/groups/:id/members/:userId', wrap(async (req, res) => {
  const g = await requireMember(req.params.id, req.user.id);
  const target = req.params.userId;
  if (target !== req.user.id && g.owner_id !== req.user.id) throw new HttpError(403, 'Only the family organizer can remove people.');
  if (target === g.owner_id) throw new HttpError(400, 'The organizer can’t leave their own family.');
  await q('delete from wl_memberships where group_id = $1 and user_id = $2', [g.id, target]);
  res.json({ ok: true });
}));

// ----- photos -----
api.post('/photos', wrap(async (req, res) => {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body.dataUrl || ''));
  if (!m) throw new HttpError(400, 'That photo couldn’t be read. Try a JPG or PNG.');
  const data = Buffer.from(m[2], 'base64');
  if (data.length > 1.5 * 1024 * 1024) throw new HttpError(413, 'That photo is too large.');
  const id = uuid();
  await q('insert into wl_photos (id, user_id, mime, data) values ($1,$2,$3,$4)', [id, req.user.id, m[1], data]);
  res.json({ id });
}));

// ----- items -----
const ITEM_COLS = 'id, owner_id, suggested_by, is_suggestion, name, url, price_cents, priority, notes, quantity, photo_id, image_url, deleted_at, created_at';
const photoUrl = (i) => (i.photo_id ? `/photos/${i.photo_id}` : i.image_url || null);

// What the list owner gets: no claims, no chip-ins, no suggestions. Ever.
const ownerView = (i) => ({
  id: i.id, name: i.name, url: i.url, price_cents: i.price_cents, priority: i.priority,
  notes: i.notes, quantity: i.quantity, photo: photoUrl(i), image_url: i.image_url, photo_id: i.photo_id,
});

function itemFields(body, existing) {
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  const out = {};
  out.name = has('name') || !existing ? cleanText(body.name, 140, { required: true, field: 'Gift name' }) : existing.name;
  out.url = has('url') ? cleanUrl(body.url) : existing ? existing.url : null;
  out.price_cents = has('price_cents') ? cleanInt(body.price_cents, { min: 0, max: 10000000, field: 'Price' }) : existing ? existing.price_cents : null;
  out.priority = has('priority') ? cleanInt(body.priority, { min: 1, max: 3, field: 'Priority', fallback: 2 }) : existing ? existing.priority : 2;
  out.notes = has('notes') ? cleanText(body.notes, 600, { field: 'Notes' }) : existing ? existing.notes : null;
  out.quantity = has('quantity') ? cleanInt(body.quantity, { min: 1, max: 99, field: 'Quantity', fallback: 1 }) : existing ? existing.quantity : 1;
  out.image_url = has('image_url') ? cleanUrl(body.image_url, 'Image link') : existing ? existing.image_url : null;
  out.photo_id = has('photo_id') ? (body.photo_id === null || body.photo_id === '' ? null : body.photo_id) : existing ? existing.photo_id : null;
  if (out.photo_id !== null && !isUuid(out.photo_id)) throw new HttpError(400, 'Photo not found.');
  return out;
}

api.get('/users/:id/items', wrap(async (req, res) => {
  const ownerId = req.params.id;
  if (!isUuid(ownerId) || !(await sharesGroup(req.user.id, ownerId))) throw new HttpError(404, 'List not found.');
  const owner = (await q('select id, name, sizes from wl_users where id = $1', [ownerId])).rows[0];

  if (ownerId === req.user.id) {
    const r = await q(
      `select ${ITEM_COLS} from wl_items where owner_id = $1 and is_suggestion = false and deleted_at is null
       order by priority, created_at`, [ownerId]);
    return res.json({ owner, mine: true, items: r.rows.map(ownerView) });
  }

  const r = await q(
    `select i.*, s.name as suggester_name from wl_items i left join wl_users s on s.id = i.suggested_by
     where i.owner_id = $1 and i.deleted_at is null order by i.priority, i.created_at`, [ownerId]);
  const ids = r.rows.map((i) => i.id);
  const c = ids.length ? await q(
    `select c.id, c.item_id, c.user_id, c.kind, c.quantity, c.amount_cents, c.purchased, u.name
     from wl_claims c join wl_users u on u.id = c.user_id where c.item_id = any($1::uuid[]) order by c.created_at`, [ids]) : { rows: [] };
  const byItem = new Map();
  for (const row of c.rows) {
    if (!byItem.has(row.item_id)) byItem.set(row.item_id, []);
    byItem.get(row.item_id).push({
      id: row.id, kind: row.kind, quantity: row.quantity, amount_cents: row.amount_cents,
      purchased: row.purchased, user: { id: row.user_id, name: row.name }, mine: row.user_id === req.user.id,
    });
  }
  res.json({
    owner, mine: false,
    items: r.rows.map((i) => {
      const claims = byItem.get(i.id) || [];
      return {
        ...ownerView(i),
        is_suggestion: i.is_suggestion,
        suggested_by: i.is_suggestion ? { id: i.suggested_by, name: i.suggester_name || 'Someone', mine: i.suggested_by === req.user.id } : null,
        claims,
        claimed_qty: claims.filter((x) => x.kind === 'claim').reduce((n, x) => n + x.quantity, 0),
        chipped_cents: claims.filter((x) => x.kind === 'chip').reduce((n, x) => n + (x.amount_cents || 0), 0),
      };
    }),
  });
}));

// Add to your own list, or (with ownerId) secretly suggest a gift for someone else.
api.post('/items', wrap(async (req, res) => {
  const ownerId = req.body.ownerId || req.user.id;
  const isSuggestion = ownerId !== req.user.id;
  if (!isUuid(ownerId) || !(await sharesGroup(req.user.id, ownerId))) throw new HttpError(404, 'List not found.');
  const f = itemFields(req.body, null);
  const id = uuid();
  await q(
    `insert into wl_items (id, owner_id, suggested_by, is_suggestion, name, url, price_cents, priority, notes, quantity, photo_id, image_url)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id, ownerId, isSuggestion ? req.user.id : null, isSuggestion, f.name, f.url, f.price_cents, f.priority, f.notes, f.quantity, f.photo_id, f.image_url]);
  res.json({ id });
}));

// An item you may edit: your own (non-suggestion) item, or a suggestion you made.
// Anything else — including suggestions on your own list — is a plain 404.
async function editableItem(itemId, userId) {
  if (!isUuid(itemId)) throw new HttpError(404, 'Gift not found.');
  const r = await q(`select ${ITEM_COLS} from wl_items where id = $1 and deleted_at is null`, [itemId]);
  const i = r.rows[0];
  const ok = i && ((!i.is_suggestion && i.owner_id === userId) || (i.is_suggestion && i.suggested_by === userId));
  if (!ok) throw new HttpError(404, 'Gift not found.');
  return i;
}

api.patch('/items/:id', wrap(async (req, res) => {
  const i = await editableItem(req.params.id, req.user.id);
  const f = itemFields(req.body, i);
  await q(
    `update wl_items set name=$2, url=$3, price_cents=$4, priority=$5, notes=$6, quantity=$7, photo_id=$8, image_url=$9 where id=$1`,
    [i.id, f.name, f.url, f.price_cents, f.priority, f.notes, f.quantity, f.photo_id, f.image_url]);
  res.json({ ok: true });
}));

api.delete('/items/:id', wrap(async (req, res) => {
  const i = await editableItem(req.params.id, req.user.id);
  // If someone already claimed it, keep the row so their shopping list can warn them.
  const claimed = await q('select 1 from wl_claims where item_id = $1 limit 1', [i.id]);
  if (claimed.rowCount) await q('update wl_items set deleted_at = now() where id = $1', [i.id]);
  else await q('delete from wl_items where id = $1', [i.id]);
  res.json({ ok: true });
}));

// An item you may claim: on the list of someone you share a family with, and not your own.
async function claimableItem(itemId, userId) {
  if (!isUuid(itemId)) throw new HttpError(404, 'Gift not found.');
  const r = await q(`select ${ITEM_COLS} from wl_items where id = $1 and deleted_at is null`, [itemId]);
  const i = r.rows[0];
  if (!i || i.owner_id === userId || !(await sharesGroup(userId, i.owner_id))) throw new HttpError(404, 'Gift not found.');
  return i;
}

api.post('/items/:id/claim', wrap(async (req, res) => {
  const i = await claimableItem(req.params.id, req.user.id);
  const qty = cleanInt(req.body.quantity, { min: 1, max: 99, field: 'Quantity', fallback: 1 });
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('select 1 from wl_items where id = $1 for update', [i.id]);
    const others = (await client.query('select kind, quantity from wl_claims where item_id = $1 and user_id <> $2', [i.id, req.user.id])).rows;
    if (others.some((c) => c.kind === 'chip')) throw new HttpError(409, 'This is already a group gift. Chip in instead.');
    const taken = others.reduce((n, c) => n + c.quantity, 0);
    if (taken + qty > i.quantity) throw new HttpError(409, taken >= i.quantity ? 'Someone else just claimed this.' : `Only ${i.quantity - taken} left to claim.`);
    await client.query(
      `insert into wl_claims (id, item_id, user_id, kind, quantity) values ($1,$2,$3,'claim',$4)
       on conflict (item_id, user_id) do update set kind = 'claim', quantity = excluded.quantity, amount_cents = null`,
      [uuid(), i.id, req.user.id, qty]);
    await client.query('commit');
  } catch (e) { await client.query('rollback'); throw e; } finally { client.release(); }
  res.json({ ok: true });
}));

api.post('/items/:id/chip', wrap(async (req, res) => {
  const i = await claimableItem(req.params.id, req.user.id);
  const amount = cleanInt(req.body.amount_cents, { min: 1, max: 10000000, field: 'Amount' });
  if (amount === null) throw new HttpError(400, 'Enter how much you’re chipping in.');
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('select 1 from wl_items where id = $1 for update', [i.id]);
    const others = (await client.query('select kind from wl_claims where item_id = $1 and user_id <> $2', [i.id, req.user.id])).rows;
    if (others.some((c) => c.kind === 'claim')) throw new HttpError(409, 'Someone is already buying this on their own.');
    await client.query(
      `insert into wl_claims (id, item_id, user_id, kind, quantity, amount_cents) values ($1,$2,$3,'chip',1,$4)
       on conflict (item_id, user_id) do update set kind = 'chip', quantity = 1, amount_cents = excluded.amount_cents`,
      [uuid(), i.id, req.user.id, amount]);
    await client.query('commit');
  } catch (e) { await client.query('rollback'); throw e; } finally { client.release(); }
  res.json({ ok: true });
}));

api.patch('/claims/:id', wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw new HttpError(404, 'Claim not found.');
  const r = await q('update wl_claims set purchased = $1 where id = $2 and user_id = $3', [!!req.body.purchased, req.params.id, req.user.id]);
  if (!r.rowCount) throw new HttpError(404, 'Claim not found.');
  res.json({ ok: true });
}));

api.delete('/claims/:id', wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw new HttpError(404, 'Claim not found.');
  const r = await q('delete from wl_claims where id = $1 and user_id = $2 returning item_id', [req.params.id, req.user.id]);
  if (!r.rowCount) throw new HttpError(404, 'Claim not found.');
  // tidy up a removed item once its last claim is gone
  await q(`delete from wl_items i where i.id = $1 and i.deleted_at is not null and not exists (select 1 from wl_claims c where c.item_id = i.id)`, [r.rows[0].item_id]);
  res.json({ ok: true });
}));

// ----- shopping: everything I've claimed or chipped in on -----
api.get('/shopping', wrap(async (req, res) => {
  const r = await q(
    `select c.id as claim_id, c.kind, c.quantity as claim_qty, c.amount_cents, c.purchased,
            i.id, i.name, i.url, i.price_cents, i.quantity, i.photo_id, i.image_url, i.deleted_at, i.notes,
            o.id as owner_id, o.name as owner_name,
            (select coalesce(sum(c2.amount_cents),0)::int from wl_claims c2 where c2.item_id = i.id and c2.kind = 'chip') as chipped_cents
     from wl_claims c join wl_items i on i.id = c.item_id join wl_users o on o.id = i.owner_id
     where c.user_id = $1 order by lower(o.name), i.created_at`, [req.user.id]);
  res.json({
    items: r.rows.map((x) => ({
      claim_id: x.claim_id, kind: x.kind, claim_qty: x.claim_qty, amount_cents: x.amount_cents, purchased: x.purchased,
      item: { id: x.id, name: x.name, url: x.url, price_cents: x.price_cents, quantity: x.quantity, notes: x.notes, photo: photoUrl(x), removed: !!x.deleted_at },
      owner: { id: x.owner_id, name: x.owner_name },
      chipped_cents: x.chipped_cents,
      my_cost_cents: x.kind === 'chip' ? x.amount_cents : x.price_cents === null ? null : x.price_cents * x.claim_qty,
    })),
  });
}));

// ----- fill details from a product link -----
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('::ffff:');
}
async function assertPublicHost(u) {
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new HttpError(400, 'That link can’t be read.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => []);
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new HttpError(400, 'That link can’t be read.');
}
const decodeEntities = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
function metaContent(html, keys) {
  for (const key of keys) {
    const k = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${k}["'][^>]*content=["']([^"']+)["']`, 'i').exec(html)
      || new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name|itemprop)=["']${k}["']`, 'i').exec(html);
    if (m) return decodeEntities(m[1]).trim();
  }
  return null;
}
// Pull a Product out of schema.org JSON-LD, which most stores embed for search engines.
function findProduct(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return null;
  if (Array.isArray(node)) { for (const n of node) { const p = findProduct(n, depth + 1); if (p) return p; } return null; }
  const type = [].concat(node['@type'] || []).map(String);
  if (type.some((t) => /^(Product|ProductGroup|IndividualProduct|Book|Movie|VideoGame)$/i.test(t))) return node;
  for (const key of ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement', 'item']) {
    const p = findProduct(node[key], depth + 1); if (p) return p;
  }
  return null;
}
function jsonLdProduct(html) {
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    try {
      const p = findProduct(JSON.parse(m[1].trim()));
      if (!p) continue;
      const img = [].concat(p.image || [])[0];
      const offers = [].concat(p.offers || []).flatMap((o) => (o && o.offers ? [o, ...[].concat(o.offers)] : [o])).filter(Boolean);
      let price = null;
      for (const o of offers) {
        const spec = [].concat(o.priceSpecification || [])[0] || {};
        price = o.price ?? o.lowPrice ?? spec.price ?? null;
        if (price !== null && price !== '') break;
      }
      return { name: typeof p.name === 'string' ? p.name : null, image: typeof img === 'string' ? img : img && (img.url || img.contentUrl) || null, price };
    } catch { /* malformed block; try the next one */ }
  }
  return null;
}
const stripTags = (s) => decodeEntities(String(s).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
function tidyTitle(t) {
  if (!t) return null;
  let s = t.replace(/\s+/g, ' ').trim();
  s = s.replace(/^Amazon\.com\s*[:|-]\s*/i, '').replace(/\s*[:|]\s*Amazon\.com.*$/i, '');
  // drop a trailing " | Store Name" / " - Store Name" when what's left is still a real title
  const cut = s.replace(/\s+[|–—-]\s+[^|–—-]{2,30}$/, '');
  if (cut.length >= 12) s = cut;
  return s.slice(0, 140) || null;
}
const BLOCKED = /robot check|captcha|access denied|are you a (human|robot)|just a moment|verify you are human|pardon our interruption|request blocked|attention required/i;

function parseProductPage(html, baseUrl) {
  const pageTitle = (/<title[^>]*>([^<]{1,300})<\/title>/i.exec(html) || [])[1] || '';
  const ld = jsonLdProduct(html) || {};

  // name
  const amazonTitle = (/<span[^>]+id=["']productTitle["'][^>]*>([\s\S]{1,600}?)<\/span>/i.exec(html) || [])[1];
  let title = ld.name || (amazonTitle && stripTags(amazonTitle)) || metaContent(html, ['og:title', 'twitter:title']) || decodeEntities(pageTitle);

  // image
  let image = ld.image
    || (/data-old-hires=["'](https?:[^"']+)["']/i.exec(html) || [])[1]
    || (/"hiRes"\s*:\s*"(https?:[^"]+)"/.exec(html) || [])[1]
    || (/<img[^>]+id=["']landingImage["'][^>]*\ssrc=["'](https?:[^"']+)["']/i.exec(html) || [])[1]
    || (/data-a-dynamic-image=["']\{(?:&quot;|")(https?:[^"&]+)/i.exec(html) || [])[1]
    || (/"(?:large|mainUrl|primaryImage|primary_image_url|imageUrl|image_url)"\s*:\s*"(https?:[^"]+\.(?:jpe?g|png|webp)[^"]*)"/i.exec(html) || [])[1]
    || (/<link[^>]+rel=["']image_src["'][^>]*href=["']([^"']+)["']/i.exec(html) || [])[1]
    || metaContent(html, ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src', 'image']);
  if (image) { try { image = new URL(decodeEntities(image), baseUrl).toString(); } catch { image = null; } }
  if (image && !/^https?:/i.test(image)) image = null;

  // price
  let price = ld.price ?? metaContent(html, ['product:price:amount', 'og:price:amount', 'product:sale_price:amount', 'price', 'twitter:data1']);
  if (price === null || price === '') {
    const m = /"priceAmount"\s*:\s*"?(\d{1,7}(?:\.\d{1,2})?)/.exec(html)
      || /<span[^>]+class=["'][^"']*a-offscreen[^"']*["'][^>]*>\s*\$\s*([\d,]{1,9}(?:\.\d{2})?)/i.exec(html)
      || /"(?:price|salePrice|currentPrice|current_retail)"\s*:\s*"?\$?(\d{1,7}(?:\.\d{1,2})?)"?/.exec(html)
      || /itemprop=["']price["'][^>]*>\s*\$?\s*([\d,]{1,9}(?:\.\d{2})?)/i.exec(html);
    if (m) price = m[1];
  }
  const n = price === null || price === undefined ? NaN : Number(String(price).replace(/[^0-9.]/g, ''));
  const out = {
    name: tidyTitle(title ? stripTags(title) : null),
    image_url: image,
    price_cents: Number.isFinite(n) && n > 0 && n < 100000 ? Math.round(n * 100) : null,
  };
  // A bot-check page has a title but no product; don't pass its title off as a gift name.
  out.blocked = BLOCKED.test(pageTitle) || (!out.image_url && !out.price_cents && BLOCKED.test(html.slice(0, 4000)));
  if (out.blocked) out.name = null;
  return out;
}

const BROWSER_HEADERS = {
  // stores serve their full product page (with price and image data) to ordinary browsers
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'accept-language': 'en-US,en;q=0.9',
};
// fetch that refuses private addresses at every redirect hop
async function safeFetch(startUrl, headers, timeoutMs = 7000) {
  let url = startUrl, resp;
  for (let hop = 0; hop < 5; hop++) {
    await assertPublicHost(url);
    resp = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { ...BROWSER_HEADERS, ...headers } });
    const loc = resp.status >= 300 && resp.status < 400 && resp.headers.get('location');
    if (!loc) break;
    url = new URL(loc, url);
  }
  return { resp, url };
}
async function readCapped(resp, maxBytes) {
  const reader = resp.body.getReader();
  const chunks = []; let size = 0, over = false;
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); size += value.length; if (size > maxBytes) { over = true; break; } }
  reader.cancel().catch(() => {});
  return { data: Buffer.concat(chunks), over };
}
// Save the store's product image into our own photo table, so it keeps showing
// even if the store blocks other sites from displaying its images.
const IMAGE_TYPES = /^image\/(jpeg|png|webp|gif|avif)\b/i;
async function savePhotoFromUrl(imageUrl, pageUrl, userId) {
  try {
    const { resp } = await safeFetch(new URL(imageUrl), { accept: 'image/avif,image/webp,image/*,*/*;q=0.8', referer: pageUrl.origin + '/' }, 6000);
    const type = (IMAGE_TYPES.exec(resp.headers.get('content-type') || '') || [])[0];
    if (!resp.ok || !type) return null;
    const { data, over } = await readCapped(resp, 2.5 * 1024 * 1024);
    if (over || data.length < 200) return null;
    const id = uuid();
    await q('insert into wl_photos (id, user_id, mime, data) values ($1,$2,$3,$4)', [id, userId, type.toLowerCase(), data]);
    return id;
  } catch { return null; }
}

api.post('/unfurl', rateLimit(60, 15 * 6e4), wrap(async (req, res) => {
  try {
    const { resp, url } = await safeFetch(new URL(cleanUrl(req.body.url) || 'x:'), { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'upgrade-insecure-requests': '1' });
    if ([401, 403, 429, 503].includes(resp.status)) return res.json({ found: false, blocked: true });
    if (!resp.ok || !/html/i.test(resp.headers.get('content-type') || '')) return res.json({ found: false });
    const { data } = await readCapped(resp, 3e6);
    const info = parseProductPage(data.toString('utf8'), url);
    const photo_id = info.image_url ? await savePhotoFromUrl(info.image_url, url, req.user.id) : null;
    res.json({ found: !!(info.name || info.image_url || info.price_cents), ...info, photo_id });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    res.json({ found: false });
  }
}));

api.use((req, res) => res.status(404).json({ error: 'Not found.' }));

// photos are fetched by <img>, which can't send a token; ids are unguessable
app.get('/photos/:id', wrap(async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).end();
  const r = await q('select mime, data from wl_photos where id = $1', [req.params.id]);
  if (!r.rowCount) return res.status(404).end();
  res.set({ 'content-type': r.rows[0].mime, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' });
  res.end(r.rows[0].data);
}));

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err && err.code === '23503') return res.status(400).json({ error: 'That photo or person no longer exists.' });
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'That upload is too large.' });
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Bad request.' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on our end. Try again.' });
});

async function start() {
  await q(SCHEMA);
  return new Promise((resolve) => {
    const server = app.listen(PORT, '0.0.0.0', () => { console.log(`Family Wishlist listening on ${PORT}`); resolve(server); });
  });
}
if (require.main === module) start().catch((e) => { console.error(e); process.exit(1); });
module.exports = { app, start, pool, parseProductPage };
