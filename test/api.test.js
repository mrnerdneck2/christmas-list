// End-to-end API checks. Needs a throwaway Postgres database:
//   DATABASE_URL=postgres://... TOKEN_SECRET=test npm test
// It creates wl_* tables and test rows; don't point it at your live database.
process.env.PORT = process.env.PORT || '3999';
process.env.TOKEN_SECRET = process.env.TOKEN_SECRET || 'test-secret';
const assert = require('assert');
const { start, pool, parseProductPage } = require('../server');

const base = `http://127.0.0.1:${process.env.PORT}/api`;
const stamp = Date.now();
let passed = 0;
const ok = (cond, label) => { assert.ok(cond, label); passed++; console.log('  ok  ' + label); };

async function call(method, path, token, body) {
  const r = await fetch(base + path, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function signup(name, joinCode) {
  const r = await call('POST', '/auth/signup', null, { name, email: `${name.toLowerCase()}.${stamp}@example.test`, password: 'secret123', joinCode });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const me = await call('GET', '/me', r.body.token);
  return { token: r.body.token, id: me.body.user.id, name };
}

(async () => {
  const server = await start();
  try {
    // --- family setup ---
    const mom = await signup('Mom');
    const g = await call('POST', '/groups', mom.token, { name: 'Test Family' });
    const group = await call('GET', `/groups/${g.body.id}`, mom.token);
    const code = group.body.join_code;
    ok(code && code.length === 8, 'organizer gets an 8-character invite code');
    const kai = await signup('Kai', code);
    const dad = await signup('Dad', code);
    const stranger = await signup('Stranger');
    ok((await call('GET', '/me', kai.token)).body.groups.length === 1, 'signing up with an invite code joins the family');
    ok((await call('POST', '/groups/join', stranger.token, { code: 'ZZZZZZZZ' })).status === 404, 'a wrong invite code is rejected');

    // --- Kai's list ---
    const cleats = (await call('POST', '/items', kai.token, { name: 'Cleats', price_cents: 12000, priority: 1, url: 'example.com/cleats', quantity: 1 })).body.id;
    const socks = (await call('POST', '/items', kai.token, { name: 'Socks', price_cents: 1500, quantity: 3 })).body.id;
    const tv = (await call('POST', '/items', kai.token, { name: 'TV', price_cents: 30000 })).body.id;
    ok(cleats && socks && tv, 'owner can add gifts');
    ok((await call('POST', '/items', kai.token, { name: 'Bad', url: 'javascript:alert(1)' })).status === 400, 'non-web links are rejected');

    // --- outsiders ---
    ok((await call('GET', `/users/${kai.id}/items`, stranger.token)).status === 404, 'someone outside the family cannot view a list');
    ok((await call('POST', `/items/${cleats}/claim`, stranger.token, {})).status === 404, 'someone outside the family cannot claim');
    ok((await call('GET', `/users/${kai.id}/items`, null)).status === 401, 'signed-out requests are rejected');

    // --- claiming ---
    ok((await call('POST', `/items/${cleats}/claim`, kai.token, {})).status === 404, 'owner cannot claim their own gift');
    ok((await call('POST', `/items/${cleats}/claim`, mom.token, {})).status === 200, 'Mom claims the cleats');
    ok((await call('POST', `/items/${cleats}/claim`, dad.token, {})).status === 409, 'Dad cannot double-claim the cleats');
    ok((await call('POST', `/items/${socks}/claim`, mom.token, { quantity: 2 })).status === 200, 'Mom claims 2 of 3 socks');
    ok((await call('POST', `/items/${socks}/claim`, dad.token, { quantity: 2 })).status === 409, 'Dad cannot claim more socks than are left');
    ok((await call('POST', `/items/${socks}/claim`, dad.token, { quantity: 1 })).status === 200, 'Dad claims the last socks');

    // --- group gift ---
    ok((await call('POST', `/items/${tv}/chip`, mom.token, { amount_cents: 12000 })).status === 200, 'Mom chips in on the TV');
    ok((await call('POST', `/items/${tv}/chip`, dad.token, { amount_cents: 8000 })).status === 200, 'Dad chips in on the TV');
    ok((await call('POST', `/items/${tv}/claim`, dad.token, {})).status === 409, 'a group gift cannot be claimed outright by someone else');
    ok((await call('POST', `/items/${cleats}/chip`, dad.token, { amount_cents: 500 })).status === 409, 'cannot chip in on a gift someone is buying alone');
    ok((await call('POST', `/items/${tv}/chip`, kai.token, { amount_cents: 500 })).status === 404, 'owner cannot chip in on their own gift');

    // --- secret suggestion ---
    const sug = (await call('POST', '/items', mom.token, { ownerId: kai.id, name: 'Surprise Jersey', price_cents: 9000 })).body.id;
    ok(sug, 'Mom secretly suggests a gift for Kai');
    ok((await call('POST', `/items/${sug}/claim`, dad.token, {})).status === 200, 'Dad claims the suggestion');
    ok((await call('POST', '/items', stranger.token, { ownerId: kai.id, name: 'Nope' })).status === 404, 'outsider cannot suggest');

    // --- THE RULE: what the owner sees ---
    const own = await call('GET', `/users/${kai.id}/items`, kai.token);
    const raw = JSON.stringify(own.body);
    ok(own.body.items.length === 3, 'owner sees exactly their own 3 gifts');
    ok(!/claim|chip|purchas|suggest|Surprise Jersey/i.test(raw), 'owner payload contains no claim, chip-in, purchase or suggestion data');
    ok((await call('PATCH', `/items/${sug}`, kai.token, { name: 'x' })).status === 404, 'owner cannot edit a suggestion on their list');
    ok((await call('DELETE', `/items/${sug}`, kai.token)).status === 404, 'owner cannot delete (or detect) a suggestion on their list');
    ok((await call('POST', `/items/${sug}/claim`, kai.token, {})).status === 404, 'owner cannot probe a suggestion by claiming it');
    const kaiGroup = await call('GET', `/groups/${g.body.id}`, kai.token);
    const kaiRow = kaiGroup.body.members.find((m) => m.is_me);
    ok(kaiRow.item_count === 3 && kaiRow.open_count === null, 'family page counts hide suggestions and claim status from the owner');
    ok((await call('GET', '/shopping', kai.token)).body.items.length === 0, 'owner shopping list reveals nothing about their own gifts');

    // --- what everyone else sees ---
    const seen = (await call('GET', `/users/${kai.id}/items`, dad.token)).body;
    const by = Object.fromEntries(seen.items.map((i) => [i.name, i]));
    ok(seen.items.length === 4, 'family sees gifts plus the suggestion');
    ok(by.Cleats.claims[0].user.name === 'Mom', 'family sees who claimed');
    ok(by.Socks.claimed_qty === 3, 'family sees claimed quantity');
    ok(by.TV.chipped_cents === 20000, 'family sees the group gift total');
    ok(by['Surprise Jersey'].is_suggestion && by['Surprise Jersey'].suggested_by.name === 'Mom', 'family sees who suggested');
    const dadGroup = await call('GET', `/groups/${g.body.id}`, dad.token);
    const k = dadGroup.body.members.find((m) => m.id === kai.id);
    ok(k.item_count === 4 && k.open_count === 0, 'family page shows open-gift counts to others');

    // --- shopping view ---
    const momClaim = by.Cleats.claims[0].id;
    ok((await call('PATCH', `/claims/${momClaim}`, dad.token, { purchased: true })).status === 404, 'cannot mark someone else’s claim purchased');
    ok((await call('PATCH', `/claims/${momClaim}`, mom.token, { purchased: true })).status === 200, 'Mom marks the cleats purchased');
    const shop = (await call('GET', '/shopping', mom.token)).body.items;
    const costs = Object.fromEntries(shop.map((s) => [s.item.name, s.my_cost_cents]));
    ok(shop.length === 3 && costs.Cleats === 12000 && costs.Socks === 3000 && costs.TV === 12000, 'shopping list totals each person’s share');
    ok(shop.find((s) => s.item.name === 'Cleats').purchased === true, 'purchased state is saved');

    // --- owner deletes a claimed gift ---
    ok((await call('DELETE', `/items/${cleats}`, kai.token)).status === 200, 'owner deletes a claimed gift');
    ok((await call('GET', `/users/${kai.id}/items`, kai.token)).body.items.length === 2, 'it leaves the owner’s list');
    const shop2 = (await call('GET', '/shopping', mom.token)).body.items;
    ok(shop2.find((s) => s.item.name === 'Cleats').item.removed === true, 'the claimer is warned it was removed');
    ok((await call('DELETE', `/claims/${momClaim}`, mom.token)).status === 200, 'Mom drops the removed gift');
    ok((await call('GET', '/shopping', mom.token)).body.items.length === 2, 'it leaves her shopping list');

    // --- unclaim frees it up ---
    const dadSock = by.Socks.claims.find((c) => c.user.name === 'Dad').id;
    await call('DELETE', `/claims/${dadSock}`, dad.token);
    ok((await call('GET', `/users/${kai.id}/items`, mom.token)).body.items.find((i) => i.name === 'Socks').claimed_qty === 2, 'unclaiming frees the gift');

    // --- sizes ---
    ok((await call('PATCH', '/me', kai.token, { sizes: { shirt: ' L ', shoe: '10.5', pants: '32x30', hat: 'nope', waist: '' } })).status === 200, 'you can save your sizes');
    const sz = (await call('GET', `/users/${kai.id}/items`, mom.token)).body.owner.sizes;
    ok(sz.shirt === 'L' && sz.shoe === '10.5' && sz.pants === '32x30' && !('hat' in sz) && !('waist' in sz), 'family sees your sizes on your list, trimmed, with unknown fields dropped');
    ok((await call('GET', '/me', kai.token)).body.user.sizes.shirt === 'L' && (await call('GET', '/me', kai.token)).body.user.name === 'Kai', 'saving sizes leaves your name alone');
    ok((await call('PATCH', '/me', kai.token, { sizes: { shirt: 'x'.repeat(40) } })).status === 400, 'overlong sizes are rejected');

    // --- organizer tools ---
    ok((await call('POST', `/groups/${g.body.id}/login-link`, dad.token, { userId: kai.id })).status === 403, 'only the organizer can make sign-in links');
    const link = await call('POST', `/groups/${g.body.id}/login-link`, mom.token, { userId: dad.id });
    const viaLink = await call('POST', '/auth/link', null, { token: link.body.token });
    ok((await call('GET', '/me', viaLink.body.token)).body.user.id === dad.id, 'a sign-in link signs that person in');
    ok((await call('POST', '/auth/login', null, { email: `kai.${stamp}@example.test`, password: 'wrong' })).status === 401, 'wrong password is rejected');
    ok((await call('GET', '/me', 'x.y.z')).status === 401, 'forged tokens are rejected');

    // --- link autofill ---
    ok((await call('POST', '/unfurl', mom.token, { url: 'http://127.0.0.1:5433/' })).status === 400, 'link autofill refuses private addresses');
    const p = parseProductPage('<title>x</title><meta property="og:title" content="Nike Cleats &amp; Bag"><meta content="/img/a.jpg" property="og:image"><meta property="product:price:amount" content="119.99">', new URL('https://shop.example/p/1'));
    ok(p.name === 'Nike Cleats & Bag' && p.image_url === 'https://shop.example/img/a.jpg' && p.price_cents === 11999, 'link autofill reads name, image and price');

    // full autofill round trip against a pretend store (requests to that one address are faked)
    const realFetch = global.fetch, png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(600, 7)]);
    global.fetch = (input, init) => {
      const u = new URL(String(input));
      if (u.hostname !== '93.184.216.34') return realFetch(input, init);
      if (u.pathname === '/img.png') return Promise.resolve(new Response(png, { headers: { 'content-type': 'image/png' } }));
      return Promise.resolve(new Response('<title>Store</title><meta property="og:title" content="Trail Running Shoes"><meta property="og:image" content="/img.png"><meta property="product:price:amount" content="89.50">', { headers: { 'content-type': 'text/html; charset=utf-8' } }));
    };
    const fill = (await call('POST', '/unfurl', mom.token, { url: 'http://93.184.216.34/product' })).body;
    global.fetch = realFetch;
    ok(fill.name === 'Trail Running Shoes' && fill.price_cents === 8950 && !!fill.photo_id, 'link autofill returns name, price and a saved copy of the image');
    const pic = await realFetch(`http://127.0.0.1:${process.env.PORT}/photos/${fill.photo_id}`);
    ok(pic.status === 200 && pic.headers.get('content-type') === 'image/png' && (await pic.arrayBuffer()).byteLength === png.length, 'the saved product image is served from our own site');

    const U = new URL('https://shop.example/p/1');
    const ld = parseProductPage(`<title>Shop</title><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebSite","name":"Shop"},{"@type":"Product","name":"Stand Mixer 5qt","image":["https://cdn.example/mixer.jpg"],"offers":{"@type":"AggregateOffer","lowPrice":"349.00","offers":[{"@type":"Offer","price":"379.00"}]}}]}</script>`, U);
    ok(ld.name === 'Stand Mixer 5qt' && ld.image_url === 'https://cdn.example/mixer.jpg' && ld.price_cents === 34900, 'link autofill reads schema.org product data');
    const amz = parseProductPage(`<title>Amazon.com: Wilson Football, Official Size : Sports &amp; Outdoors</title><span id="productTitle" class="a-size-large">  Wilson Football, Official Size  </span><img id="landingImage" data-old-hires="https://m.media-amazon.com/images/I/ball._SL1500_.jpg" src="https://m.media-amazon.com/images/I/small.jpg"><span class="a-price"><span class="a-offscreen">$24.97</span></span>`, new URL('https://www.amazon.com/dp/B000'));
    ok(amz.name === 'Wilson Football, Official Size' && /_SL1500_/.test(amz.image_url) && amz.price_cents === 2497, 'link autofill reads an Amazon-style page');
    const og = parseProductPage('<title>Cozy Blanket | Target</title><meta property="og:title" content="Cozy Blanket | Target"><meta name="twitter:image" content="//img.example/b.jpg"><script>{"current_retail":25.5}</script>', U);
    ok(og.name === 'Cozy Blanket', 'link autofill trims the store name off the title');
    ok(og.image_url === 'https://img.example/b.jpg' && og.price_cents === 2550, 'link autofill resolves image links and embedded prices');
    const dyn = parseProductPage(`<title>Thing</title><img id="imgTagWrapper" data-a-dynamic-image="{&quot;https://m.media-amazon.com/images/I/big.jpg&quot;:[500,500]}">`, U);
    ok(dyn.image_url === 'https://m.media-amazon.com/images/I/big.jpg', 'link autofill finds images listed in page data');
    const bot = parseProductPage('<title>Robot Check</title><p>Enter the characters you see below</p>', U);
    ok(bot.blocked === true && bot.name === null, 'a bot-check page is reported as blocked, not saved as a gift name');

    console.log(`\n${passed} checks passed`);
  } finally {
    await pool.query(`delete from wl_users where email like $1`, [`%.${stamp}@example.test`]).catch(() => {});
    server.close();
    await pool.end();
  }
})().catch((e) => { console.error('\nFAILED:', e.message); process.exit(1); });
