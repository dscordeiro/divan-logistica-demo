// Acesso da equipe (23/12/2026): uma senha a mais, antes de /admin e /vendedor.
// Quem não tem o acesso não vê a tela de login nem a marca: recebe só uma página neutra.
// O servidor guarda só o hash da senha, na variável ACESSO_EQUIPE_HASH (Easypanel).
// Sem ela, em produção, a área fica fechada para todos.
import crypto from 'node:crypto';
import { config } from './config.js';
import { verifyPassword } from './auth.js';

const COOKIE = 'dv_eq';
const DIAS = 30;
const AREA = /^\/(admin|vendedor)(\/|\?|$)/;

const marca = (hash) => crypto.createHmac('sha256', config.secret).update('acesso-equipe:' + hash).digest('hex');
const igual = (a, b) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const destino = (v) => (typeof v === 'string' && AREA.test(v) && !v.startsWith('//') ? v : '/vendedor');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function pagina(volta, erro) {
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Acesso restrito</title>
<link rel="stylesheet" href="/static/acesso.css?v=1">
</head><body>
<main class="acesso">
  <h1>Acesso restrito</h1>
  <p>Digite a senha de acesso para continuar.</p>
  <form method="post" action="/acesso-equipe">
    <input type="hidden" name="volta" value="${esc(volta)}">
    <label for="senha">Senha de acesso</label>
    <input id="senha" name="senha" type="password" autocomplete="current-password" required autofocus>
    ${erro ? '<p class="erro" role="alert">Senha incorreta. Tente de novo.</p>' : ''}
    <button type="submit">Continuar</button>
  </form>
</main>
</body></html>`;
}

export default async function teamGate(app) {
  const hash = config.teamAccessHash.replace(/:/g, '$');
  const ligado = Boolean(hash) || config.isProd;
  if (!ligado) return; // desenvolvimento e testes antigos sem a variável: sem o acesso extra
  const valor = hash ? marca(hash) : null;

  const liberado = (req) => valor && igual(req.cookies?.[COOKIE] || '', valor);

  app.addHook('onRequest', async (req, reply) => {
    const caminho = req.url.split('?')[0];
    if (!AREA.test(caminho + (caminho.endsWith('/') ? '' : '/'))) return;
    if (liberado(req)) return;
    reply.header('cache-control', 'no-store');
    reply.header('x-robots-tag', 'noindex, nofollow');
    if (caminho.startsWith('/admin/api') || caminho.startsWith('/vendedor/api')) {
      return reply.code(401).send({ error: 'Acesso restrito' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return reply.code(401).send({ error: 'Acesso restrito' });
    if (caminho.includes('/static/') || caminho.includes('/vendor/')) return reply.code(404).send('');
    return reply.code(401).type('text/html; charset=utf-8').send(pagina(destino(req.url), false));
  });

  app.post('/acesso-equipe', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = req.body || {};
    const volta = destino(b.volta);
    reply.header('cache-control', 'no-store');
    reply.header('x-robots-tag', 'noindex, nofollow');
    const ok = valor && String(b.senha || '').length <= 200 && await verifyPassword(String(b.senha || ''), hash);
    if (!ok) {
      return reply.code(401).type('text/html; charset=utf-8').send(pagina(volta, true));
    }
    reply.setCookie(COOKIE, valor, {
      path: '/', httpOnly: true, sameSite: 'lax', secure: config.isProd, maxAge: DIAS * 24 * 3600,
    });
    return reply.redirect(volta, 303);
  });
}

// Vale para o app inteiro (não fica preso dentro do plugin)
teamGate[Symbol.for('skip-override')] = true;
