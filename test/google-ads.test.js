// Ajustes da página inicial para a análise do Google Ads (23/12/2026)
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = 'data-test-google';
process.env.REQUIRE_2FA = 'false';
const { initDb, db, getSetting, setSetting } = await import('../src/db.js');
const { seed } = await import('../src/seed.js');
const { buildApp } = await import('../src/app.js');
const ANTIGA = 'Móveis, colchões e eletro com montagem e frete inclusos no sul do ES.';
const ofertas = () => db.one("SELECT url FROM ctas WHERE key='ofertas'");
let app;
test.before(async () => {
  await initDb({ memory: true }); await seed();
  // volta ao estado que está no ar hoje e roda a atualização
  await setSetting('page', { ...(await getSetting('page')), intro: ANTIGA, footer: 'RODAPÉ DO PAINEL' });
  await db.query("UPDATE ctas SET url='https://www.divanmoveis.com.br/campanha' WHERE key='ofertas'");
  await setSetting('data_version', 2);
  app = await buildApp({ logger: false });
});
test.after(async () => { await app.close(); await db.close(); });

test('atualização troca só a abertura e o botão de ofertas, e guarda o anterior', async () => {
  const outros = () => db.all("SELECT * FROM ctas WHERE key<>'ofertas' ORDER BY id");
  const antes = [await outros(), await db.all('SELECT * FROM stores ORDER BY id'), await db.all('SELECT * FROM users ORDER BY id')];
  await seed();
  assert.deepEqual([await outros(), await db.all('SELECT * FROM stores ORDER BY id'), await db.all('SELECT * FROM users ORDER BY id')], antes);
  const p = await getSetting('page');
  assert.doesNotMatch(p.intro, /inclus|grátis/i);
  assert.equal(p.footer, 'RODAPÉ DO PAINEL');
  assert.equal((await ofertas()).url, 'https://divanmoveis.com.br/collections/ofertas-da-semana');
  assert.deepEqual(await getSetting('data_v3_antes'), { intro: ANTIGA, ofertas_url: 'https://www.divanmoveis.com.br/campanha' });
});

test('não desfaz mudança feita depois no painel', async () => {
  await setSetting('page', { ...(await getSetting('page')), intro: 'Texto novo do painel' });
  await db.query("UPDATE ctas SET url='https://divanmoveis.com.br/collections/x' WHERE key='ofertas'");
  await seed();
  assert.equal((await getSetting('page')).intro, 'Texto novo do painel');
  assert.equal((await ofertas()).url, 'https://divanmoveis.com.br/collections/x');
});

test('página inicial diz de quem é e leva à loja', async () => {
  const { body } = await app.inject({ url: '/' });
  assert.match(body, /canal de atendimento das lojas físicas da Divan Móveis \(VF Comercial Ltda\)/);
  assert.match(body, /<a href="https:\/\/divanmoveis\.com\.br\/">divanmoveis\.com\.br<\/a>/);
  assert.doesNotMatch(body, /inclusos|grátis/i);
});

test('robots.txt de verdade', async () => {
  const r = await app.inject({ url: '/robots.txt' });
  assert.equal(r.statusCode, 200);
  assert.match(r.headers['content-type'], /text\/plain/);
  for (const p of ['/admin', '/vendedor', '/r/', '/c/', '/rota/', '/avaliar']) assert.ok(r.body.includes(`Disallow: ${p}\n`), p);
  assert.match(r.body, /Allow: \/\$\n/);
});
