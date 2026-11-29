/* Family Wishlist — client. Plain JS, hash routing, no build step. */
(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const view = $('#view'), tabs = $('#tabs'), sheet = $('#sheet'), toastEl = $('#toast');

  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* private mode */ } },
  };
  const state = { token: store.get('wl_token'), me: null, groups: [], groupId: store.get('wl_group') };

  // ---------- helpers ----------
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : null);
  const money = (c) => (c === null || c === undefined ? '' : '$' + (c % 100 === 0 ? (c / 100).toLocaleString() : (c / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })));
  const toCents = (v) => { const n = Number(String(v).replace(/[^0-9.]/g, '')); return String(v).trim() === '' || !Number.isFinite(n) ? null : Math.round(n * 100); };
  const first = (name) => String(name || '').trim().split(/\s+/)[0] || 'them';
  const possessive = (name) => (/s$/i.test(name) ? `${name}’` : `${name}’s`);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const PRIORITY = { 1: 'Must-have', 2: 'Would love', 3: 'Nice to have' };

  // ---------- illustrations (all drawn here; no image files to host) ----------
  const hash = (str) => { let h = 0; for (const ch of String(str)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; };
  const WRAPS = [
    { box: '#B4233A', lid: '#8E1A2D', rib: '#F1C766', pat: 'dots' },
    { box: '#1F5A46', lid: '#12382C', rib: '#E9EEF0', pat: 'stripes' },
    { box: '#F1C766', lid: '#D7A23B', rib: '#B4233A', pat: 'dots' },
    { box: '#2F6E8F', lid: '#215067', rib: '#FFFFFF', pat: 'stars' },
    { box: '#F6F1E7', lid: '#E4DCCB', rib: '#1F5A46', pat: 'stripes' },
    { box: '#7A2748', lid: '#5A1B35', rib: '#F1C766', pat: 'stars' },
  ];
  function giftArt(seed, cls = 'thumb') {
    const h = hash(seed), w = WRAPS[h % WRAPS.length], id = 'p' + (h % 100000);
    const ink = w.box === '#F6F1E7' || w.box === '#F1C766' ? 'rgba(18,56,44,.16)' : 'rgba(255,255,255,.2)';
    const pat = w.pat === 'dots' ? `<circle cx="5" cy="5" r="1.8" fill="${ink}"/>`
      : w.pat === 'stripes' ? `<path d="M-2 12 12 -2M4 14 14 4" stroke="${ink}" stroke-width="3"/>`
      : `<path d="M6 2l1.1 2.6 2.9.3-2.200 1.900.7 2.800L6 8.100 3.500 9.600l.7-2.800L2 4.900l2.900-.3z" fill="${ink}"/>`;
    return `<svg class="${cls} art" viewBox="0 0 72 72" role="img" aria-label="Wrapped present">
      <defs><pattern id="${id}" width="12" height="12" patternUnits="userSpaceOnUse">${pat}</pattern></defs>
      <rect width="72" height="72" rx="8" fill="#DCE7E3"/>
      <ellipse cx="36" cy="62" rx="24" ry="4" fill="#C3D3CD"/>
      <rect x="14" y="30" width="44" height="31" rx="3" fill="${w.box}"/><rect x="14" y="30" width="44" height="31" rx="3" fill="url(#${id})"/>
      <rect x="11" y="23" width="50" height="10" rx="3" fill="${w.lid}"/>
      <rect x="32" y="23" width="8" height="38" fill="${w.rib}"/>
      <path d="M36 23c-3-9-15-10-14-3 .6 4 8 4 14 3zM36 23c3-9 15-10 14-3-.6 4-8 4-14 3z" fill="${w.rib}"/>
      <circle cx="36" cy="22.5" r="3.2" fill="${w.rib}" stroke="${w.lid}" stroke-width=".8"/></svg>`;
  }
  const BAUBLES = ['#B4233A', '#1F5A46', '#D7A23B', '#2F6E8F', '#7A2748'];
  function ornament(name) {
    const c = BAUBLES[hash(name) % BAUBLES.length];
    return `<svg class="ornament" viewBox="0 0 48 56" aria-hidden="true">
      <path d="M24 2v6" stroke="#8A6A1F" stroke-width="2" stroke-linecap="round"/><rect x="18" y="7" width="12" height="7" rx="2" fill="#D7A23B"/>
      <circle cx="24" cy="33" r="21" fill="${c}"/><path d="M8 24c5-9 14-13 23-10" stroke="rgba(255,255,255,.35)" stroke-width="3" fill="none" stroke-linecap="round"/>
      <text x="24" y="40" text-anchor="middle" font-size="20" font-weight="800" fill="#fff" font-family="Bricolage Grotesque, system-ui, sans-serif">${esc(String(name).trim().charAt(0).toUpperCase())}</text></svg>`;
  }
  const tree = (x, y, k, fill) => `<g transform="translate(${x} ${y}) scale(${k})"><rect x="-3" y="38" width="6" height="10" fill="#5A3B22"/>
    <path d="M0 0 14 18H7l11 13H9l12 12H-21l12-12h-9L-7 18h-7z" fill="${fill}"/><path d="M0 0 6 8c-4 1-8 1-12 0zM-7 18c4 2 10 2 14 0l4 5c-7 2-15 2-22 0zM-9 31c6 2 12 2 18 0l5 5c-9 3-19 3-28 0z" fill="#fff" opacity=".9"/></g>`;
  const SCENE = `<svg class="scene" viewBox="0 0 390 230" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
    <rect width="390" height="230" fill="#12382C"/>
    <circle cx="318" cy="52" r="26" fill="#F6E7B8"/><circle cx="308" cy="46" r="26" fill="#12382C"/>
    ${[[30, 30], [78, 62], [130, 24], [178, 70], [222, 36], [262, 84], [352, 110], [60, 112], [204, 104], [300, 128], [104, 90], [20, 150], [370, 30]].map(([x, y], n) => `<circle cx="${x}" cy="${y}" r="${n % 3 ? 1.6 : 2.4}" fill="#fff" opacity="${n % 2 ? 0.9 : 0.55}"/>`).join('')}
    <path d="M0 176c60-26 130-26 200-6s130 16 190-8v68H0z" fill="#1F5A46"/>
    ${tree(62, 118, 1.5, '#2C7A5E')}${tree(128, 142, 0.95, '#256B52')}${tree(330, 128, 1.25, '#2C7A5E')}
    <path d="M0 198c70-22 150-20 215-4s120 12 175-6v42H0z" fill="#EAF0EE"/>
    <g transform="translate(206 150)"><rect x="0" y="22" width="40" height="30" rx="2" fill="#B4233A"/><rect x="-3" y="15" width="46" height="9" rx="2" fill="#8E1A2D"/><rect x="16" y="15" width="8" height="37" fill="#F1C766"/><path d="M20 15c-3-8-13-9-12-3 .5 3 7 4 12 3zM20 15c3-8 13-9 12-3-.5 3-7 4-12 3z" fill="#F1C766"/></g>
    <g transform="translate(250 168)"><rect x="0" y="12" width="30" height="22" rx="2" fill="#F1C766"/><rect x="-2" y="7" width="34" height="7" rx="2" fill="#D7A23B"/><rect x="12" y="7" width="6" height="27" fill="#B4233A"/></g>
    <g transform="translate(176 172)"><rect x="0" y="10" width="26" height="20" rx="2" fill="#2F6E8F"/><rect x="-2" y="5" width="30" height="7" rx="2" fill="#215067"/><rect x="10" y="5" width="6" height="25" fill="#fff"/></g></svg>`;
  const SMALL_TREE = `<svg class="empty-art" viewBox="-30 -8 60 64" aria-hidden="true"><ellipse cx="0" cy="50" rx="24" ry="4" fill="#C3D3CD"/>${tree(0, 0, 1, '#256B52')}<path d="M0-7l1.5 3.2 3.5.4-2.600 2.300.8 3.400L0 .6l-3.200 1.700.8-3.400L-5-3.400l3.500-.4z" fill="#D7A23B"/></svg>`;
  // ---------- sizes ----------
  const SIZES = [
    ['shirt', 'Shirt', 'M', 'M8.5 3 3 6l2 4.2 2-1V20h10V9.2l2 1L21 6l-5.5-3c-.5 1.6-1.8 2.6-3.5 2.6S9 4.6 8.5 3z'],
    ['hoodie', 'Hoodie', 'L', 'M9 3c-.3 2.2 1 3.8 3 3.8S15.3 5.2 15 3l5.5 3.5-2 4.2-2-1V20h-9V9.7l-2 1-2-4.2zM10 13.5h4V17h-4zM12 6.8V10'],
    ['shorts', 'Shorts', 'M', 'M6 5h12l1.2 11h-5.4L12 10.5 10.2 16H4.8zM6 8h12'],
    ['waist', 'Waist', '32', 'M11 6.5a5.5 5.5 0 1 0 0 11h10v-4.5h-5M11 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM14 17.5V15M17.5 17.5V15'],
    ['shoe', 'Shoe', '10.5', 'M3 17.5v-6l3.5 1L10 8l3 5 6 1.5c1.4.4 2 1.3 2 2.5v.5zM3 14.5h8M12.5 12l-1.5 1M14.2 13.2l-1.2 1.3'],
    ['pants', 'Pants', '32x30', 'M7 3h10l1.2 18h-4.4L12 9.5 10.2 21H5.8zM7 6h10'],
  ];
  const sizeIcon = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  function sizesCard(owner, mine) {
    const sizes = owner.sizes || {}, set = SIZES.filter(([k]) => sizes[k]);
    if (!set.length) {
      return mine ? `<section class="sizes sizes-empty"><div class="grow"><h2>Add your sizes</h2><p class="quiet small">Shirt, shoe, waist and more, so nobody has to ask.</p></div>
        <button class="btn small solid" data-act="edit-sizes">Add sizes</button></section>` : '';
    }
    return `<section class="sizes" aria-label="${mine ? 'Your sizes' : esc(possessive(owner.name)) + ' sizes'}">
      <div class="sizes-head"><h2>${mine ? 'My sizes' : `${esc(possessive(first(owner.name)))} sizes`}</h2>${mine ? '<button class="link" data-act="edit-sizes">Edit</button>' : ''}</div>
      <dl class="size-grid">${set.map(([k, label, , d]) => `<div class="size">${sizeIcon(d)}<dt>${label}</dt><dd>${esc(sizes[k])}</dd></div>`).join('')}</dl></section>`;
  }
  function sizesForm() {
    const sizes = state.me.sizes || {};
    openSheet('My sizes', `<form data-form="sizes"><p class="quiet" style="margin-bottom:14px">Your family sees these at the top of your list. Leave any blank.</p>
      <div class="size-fields">${SIZES.map(([k, label, eg]) => `<div><label for="sz-${k}">${label}</label><input id="sz-${k}" name="${k}" type="text" maxlength="20" autocomplete="off" autocapitalize="characters" placeholder="${eg}" value="${esc(sizes[k] || '')}"></div>`).join('')}</div>
      <p class="error" data-error hidden></p><div class="field"><button class="btn primary block" type="submit">Save sizes</button></div></form>`);
  }

  function daysToChristmas() {
    const now = new Date(), y = now.getFullYear();
    const today = new Date(y, now.getMonth(), now.getDate());
    let xmas = new Date(y, 11, 25); if (today > xmas) xmas = new Date(y + 1, 11, 25);
    const d = Math.round((xmas - today) / 864e5);
    return d === 0 ? 'Merry Christmas!' : d === 1 ? 'Christmas is tomorrow' : `${d} days until Christmas`;
  }

  let toastTimer;
  function toast(msg) {
    toastEl.textContent = msg; toastEl.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
  }

  async function api(method, path, body) {
    const r = await fetch('/api' + path, {
      method, headers: { 'content-type': 'application/json', ...(state.token ? { authorization: 'Bearer ' + state.token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await r.json().catch(() => ({}));
    if (r.status === 401 && state.token && !path.startsWith('/auth/')) { signOut(); throw new Error('Sign in to continue.'); }
    if (!r.ok) throw new Error(data.error || 'Something went wrong. Try again.');
    return data;
  }
  function signOut() {
    state.token = null; state.me = null; state.groups = [];
    store.set('wl_token', null);
    if (location.hash === '#/welcome') route(); else location.hash = '#/welcome';
  }
  async function loadMe() {
    const d = await api('GET', '/me');
    state.me = d.user; state.groups = d.groups;
    if (!state.groups.some((g) => g.id === state.groupId)) state.groupId = state.groups[0] ? state.groups[0].id : null;
    store.set('wl_group', state.groupId);
  }
  async function share(title, text, url) {
    if (navigator.share) { try { await navigator.share({ title, text, url }); return; } catch { /* cancelled; fall through to copy */ } }
    try { await navigator.clipboard.writeText(url); toast('Link copied'); }
    catch { openSheet('Copy this link', `<div class="field"><input type="text" readonly value="${esc(url)}" onfocus="this.select()"></div>`); }
  }

  // ---------- sheet ----------
  function openSheet(title, html) {
    sheet.innerHTML = `<div class="sheet-body"><div class="sheet-head"><h2 id="sheet-title">${esc(title)}</h2>
      <button class="link" data-act="close-sheet">Close</button></div>${html}</div>`;
    if (!sheet.open) sheet.showModal();
    sheet.scrollTop = 0;
  }
  const closeSheet = () => { if (sheet.open) sheet.close(); };
  sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSheet(); });

  // ---------- routing ----------
  // Route changes run one at a time, in order, so a sign-in or invite join can't
  // be overtaken by a second render that started before it finished.
  let renderSeq = 0, routing = Promise.resolve();
  function route() { routing = routing.then(doRoute, doRoute); return routing; }
  async function doRoute() {
    const seq = ++renderSeq;
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
    let [page, arg] = parts;

    if (page === 'signin' && arg) {
      try { const d = await api('POST', '/auth/link', { token: arg }); state.token = d.token; store.set('wl_token', d.token); toast('Signed in'); }
      catch (e) { toast(e.message); }
      location.hash = '#/family'; return;
    }
    if (page === 'join' && arg) { store.set('wl_join', arg.toUpperCase()); page = state.token ? 'family' : 'welcome'; history.replaceState(null, '', '#/' + page); }

    if (!state.token) { tabs.hidden = true; return renderWelcome(); }
    try {
      await loadMe();
      const pending = store.get('wl_join');
      if (pending) {
        store.set('wl_join', null);
        try { const g = await api('POST', '/groups/join', { code: pending }); state.groupId = g.id; store.set('wl_group', g.id); await loadMe(); toast(`You joined ${g.name}`); }
        catch (e) { toast(e.message); }
      }
    } catch (e) { if (!state.token) return; view.innerHTML = errorBlock(e); return; }
    if (seq !== renderSeq) return;

    tabs.hidden = false;
    const tab = page === 'list' ? 'family' : ['family', 'mine', 'shopping', 'more'].includes(page) ? page : 'family';
    tabs.querySelectorAll('a').forEach((a) => (a.dataset.tab === tab ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));

    try {
      if (!state.groups.length && tab !== 'more') return renderNoFamily();
      if (page === 'list' && arg && arg !== state.me.id) await renderList(arg, seq);
      else if (tab === 'mine' || page === 'list') await renderList(state.me.id, seq);
      else if (tab === 'shopping') await renderShopping(seq);
      else if (tab === 'more') await renderMore(seq);
      else await renderFamily(seq);
    } catch (e) { if (seq === renderSeq) view.innerHTML = errorBlock(e); }
  }
  const refresh = () => route();
  const errorBlock = (e) => `<div class="empty">${SMALL_TREE}<h2>That didn’t load</h2><p class="quiet">${esc(e.message)}</p><button class="btn" data-act="refresh">Try again</button></div>`;
  window.addEventListener('hashchange', () => { closeSheet(); window.scrollTo(0, 0); route(); });

  // ---------- welcome / auth ----------
  let authMode = store.get('wl_seen') ? 'login' : 'signup';
  function renderWelcome() {
    const invited = store.get('wl_join');
    const signup = authMode === 'signup';
    view.innerHTML = `<section class="welcome">
      <div class="hero">${SCENE}<div class="hero-text"><h1>Family Wishlist</h1>
      <p class="lede">Make your list. See everyone else’s. Nobody finds out who’s buying their gifts.</p></div></div>
      ${invited ? `<p class="banner gold" style="margin-bottom:20px">You’ve been invited to a family. ${signup ? 'Create your account' : 'Sign in'} to join.</p>` : ''}
      <form data-form="auth" novalidate>
        ${signup ? `<div class="field"><label for="a-name">Your name</label><input id="a-name" name="name" type="text" autocomplete="given-name" required maxlength="60"><p class="hint">What your family calls you.</p></div>` : ''}
        <div class="field"><label for="a-email">Email</label><input id="a-email" name="email" type="email" autocomplete="email" inputmode="email" required></div>
        <div class="field"><label for="a-pass">Password</label><input id="a-pass" name="password" type="password" autocomplete="${signup ? 'new-password' : 'current-password'}" required minlength="6">${signup ? '<p class="hint">At least 6 characters.</p>' : ''}</div>
        <p class="error" data-error hidden></p>
        <div class="field"><button class="btn primary block" type="submit">${signup ? 'Create account' : 'Sign in'}</button></div>
      </form>
      <p class="switch">${signup ? 'Already have an account?' : 'New here?'} <button class="link" data-act="auth-mode">${signup ? 'Sign in' : 'Create an account'}</button></p>
    </section>`;
  }

  function renderNoFamily() {
    view.innerHTML = `<header class="page-head"><h1>Hi, ${esc(first(state.me.name))}</h1><p class="quiet">Start a family, or join one with an invite code.</p></header>
      <div class="stack-lg">
        <form class="card" data-form="create-group"><h2>Start a family</h2>
          <div class="field" style="margin-top:12px"><label for="g-name">Family name</label><input id="g-name" name="name" type="text" required maxlength="60" placeholder="The Colemans"></div>
          <p class="error" data-error hidden></p>
          <div class="field"><button class="btn primary block">Start family</button></div></form>
        <form class="card" data-form="join-group"><h2>Join with a code</h2>
          <div class="field" style="margin-top:12px"><label for="g-code">Invite code</label><input id="g-code" name="code" type="text" required maxlength="12" autocapitalize="characters" autocomplete="off"></div>
          <p class="error" data-error hidden></p>
          <div class="field"><button class="btn solid block">Join family</button></div></form>
      </div>`;
  }

  // ---------- family ----------
  async function renderFamily(seq) {
    const g = await api('GET', `/groups/${state.groupId}`);
    if (seq !== renderSeq) return;
    const others = g.members.filter((m) => !m.is_me);
    const switcher = state.groups.length > 1 ? `<div class="field"><label for="group-pick">Family</label><select id="group-pick" data-change="pick-group">
      ${state.groups.map((x) => `<option value="${x.id}" ${x.id === g.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>` : '';
    const rows = g.members.map((m) => {
      const sub = m.is_me ? `Your list, ${plural(m.item_count, 'gift')}`
        : m.item_count === 0 ? 'Nothing on their list yet'
        : m.open_count === 0 ? `${plural(m.item_count, 'gift')}, all claimed`
        : `${plural(m.item_count, 'gift')}, ${m.open_count} still open`;
      return `<li><a class="person ${m.is_me ? 'me' : ''}" href="#/${m.is_me ? 'mine' : 'list/' + m.id}">
        ${ornament(m.name)}
        <span class="grow"><strong>${esc(m.name)}${m.is_me ? ' (you)' : ''}</strong><span class="quiet small">${esc(sub)}</span></span>
        <span class="chev" aria-hidden="true">›</span></a></li>`;
    }).join('');
    view.innerHTML = `<header class="page-head"><h1>${esc(g.name)}</h1><p class="quiet">${daysToChristmas()}</p></header>
      <div class="stack-lg">${switcher}
      <ul class="people">${rows}</ul>
      ${others.length ? '' : `<div class="card stack"><h2>It’s just you so far</h2><p class="quiet">Send your family the invite link. They tap it, make an account, and they’re in.</p>
        <button class="btn primary block" data-act="share-invite" data-code="${esc(g.join_code)}" data-name="${esc(g.name)}">Share invite link</button></div>`}
      </div>`;
  }

  // ---------- lists ----------
  let currentList = null;
  function thumb(i) { const src = i.photo; return src ? `<img class="thumb" src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : giftArt(i.id || i.name); }
  function tagTop(i, hidePrio) {
    const link = safeUrl(i.url);
    return `<div class="tag-top">${thumb(i)}<div class="grow"><h3>${esc(i.name)}</h3>
      <div class="meta">${i.price_cents !== null && i.price_cents !== undefined ? `<span class="price">${money(i.price_cents)}</span>` : ''}
      ${hidePrio ? '' : `<span class="prio p${i.priority}">${PRIORITY[i.priority] || ''}</span>`}
      ${i.quantity > 1 ? `<span>Wants ${i.quantity}</span>` : ''}
      ${link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">View in store</a>` : ''}</div></div></div>
      ${i.notes ? `<p class="notes">${esc(i.notes)}</p>` : ''}`;
  }

  function otherItem(i, ownerName) {
    const mine = i.claims.find((c) => c.mine);
    const fulls = i.claims.filter((c) => c.kind === 'claim'), chips = i.claims.filter((c) => c.kind === 'chip');
    const left = i.quantity - i.claimed_qty;
    let status = '', actions = '', meter = '';
    const who = (c) => (c.mine ? 'You' : esc(c.user.name));

    if (chips.length) {
      const target = i.price_cents ? ` of ${money(i.price_cents * i.quantity)}` : '';
      const done = i.price_cents && i.chipped_cents >= i.price_cents * i.quantity;
      status = `<p class="status taken">Group gift: ${money(i.chipped_cents)}${target} covered${done ? '. Fully covered.' : ''}</p>
        <p class="small quiet">${chips.map((c) => `${who(c)} ${money(c.amount_cents)}`).join(', ')}</p>`;
      if (i.price_cents) meter = `<div class="meter" aria-hidden="true"><i style="width:${Math.min(100, Math.round((i.chipped_cents / (i.price_cents * i.quantity)) * 100))}%"></i></div>`;
      actions = mine
        ? `<button class="btn small" data-act="chip" data-id="${i.id}">Change my amount</button><button class="link danger" data-act="unclaim" data-id="${mine.id}">Back out</button>`
        : `<button class="btn small primary" data-act="chip" data-id="${i.id}">Chip in</button>`;
    } else if (fulls.length) {
      const names = fulls.map((c) => { const n = c.mine ? 'you' : esc(c.user.name); return i.quantity > 1 ? `${n} (${c.quantity})` : n; }).join(', ');
      status = `<p class="status taken">Claimed by ${names}</p>${i.quantity > 1 ? `<p class="small quiet">${left > 0 ? `${left} of ${i.quantity} still open` : `All ${i.quantity} claimed`}</p>` : ''}`;
      if (mine) actions = `<label class="check"><input type="checkbox" data-change="purchased" data-id="${mine.id}" ${mine.purchased ? 'checked' : ''}> Purchased</label>
        <button class="link danger" data-act="unclaim" data-id="${mine.id}">Unclaim</button>`;
      else if (left > 0) actions = `<button class="btn small primary" data-act="claim" data-id="${i.id}">I’ll get one</button>`;
    } else {
      status = '<p class="status open">Nobody has claimed this yet.</p>';
      actions = `<button class="btn small primary" data-act="claim" data-id="${i.id}">I’ll get this</button>
        <button class="btn small" data-act="chip" data-id="${i.id}">Chip in</button>`;
    }
    if (i.suggested_by && i.suggested_by.mine) actions += `<button class="link" data-act="edit" data-id="${i.id}">Edit</button>`;
    const secret = i.suggested_by ? `<p class="secret-note">Suggested by ${i.suggested_by.mine ? 'you' : esc(i.suggested_by.name)}. ${esc(first(ownerName))} can’t see this.</p>` : '';
    return `<article class="tag ${i.claims.length ? 'claimed' : ''} ${i.suggested_by ? 'suggestion' : ''}">${secret}${tagTop(i, !!i.suggested_by)}${status}${meter}<div class="actions">${actions}</div></article>`;
  }

  async function renderList(userId, seq) {
    const d = await api('GET', `/users/${userId}/items`);
    if (seq !== renderSeq) return;
    currentList = d;
    if (d.mine) {
      view.innerHTML = `<header class="page-head"><h1>My list</h1><p class="quiet">Your family can see this. You won’t see what they’ve claimed.</p></header>
        ${sizesCard({ ...d.owner, sizes: state.me.sizes }, true)}
        ${d.items.length ? d.items.map((i) => `<article class="tag">${tagTop(i)}<div class="actions"><button class="btn small" data-act="edit" data-id="${i.id}">Edit</button></div></article>`).join('')
          : `<div class="empty">${SMALL_TREE}<h2>Your list is empty</h2><p class="quiet">Add the first thing you’d love to unwrap. Paste a store link and the details fill in for you.</p></div>`}
        <div class="fab-bar"><button class="btn primary" data-act="add">Add a gift</button></div>`;
    } else {
      const name = d.owner.name;
      view.innerHTML = `<header class="page-head"><a class="back" href="#/family">‹ Family</a><h1>${esc(possessive(name))} list</h1>
        <p class="quiet">${esc(first(name))} can’t see anything you claim, chip in on or suggest here.</p></header>
        ${sizesCard(d.owner, false)}
        ${d.items.length ? d.items.map((i) => otherItem(i, name)).join('')
          : `<div class="empty">${SMALL_TREE}<h2>Nothing here yet</h2><p class="quiet">${esc(first(name))} hasn’t added any gifts. You can still suggest one for the rest of the family to see.</p></div>`}
        <div class="fab-bar"><button class="btn solid" data-act="suggest">Suggest a gift for ${esc(first(name))}</button></div>`;
    }
  }

  // ---------- gift form (add / edit / suggest) ----------
  let formPhoto = { photo_id: null, image_url: null, preview: null };
  function giftForm({ title, item, ownerId, suggestFor }) {
    const i = item || { priority: 2, quantity: 1 };
    formPhoto = { photo_id: i.photo_id || null, image_url: i.image_url || null, preview: i.photo || null };
    lastFetched = i.url || '';
    openSheet(title, `<form data-form="gift" data-id="${item ? item.id : ''}" data-owner="${ownerId || ''}" novalidate>
      ${suggestFor ? `<p class="banner gold" style="margin-bottom:16px">Everyone in the family can see this except ${esc(first(suggestFor))}.</p>` : ''}
      <div class="field"><label for="f-url">Store link</label>
        <div class="row"><input id="f-url" name="url" type="url" inputmode="url" placeholder="Paste a link" value="${esc(i.url || '')}" data-change="autofill" data-paste="autofill">
        <button type="button" class="btn small solid" data-act="autofill">Get details</button></div>
        <p class="hint" data-autofill-msg aria-live="polite">Paste a product link and the name, photo and price fill in for you.</p></div>
      <div class="field"><label for="f-name">Gift name</label><input id="f-name" name="name" type="text" required maxlength="140" value="${esc(i.name || '')}"></div>
      <div class="two field"><div><label for="f-price">Price</label><input id="f-price" name="price" type="text" inputmode="decimal" placeholder="$" value="${i.price_cents !== null && i.price_cents !== undefined ? (i.price_cents / 100).toFixed(2).replace(/\.00$/, '') : ''}"></div>
        <div><label for="f-qty">How many</label><input id="f-qty" name="quantity" type="number" inputmode="numeric" min="1" max="99" value="${i.quantity || 1}"></div></div>
      ${suggestFor ? '' : `<div class="field"><label id="prio-label">How much do you want it?</label><div class="seg" role="radiogroup" aria-labelledby="prio-label">
        ${[1, 2, 3].map((p) => `<label><input type="radio" name="priority" value="${p}" ${Number(i.priority) === p ? 'checked' : ''}><span>${PRIORITY[p]}</span></label>`).join('')}</div></div>`}
      <div class="field"><label for="f-notes">Notes</label><textarea id="f-notes" name="notes" maxlength="600" placeholder="Size, color, anything helpful">${esc(i.notes || '')}</textarea></div>
      <div class="field"><label for="f-photo">Photo</label><div class="photo-row" data-photo-row>${photoRow()}</div>
        <input id="f-photo" type="file" accept="image/*" data-change="photo" hidden></div>
      <p class="error" data-error hidden></p>
      <div class="field"><button class="btn primary block" type="submit">${item ? 'Save changes' : suggestFor ? 'Add suggestion' : 'Add to my list'}</button></div>
      ${item ? `<div class="field" style="text-align:center"><button type="button" class="link danger" data-act="delete-gift" data-id="${item.id}">Remove this gift</button></div>` : ''}
    </form>`);
  }
  const photoRow = () => (formPhoto.preview
    ? `<img src="${esc(formPhoto.preview)}" alt="Gift photo" referrerpolicy="no-referrer"><button type="button" class="btn small" data-act="pick-photo">Change photo</button><button type="button" class="link danger" data-act="clear-photo">Remove</button>`
    : `<button type="button" class="btn small" data-act="pick-photo">Add a photo</button>`);

  function resizePhoto(file) {
    return new Promise((resolve, reject) => {
      const img = new Image(), url = URL.createObjectURL(file);
      img.onload = () => {
        const max = 900, scale = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
        const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url); resolve(c.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That photo couldn’t be read. Try a different one.')); };
      img.src = url;
    });
  }

  // ---------- shopping ----------
  async function renderShopping(seq) {
    const d = await api('GET', '/shopping');
    if (seq !== renderSeq) return;
    const live = d.items.filter((x) => !x.item.removed);
    const sum = (arr) => arr.reduce((n, x) => n + (x.my_cost_cents || 0), 0);
    const left = live.filter((x) => !x.purchased), done = live.filter((x) => x.purchased);
    const unpriced = live.filter((x) => x.my_cost_cents === null).length;
    const groups = new Map();
    for (const x of d.items) { if (!groups.has(x.owner.id)) groups.set(x.owner.id, { name: x.owner.name, rows: [] }); groups.get(x.owner.id).rows.push(x); }
    const row = (x) => {
      const i = x.item;
      const part = x.kind === 'chip' ? `Your share ${money(x.amount_cents)}` : x.my_cost_cents !== null ? `${money(x.my_cost_cents)}${x.claim_qty > 1 ? ` for ${x.claim_qty}` : ''}` : 'No price listed';
      const link = safeUrl(i.url);
      if (i.removed) return `<article class="tag removed"><p class="secret-note">${esc(first(x.owner.name))} took this off their list.</p><div class="tag-top"><div class="grow"><h3>${esc(i.name)}</h3></div></div>
        <div class="actions"><button class="btn small" data-act="unclaim" data-id="${x.claim_id}">${x.purchased ? 'Clear it' : 'Remove from my shopping'}</button></div></article>`;
      return `<article class="tag claimed ${x.purchased ? 'bought' : ''}"><div class="tag-top">${thumb(i)}<div class="grow"><h3>${esc(i.name)}</h3>
        <div class="meta"><span class="price">${esc(part)}</span>${x.kind === 'chip' ? `<span>Group gift, ${money(x.chipped_cents)}${i.price_cents ? ` of ${money(i.price_cents * i.quantity)}` : ''} covered</span>` : ''}
        ${link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">View in store</a>` : ''}</div></div></div>
        ${i.notes ? `<p class="notes">${esc(i.notes)}</p>` : ''}
        <div class="actions"><label class="check"><input type="checkbox" data-change="purchased" data-id="${x.claim_id}" ${x.purchased ? 'checked' : ''}> ${x.kind === 'chip' ? 'Paid my share' : 'Purchased'}</label></div></article>`;
    };
    view.innerHTML = `<header class="page-head"><h1>Shopping</h1><p class="quiet">Everything you’ve claimed or chipped in on. Only you see this page.</p></header>
      ${d.items.length ? `<div class="totals"><div><span class="quiet small">Left to buy</span><b>${money(sum(left))}</b><span class="small quiet">${plural(left.length, 'gift')}</span></div>
        <div><span class="quiet small">Purchased</span><b>${money(sum(done))}</b><span class="small quiet">${plural(done.length, 'gift')}</span></div></div>
        ${unpriced ? `<p class="small quiet" style="margin-top:8px">${plural(unpriced, 'gift')} with no price ${unpriced === 1 ? 'isn’t' : 'aren’t'} counted.</p>` : ''}
        ${[...groups.values()].map((g) => `<h2 class="for">For ${esc(g.name)}</h2>${g.rows.map(row).join('')}`).join('')}`
        : `<div class="empty">${SMALL_TREE}<h2>Nothing claimed yet</h2><p class="quiet">Open someone’s list and tap “I’ll get this”. It shows up here with a running total.</p><a class="btn primary" href="#/family">See the family</a></div>`}`;
  }

  // ---------- more ----------
  async function renderMore(seq) {
    const g = state.groupId ? await api('GET', `/groups/${state.groupId}`) : null;
    if (seq !== renderSeq) return;
    const invite = g ? `<section class="card stack"><h2>Invite to ${esc(g.name)}</h2>
        <p class="quiet">Share the link, or have them enter this code after they make an account.</p>
        <p class="code">${esc(g.join_code)}</p>
        <button class="btn primary block" data-act="share-invite" data-code="${esc(g.join_code)}" data-name="${esc(g.name)}">Share invite link</button>
        ${g.is_owner ? '<button class="link" data-act="new-code">Replace this code</button>' : ''}</section>
      <section class="card"><h2 style="margin-bottom:8px">People</h2>
        ${g.members.map((m) => `<div class="member-row"><span class="grow"><strong>${esc(m.name)}</strong>${m.is_me ? ' (you)' : ''}${m.id === g.owner_id ? ' <span class="quiet small">organizer</span>' : ''}</span>
          ${g.is_owner && !m.is_me ? `<button class="btn small" data-act="login-link" data-id="${m.id}" data-name="${esc(m.name)}">Sign-in link</button><button class="link danger" data-act="remove-member" data-id="${m.id}" data-name="${esc(m.name)}">Remove</button>` : ''}
          ${!g.is_owner && m.is_me ? `<button class="link danger" data-act="remove-member" data-id="${m.id}" data-name="">Leave family</button>` : ''}</div>`).join('')}
        ${g.is_owner ? '<p class="hint" style="margin-top:8px">A sign-in link logs someone in with one tap, for anyone who forgets their password. It works for 7 days.</p>' : ''}</section>` : '';
    view.innerHTML = `<header class="page-head"><h1>More</h1></header><div class="stack-lg">${invite}
      <section class="card stack"><h2>Another family</h2><p class="quiet">Your list is shared with every family you’re in.</p>
        <div class="row wrap"><button class="btn small" data-act="sheet-join">Join with a code</button><button class="btn small" data-act="sheet-create">Start a family</button></div></section>
      <section class="card"><h2 style="margin-bottom:12px">Your account</h2>
        <form data-form="rename"><div class="field"><label for="me-name">Name</label><div class="row"><input id="me-name" name="name" type="text" required maxlength="60" value="${esc(state.me.name)}"><button class="btn small">Save</button></div></div></form>
        <form data-form="password" style="margin-top:14px"><div class="field"><label for="me-pass">New password</label><div class="row"><input id="me-pass" name="password" type="password" autocomplete="new-password" minlength="6" required><button class="btn small">Save</button></div></div><p class="error" data-error hidden></p></form>
        <div class="field" style="margin-top:14px"><button type="button" class="btn small" data-act="edit-sizes">Edit my sizes</button></div>
        <p class="hint" style="margin-top:12px">Signed in as ${esc(state.me.email)}</p></section>
      <button class="btn block" data-act="sign-out">Sign out</button></div>`;
  }

  // ---------- events ----------
  const findItem = (id) => currentList && currentList.items.find((i) => i.id === id);
  const run = async (fn, okMsg) => { try { await fn(); if (okMsg) toast(okMsg); } catch (e) { toast(e.message); } };

  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const act = b.dataset.act, id = b.dataset.id;
    if (act === 'close-sheet') return closeSheet();
    if (act === 'refresh') return refresh();
    if (act === 'auth-mode') { authMode = authMode === 'signup' ? 'login' : 'signup'; return renderWelcome(); }
    if (act === 'sign-out') return signOut();
    if (act === 'share-invite') return share('Family Wishlist', `Join ${b.dataset.name} on our family wishlist. Invite code: ${b.dataset.code}`, `${location.origin}/#/join/${b.dataset.code}`);
    if (act === 'add') return giftForm({ title: 'Add a gift' });
    if (act === 'suggest') return giftForm({ title: `Suggest a gift for ${first(currentList.owner.name)}`, ownerId: currentList.owner.id, suggestFor: currentList.owner.name });
    if (act === 'edit') { const i = findItem(id); return i && giftForm({ title: 'Edit gift', item: i, suggestFor: currentList.mine ? null : currentList.owner.name }); }
    if (act === 'autofill') return autofill(b.form, true);
    if (act === 'edit-sizes') return sizesForm();
    if (act === 'pick-photo') return $('#f-photo').click();
    if (act === 'clear-photo') { formPhoto = { photo_id: null, image_url: null, preview: null }; $('[data-photo-row]').innerHTML = photoRow(); return; }
    if (act === 'delete-gift') {
      if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Tap again to remove it'; return; }
      return run(async () => { await api('DELETE', `/items/${id}`); closeSheet(); await refresh(); }, 'Removed');
    }
    if (act === 'claim') {
      const i = findItem(id); if (!i) return;
      const left = i.quantity - i.claimed_qty;
      if (left > 1) return openSheet(`How many ${i.quantity > 1 ? 'will you get' : ''}?`, `<form data-form="claim-qty" data-id="${i.id}"><div class="field"><label for="c-qty">${esc(i.name)}</label>
        <input id="c-qty" name="quantity" type="number" inputmode="numeric" min="1" max="${left}" value="1"><p class="hint">${left} still open.</p></div><p class="error" data-error hidden></p>
        <div class="field"><button class="btn primary block">I’ll get these</button></div></form>`);
      return run(async () => { await api('POST', `/items/${id}/claim`, { quantity: 1 }); await refresh(); }, 'Claimed. It’s on your shopping list.');
    }
    if (act === 'chip') {
      const i = findItem(id); if (!i) return;
      const mine = i.claims.find((c) => c.mine && c.kind === 'chip');
      const total = i.price_cents ? i.price_cents * i.quantity : null;
      const rest = total ? Math.max(0, total - i.chipped_cents + (mine ? mine.amount_cents : 0)) : null;
      return openSheet('Chip in', `<form data-form="chip" data-id="${i.id}"><p style="margin-bottom:12px"><strong>${esc(i.name)}</strong>${total ? `<br><span class="quiet">${money(total)} total, ${money(rest)} still needed</span>` : ''}</p>
        <div class="field"><label for="c-amt">Your share</label><input id="c-amt" name="amount" type="text" inputmode="decimal" placeholder="$" required value="${mine ? (mine.amount_cents / 100).toFixed(2).replace(/\.00$/, '') : ''}">
        <p class="hint">The family sees who’s in and for how much. Settle up between yourselves.</p></div><p class="error" data-error hidden></p>
        <div class="field"><button class="btn primary block">${mine ? 'Save my share' : 'Chip in'}</button></div></form>`);
    }
    if (act === 'unclaim') return run(async () => { await api('DELETE', `/claims/${id}`); await refresh(); }, 'Done. It’s open again.');
    if (act === 'new-code') {
      if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Tap again. The old code and link stop working.'; return; }
      return run(async () => { await api('POST', `/groups/${state.groupId}/code`); await refresh(); }, 'New code ready');
    }
    if (act === 'login-link') return run(async () => {
      const d = await api('POST', `/groups/${state.groupId}/login-link`, { userId: id });
      await share('Family Wishlist', `${b.dataset.name}, tap to sign in to the family wishlist`, `${location.origin}/#/signin/${d.token}`);
    });
    if (act === 'remove-member') {
      if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Tap again to confirm'; return; }
      return run(async () => { await api('DELETE', `/groups/${state.groupId}/members/${id}`); await refresh(); }, b.dataset.name ? `${b.dataset.name} removed` : 'You left the family');
    }
    if (act === 'sheet-join') return openSheet('Join with a code', `<form data-form="join-group"><div class="field"><label for="j-code">Invite code</label><input id="j-code" name="code" type="text" required maxlength="12" autocapitalize="characters" autocomplete="off"></div><p class="error" data-error hidden></p><div class="field"><button class="btn primary block">Join family</button></div></form>`);
    if (act === 'sheet-create') return openSheet('Start a family', `<form data-form="create-group"><div class="field"><label for="n-name">Family name</label><input id="n-name" name="name" type="text" required maxlength="60"></div><p class="error" data-error hidden></p><div class="field"><button class="btn primary block">Start family</button></div></form>`);
  });

  document.addEventListener('change', async (e) => {
    const t = e.target, kind = t.dataset.change; if (!kind) return;
    if (kind === 'pick-group') { state.groupId = t.value; store.set('wl_group', t.value); return refresh(); }
    if (kind === 'purchased') return run(async () => { await api('PATCH', `/claims/${t.dataset.id}`, { purchased: t.checked }); await refresh(); }, t.checked ? 'Marked purchased' : 'Marked not purchased');
    if (kind === 'photo') {
      const file = t.files && t.files[0]; if (!file) return;
      return run(async () => {
        const dataUrl = await resizePhoto(file);
        const d = await api('POST', '/photos', { dataUrl });
        formPhoto = { photo_id: d.id, image_url: null, preview: dataUrl };
        $('[data-photo-row]').innerHTML = photoRow();
      });
    }
    if (kind === 'autofill') return autofill(t.form, false);
  });

  // Fill name, photo and price from a store link. Pasting fills only empty fields;
  // the "Get details" button replaces what's there.
  let lastFetched = '';
  async function autofill(form, overwrite) {
    const input = form.elements.url, msg = $('[data-autofill-msg]', form), btn = $('[data-act=autofill]', form);
    // phone "share" text is often "Check this out! https://..." so pull the link out of it
    const found = /https?:\/\/[^\s<>"']+/i.exec(input.value);
    const url = (found ? found[0] : input.value).trim();
    if (found && found[0] !== input.value) input.value = url;
    if (!url || (!overwrite && url === lastFetched)) return;
    lastFetched = url;
    msg.textContent = 'Getting details from the store\u2026'; if (btn) btn.disabled = true;
    try {
      const d = await api('POST', '/unfurl', { url });
      if (!form.isConnected) return;
      const got = [];
      if (d.name && (overwrite || !form.elements.name.value.trim())) { form.elements.name.value = d.name; got.push('name'); }
      if (d.price_cents && (overwrite || !form.elements.price.value.trim())) { form.elements.price.value = (d.price_cents / 100).toFixed(2).replace(/\.00$/, ''); got.push('price'); }
      if ((d.photo_id || d.image_url) && (overwrite || !formPhoto.preview)) {
        // prefer our saved copy of the store's image; fall back to showing it straight from the store
        formPhoto = d.photo_id ? { photo_id: d.photo_id, image_url: d.image_url || null, preview: `/photos/${d.photo_id}` } : { photo_id: null, image_url: d.image_url, preview: d.image_url };
        $('[data-photo-row]').innerHTML = photoRow(); got.push('photo');
      }
      const missing = ['name', 'price', 'photo'].filter((k) => !got.includes(k) && !(k === 'name' ? form.elements.name.value.trim() : k === 'price' ? form.elements.price.value.trim() : formPhoto.preview));
      msg.textContent = got.length
        ? `Filled in the ${got.join(', ').replace(/, ([^,]*)$/, ' and $1')}.${missing.length ? ` Add the ${missing.join(' and ')} yourself.` : ' Check it looks right.'}`
        : d.blocked ? 'This store blocks automatic lookups. Type the name and price, and add a photo below.'
        : 'Couldn\u2019t read details from that link. Type them in below.';
    } catch (err) { msg.textContent = err.message; }
    finally { if (btn && btn.isConnected) btn.disabled = false; }
  }
  document.addEventListener('paste', (e) => {
    const t = e.target;
    if (t && t.dataset && t.dataset.paste === 'autofill') setTimeout(() => autofill(t.form, false), 0);
  });

  document.addEventListener('submit', async (e) => {
    const form = e.target.closest('[data-form]'); if (!form) return;
    e.preventDefault();
    const kind = form.dataset.form, f = form.elements, err = $('[data-error]', form), btn = $('button[type=submit], button:not([type])', form);
    const fail = (m) => { if (err) { err.textContent = m; err.hidden = false; } else toast(m); };
    if (err) err.hidden = true;
    if (btn) btn.disabled = true;
    try {
      if (kind === 'auth') {
        const body = { email: f.email.value, password: f.password.value };
        let d;
        if (authMode === 'signup') d = await api('POST', '/auth/signup', { ...body, name: f.name.value });
        else d = await api('POST', '/auth/login', body);
        state.token = d.token; store.set('wl_token', d.token); store.set('wl_seen', '1');
        if (location.hash === '#/family') await route(); else location.hash = '#/family';
      } else if (kind === 'create-group') {
        const g = await api('POST', '/groups', { name: f.name.value });
        state.groupId = g.id; store.set('wl_group', g.id); closeSheet(); toast(`${g.name} is ready`);
        if (location.hash === '#/family') await route(); else location.hash = '#/family';
      } else if (kind === 'join-group') {
        const g = await api('POST', '/groups/join', { code: f.code.value });
        state.groupId = g.id; store.set('wl_group', g.id); closeSheet(); toast(`You joined ${g.name}`);
        if (location.hash === '#/family') await route(); else location.hash = '#/family';
      } else if (kind === 'gift') {
        if (!f.name.value.trim()) throw new Error('Give the gift a name.');
        const price = toCents(f.price.value);
        const body = {
          name: f.name.value, url: f.url.value, price_cents: price, quantity: f.quantity.value || 1, notes: f.notes.value,
          photo_id: formPhoto.photo_id, image_url: formPhoto.image_url,
        };
        if (f.priority) body.priority = f.priority.value || 2;
        if (form.dataset.id) await api('PATCH', `/items/${form.dataset.id}`, body);
        else await api('POST', '/items', { ...body, ...(form.dataset.owner ? { ownerId: form.dataset.owner } : {}) });
        closeSheet(); await refresh(); toast(form.dataset.id ? 'Saved' : form.dataset.owner ? 'Suggestion added' : 'Added to your list');
      } else if (kind === 'claim-qty') {
        await api('POST', `/items/${form.dataset.id}/claim`, { quantity: Number(f.quantity.value) || 1 });
        closeSheet(); await refresh(); toast('Claimed. It’s on your shopping list.');
      } else if (kind === 'chip') {
        const cents = toCents(f.amount.value);
        if (!cents || cents < 1) throw new Error('Enter how much you’re chipping in.');
        await api('POST', `/items/${form.dataset.id}/chip`, { amount_cents: cents });
        closeSheet(); await refresh(); toast('You’re in. It’s on your shopping list.');
      } else if (kind === 'sizes') {
        const sizes = {}; for (const [k] of SIZES) sizes[k] = f[k].value;
        await api('PATCH', '/me', { sizes }); closeSheet(); await refresh(); toast('Sizes saved');
      } else if (kind === 'rename') {
        await api('PATCH', '/me', { name: f.name.value }); await refresh(); toast('Name saved');
      } else if (kind === 'password') {
        await api('POST', '/auth/password', { password: f.password.value }); f.password.value = ''; toast('Password saved');
      }
    } catch (ex) { fail(ex.message); }
    finally { if (btn && btn.isConnected) btn.disabled = false; }
  });

  if (!location.hash) location.hash = state.token ? '#/family' : '#/welcome';
  route();
})();
