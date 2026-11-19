// Área do vendedor: entrar com código + PIN, busca (site simulado), registro dos links, painel.
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = 'data-test-vendedor';
process.env.REQUIRE_2FA = 'false';
const { initDb, db } = await import('../src/db.js');
const { buildApp } = await import('../src/app.js');
const { hashPassword } = await import('../src/auth.js');

let app;
const H = { 'x-dv': '1', 'content-type': 'application/json' };
const cookieOf = (r, name) => [].concat(r.headers['set-cookie'] || []).map(String).find((c) => c.startsWith(name + '='))?.split(';')[0];

// Site simulado: a busca pública da Shopify
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opt) => {
  if (String(url).includes('/search/suggest.json')) {
    return new Response(JSON.stringify({ resources: { results: { products: [
      { title: 'Guarda-Roupa Lorena', price: '1599.90', compare_at_price_max: '2399.90', url: '/products/roupeiro-lorena?_pos=1&_sid=x', available: true, featured_image: { url: 'https://cdn.shopify.com/s/files/a.jpg?v=1' } },
      { title: 'Esgotado', price: '999.90', url: '/products/esgotado', available: false },
      { title: 'Foto de fora', price: '10', url: '/products/fora', available: true, featured_image: { url: 'https://evil.example/a.jpg' } },
    ] } } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return realFetch(url, opt);
};

test.before(async () => {
  await initDb({ memory: true });
  app = await buildApp({ logger: false });
  await db.query("INSERT INTO sellers(code,name,store,pin_hash) VALUES('154','Samuel Medeiros','Guaçuí',$1)", [await hashPassword('4821')]);
  await db.query("INSERT INTO sellers(code,name,store,pin_hash,is_active) VALUES('999','Saiu','BNH',$1,false)", [await hashPassword('1111')]);
});
test.after(async () => { await app.close(); await db.close(); });

test('página /vendedor abre, fora do Google e libera fotos só do cdn da Shopify', async () => {
  const r = await app.inject({ url: '/vendedor' });
  assert.equal(r.statusCode, 200);
  assert.match(r.body, /Área do vendedor/);
  assert.equal(r.headers['x-robots-tag'], 'noindex, nofollow');
  assert.match(r.headers['content-security-policy'], /img-src 'self' data: https:\/\/cdn\.shopify\.com/);
  const home = await app.inject({ url: '/' });
  assert.doesNotMatch(home.headers['content-security-policy'], /cdn\.shopify\.com/);
});

test('sem login: busca e registro pedem para entrar', async () => {
  assert.equal((await app.inject({ url: '/vendedor/api/busca?q=sofa' })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/vendedor/api/link', headers: H, payload: { acao: 'copiar' } })).statusCode, 401);
});

test('PIN errado não entra; vendedor inativo não entra; sem cabeçalho x-dv é recusado', async () => {
  assert.equal((await app.inject({ method: 'POST', url: '/vendedor/api/entrar', headers: H, payload: { codigo: '154', pin: '0000' } })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/vendedor/api/entrar', headers: H, payload: { codigo: '999', pin: '1111' } })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/vendedor/api/entrar', headers: { 'content-type': 'application/json' }, payload: { codigo: '154', pin: '4821' } })).statusCode, 403);
});

test('entra, busca, ignora esgotado e foto de fora, registra o link com loja', async () => {
  const r = await app.inject({ method: 'POST', url: '/vendedor/api/entrar', headers: H, payload: { codigo: '154', pin: '4821' } });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.json().seller, { code: '154', name: 'Samuel Medeiros', store: 'Guaçuí' });
  const ck = cookieOf(r, 'dv_vend'); assert.ok(ck);
  assert.match(String(r.headers['set-cookie']), /HttpOnly/i);
  const b = await app.inject({ url: '/vendedor/api/busca?q=lorena', headers: { cookie: ck } });
  const items = b.json().items;
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], { handle: 'roupeiro-lorena', title: 'Guarda-Roupa Lorena', price: 1599.9, compare: 2399.9, image: 'https://cdn.shopify.com/s/files/a.jpg?v=1&width=200' });
  assert.equal(items[1].image, null);
  const l = await app.inject({ method: 'POST', url: '/vendedor/api/link', headers: { ...H, cookie: ck }, payload: { acao: 'whatsapp', produto: 'roupeiro-lorena', titulo: 'Guarda-Roupa Lorena' } });
  assert.equal(l.statusCode, 200);
  await app.inject({ method: 'POST', url: '/vendedor/api/link', headers: { ...H, cookie: ck }, payload: { acao: 'copiar' } });
  const rows = await db.all('SELECT seller_code, store, action, kind, product_handle FROM seller_links ORDER BY id');
  assert.deepEqual(rows, [
    { seller_code: '154', store: 'Guaçuí', action: 'whatsapp', kind: 'produto', product_handle: 'roupeiro-lorena' },
    { seller_code: '154', store: 'Guaçuí', action: 'copiar', kind: 'site', product_handle: null },
  ]);
  const bad = await app.inject({ method: 'POST', url: '/vendedor/api/link', headers: { ...H, cookie: ck }, payload: { acao: 'whatsapp', produto: '../../x' } });
  assert.equal(bad.statusCode, 400);
  const sair = await app.inject({ method: 'POST', url: '/vendedor/api/sair', headers: { ...H, cookie: ck }, payload: {} });
  assert.equal(sair.statusCode, 200);
  assert.equal((await app.inject({ url: '/vendedor/api/eu', headers: { cookie: ck } })).statusCode, 401);
});

test('5 senhas erradas bloqueiam por 15 minutos, mesmo com a senha certa depois', async () => {
  await db.query("INSERT INTO sellers(code,name,store,pin_hash) VALUES('77','Teste','BNH',$1)", [await hashPassword('2468')]);
  for (let i = 0; i < 5; i++) await app.inject({ method: 'POST', url: '/vendedor/api/entrar', headers: H, payload: { codigo: '77', pin: '1357' } });
  const r = await app.inject({ method: 'POST', url: '/vendedor/api/entrar', headers: H, payload: { codigo: '77', pin: '2468' } });
  assert.equal(r.statusCode, 429);
});

test('painel: importar lista, gerar senha e ver contagem só com login de administrador', async () => {
  assert.equal((await app.inject({ url: '/admin/api/sellers' })).statusCode, 401);
  await db.query("INSERT INTO users(name,email,password_hash,role) VALUES('Adm','adm@teste.com',$1,'admin')", [await hashPassword('senhaforte123')]);
  const lg = await app.inject({ method: 'POST', url: '/admin/api/login', headers: H, payload: { email: 'adm@teste.com', password: 'senhaforte123' } });
  const ck = cookieOf(lg, 'dv_admin'); assert.ok(ck, 'login admin');
  const imp = await app.inject({ method: 'POST', url: '/admin/api/sellers/import', headers: { ...H, cookie: ck }, payload: { vendedores: [{ codigo: '154', nome: 'Samuel Medeiros', loja: 'Guaçuí' }, { codigo: '197', nome: 'Larissa Machado', loja: 'Guaçuí' }] } });
  assert.deepEqual(imp.json(), { total: 2, novos: 1 });
  const dup = await app.inject({ method: 'POST', url: '/admin/api/sellers/import', headers: { ...H, cookie: ck }, payload: { vendedores: [{ codigo: '1', nome: 'A' }, { codigo: '1', nome: 'B' }] } });
  assert.equal(dup.statusCode, 400);
  const lista = (await app.inject({ url: '/admin/api/sellers', headers: { cookie: ck } })).json().rows;
  const samuel = lista.find((x) => x.code === '154'); const larissa = lista.find((x) => x.code === '197');
  assert.equal(samuel.whatsapp, 1); assert.equal(samuel.copiar, 1); assert.equal(larissa.has_pin, false);
  const pin = (await app.inject({ method: 'PUT', url: '/admin/api/sellers/' + larissa.id, headers: { ...H, cookie: ck }, payload: { gerar_pin: true } })).json().pin;
  assert.match(pin, /^\d{4}$/);
  const ent = await app.inject({ method: 'POST', url: '/vendedor/api/entrar', headers: H, payload: { codigo: '197', pin } });
  assert.equal(ent.statusCode, 200);
  const csv = await app.inject({ url: '/admin/api/sellers/links.csv', headers: { cookie: ck } });
  assert.match(csv.body, /roupeiro-lorena\?v=154/);
});
