// Acesso extra da equipe antes de /admin e /vendedor (23/12/2026)
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = 'data-test-acesso';
process.env.REQUIRE_2FA = 'false';
import crypto from 'node:crypto';
// hash no mesmo formato do auth.js, calculado antes de carregar a configuração
const sal = crypto.randomBytes(16);
const chave = crypto.scryptSync('senha-de-teste-123', sal, 64, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
process.env.ACESSO_EQUIPE_HASH = `scrypt:${2 ** 15}:${sal.toString('base64')}:${chave.toString('base64')}`;
const { initDb, db } = await import('../src/db.js');
const { buildApp } = await import('../src/app.js');

let app;
const cookieOf = (r) => [].concat(r.headers['set-cookie'] || []).map(String).find((c) => c.startsWith('dv_eq='))?.split(';')[0];
test.before(async () => { await initDb({ memory: true }); app = await buildApp({ logger: false }); });
test.after(async () => { await app.close(); await db.close(); });

test('sem o acesso, /admin e /vendedor mostram só a página neutra', async () => {
  for (const url of ['/admin', '/vendedor', '/admin?x=1']) {
    const r = await app.inject({ url });
    assert.equal(r.statusCode, 401, url);
    assert.match(r.body, /Acesso restrito/);
    assert.doesNotMatch(r.body, /Divan|logo|brand|Área do vendedor|CNPJ/i, url);
    assert.equal(r.headers['x-robots-tag'], 'noindex, nofollow');
  }
});

test('sem o acesso, arquivos e APIs das áreas ficam fechados', async () => {
  assert.equal((await app.inject({ url: '/admin/static/app.js' })).statusCode, 404);
  assert.equal((await app.inject({ url: '/vendedor/static/app.css' })).statusCode, 404);
  assert.equal((await app.inject({ url: '/admin/vendor/chart.umd.min.js' })).statusCode, 404);
  assert.equal((await app.inject({ url: '/admin/api/me' })).statusCode, 401);
  const r = await app.inject({ method: 'POST', url: '/admin/api/login', headers: { 'x-dv': '1', 'content-type': 'application/json' }, payload: { email: 'a@b.c', password: 'x' } });
  assert.equal(r.statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/vendedor/api/entrar', headers: { 'x-dv': '1', 'content-type': 'application/json' }, payload: {} })).statusCode, 401);
});

test('página inicial, privacidade, saúde e arquivos públicos seguem abertos', async () => {
  const home = await app.inject({ url: '/' });
  assert.equal(home.statusCode, 200);
  assert.match(home.body, /Divan/);
  assert.equal((await app.inject({ url: '/privacidade' })).statusCode, 200);
  assert.equal((await app.inject({ url: '/health' })).statusCode, 200);
  assert.equal((await app.inject({ url: '/static/brand/icon.png' })).statusCode, 200);
  assert.equal((await app.inject({ url: '/static/acesso.css' })).statusCode, 200);
});

test('senha errada não libera', async () => {
  const r = await app.inject({ method: 'POST', url: '/acesso-equipe', payload: 'senha=errada&volta=%2Fadmin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.statusCode, 401);
  assert.match(r.body, /Senha incorreta/);
  assert.equal(cookieOf(r), undefined);
});

test('senha certa libera e mostra a tela de login atual', async () => {
  const r = await app.inject({ method: 'POST', url: '/acesso-equipe', payload: 'senha=senha-de-teste-123&volta=%2Fvendedor', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.statusCode, 303);
  assert.equal(r.headers.location, '/vendedor');
  const c = cookieOf(r);
  assert.ok(c);
  const v = await app.inject({ url: '/vendedor', headers: { cookie: c } });
  assert.equal(v.statusCode, 200);
  assert.match(v.body, /Área do vendedor/);
  const a = await app.inject({ url: '/admin', headers: { cookie: c } });
  assert.equal(a.statusCode, 200);
  assert.match(a.body, /Divan/);
  assert.equal((await app.inject({ url: '/admin/static/app.js', headers: { cookie: c } })).statusCode, 200);
  assert.doesNotMatch((await app.inject({ url: '/admin/api/me', headers: { cookie: c } })).body, /Acesso restrito/); // agora é o login de sempre que responde
});

test('não redireciona para fora das áreas', async () => {
  const r = await app.inject({ method: 'POST', url: '/acesso-equipe', payload: 'senha=senha-de-teste-123&volta=https%3A%2F%2Fevil.example', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.headers.location, '/vendedor');
});
