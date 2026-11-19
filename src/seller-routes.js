// Área do vendedor (19/11/2026). O vendedor entra com o código do Winthor + PIN de 4 números,
// busca produtos do site e manda o link já com ?v=CÓDIGO. O site (Shopify) guarda o código
// e o pedido chega com "Vendedor: CÓDIGO". Aqui só contamos os links mandados.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import fstatic from '@fastify/static';
import { db } from './db.js';
import { config, ROOT } from './config.js';
import { hashPassword, verifyPassword, newToken, sha256 } from './auth.js';
import { loadSession, audit } from './admin-routes.js';

const COOKIE = 'dv_vend';
const SESSION_DAYS = 30;
const LOCK_AFTER = 5, LOCK_MIN = 15;
const SHOP = (process.env.SHOP_URL || 'https://divanmoveis.com.br').replace(/\/$/, '');
const CSP = "default-src 'self'; img-src 'self' data: https://cdn.shopify.com; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

const cleanCode = (c) => { const s = String(c ?? '').trim(); return /^\d{1,5}$/.test(s) ? String(Number(s)) : null; };
const cleanPin = (p) => { const s = String(p ?? '').trim(); return /^\d{4}$/.test(s) ? s : null; };
const newPin = () => String(crypto.randomInt(0, 10000)).padStart(4, '0');

// ---------- sessão do vendedor ----------
async function sellerFromReq(req) {
  const token = req.cookies?.[COOKIE];
  if (!token || token.length > 100) return null;
  const s = await db.one(`SELECT ss.id AS sid, v.* FROM seller_sessions ss JOIN sellers v ON v.id=ss.seller_id
    WHERE ss.token_hash=$1 AND ss.revoked_at IS NULL AND ss.expires_at > now()`, [sha256(token)]);
  if (!s || !s.is_active) return null;
  await db.query(`UPDATE seller_sessions SET last_seen_at=now(), expires_at = now() + interval '${SESSION_DAYS} days' WHERE id=$1`, [s.sid]);
  return s;
}
const publicSeller = (s) => ({ code: s.code, name: s.name, store: s.store });

// ---------- busca no site ----------
const cache = new Map();
function money(v) { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; }
function handleOf(url) { const m = String(url || '').match(/\/products\/([a-z0-9][a-z0-9-]*)/i); return m ? m[1] : null; }
function thumb(url) {
  try { const u = new URL(url); if (u.hostname !== 'cdn.shopify.com') return null; u.searchParams.set('width', '200'); return u.toString(); } catch { return null; }
}
export async function searchProducts(q) {
  const key = q.toLowerCase();
  const hit = cache.get(key);
  if (hit && hit.t > Date.now() - 60_000) return hit.items;
  const url = `${SHOP}/search/suggest.json?q=${encodeURIComponent(q)}&resources%5Btype%5D=product&resources%5Blimit%5D=10&resources%5Boptions%5D%5Bunavailable_products%5D=hide`;
  const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
  if (!r.ok) throw new Error('site ' + r.status);
  const j = await r.json();
  const items = (j?.resources?.results?.products || [])
    .filter((p) => p.available !== false)
    .map((p) => {
      const handle = handleOf(p.url);
      const price = money(p.price);
      const compare = money(p.compare_at_price_max);
      return handle && price ? {
        handle, title: String(p.title || '').slice(0, 160), price,
        compare: compare && compare > price ? compare : null,
        image: thumb(p.featured_image?.url || p.image),
      } : null;
    })
    .filter(Boolean);
  cache.set(key, { t: Date.now(), items });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return items;
}

export default async function sellerRoutes(app) {
  await app.register(fstatic, { root: path.join(ROOT, 'vendedor'), prefix: '/vendedor/static/', decorateReply: false, maxAge: 0 });

  // CSRF nas chamadas que gravam + sem cache + fora do Google
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/vendedor')) return;
    if (req.url.startsWith('/vendedor/api') && req.method !== 'GET') {
      if (req.headers['x-dv'] !== '1') return reply.code(403).send({ error: 'Requisição inválida' });
      const origin = req.headers.origin;
      if (origin) { let ok = false; try { ok = new URL(origin).host === req.headers.host; } catch {} if (!ok) return reply.code(403).send({ error: 'Origem inválida' }); }
    }
    reply.header('cache-control', 'no-store');
    reply.header('x-robots-tag', 'noindex, nofollow');
    reply.header('content-security-policy', CSP);
  });

  const needSeller = async (req, reply) => {
    const s = await sellerFromReq(req);
    if (!s) return reply.code(401).send({ error: 'Entre de novo com seu código e senha.' });
    req.seller = s;
  };

  // ---------- página ----------
  const page = () => fs.readFileSync(path.join(ROOT, 'vendedor', 'index.html'), 'utf8');
  app.get('/vendedor', async (req, reply) => reply.type('text/html; charset=utf-8').send(page()));
  app.get('/vendedor/', async (req, reply) => reply.redirect('/vendedor', 302));

  // ---------- entrar / sair ----------
  app.post('/vendedor/api/entrar', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const code = cleanCode(req.body?.codigo), pin = cleanPin(req.body?.pin);
    const fail = { error: 'Código ou senha não conferem.' };
    if (!code || !pin) return reply.code(400).send(fail);
    const s = await db.one('SELECT * FROM sellers WHERE code=$1', [code]);
    if (!s || !s.is_active || !s.pin_hash) { await hashPassword(pin); return reply.code(401).send(fail); }
    if (s.locked_until && new Date(s.locked_until) > new Date())
      return reply.code(429).send({ error: 'Muitas tentativas. Espere 15 minutos ou fale com o gerente da loja.' });
    if (!(await verifyPassword(pin, s.pin_hash))) {
      const n = s.failed_attempts + 1;
      await db.query(`UPDATE sellers SET failed_attempts=$2, locked_until = CASE WHEN $2 >= ${LOCK_AFTER} THEN now() + interval '${LOCK_MIN} minutes' ELSE locked_until END WHERE id=$1`, [s.id, n]);
      return reply.code(401).send(n >= LOCK_AFTER ? { error: 'Muitas tentativas. Espere 15 minutos ou fale com o gerente da loja.' } : fail);
    }
    await db.query('UPDATE sellers SET failed_attempts=0, locked_until=NULL, last_login_at=now() WHERE id=$1', [s.id]);
    const token = newToken();
    await db.query(`INSERT INTO seller_sessions(seller_id, token_hash, expires_at) VALUES($1,$2, now() + interval '${SESSION_DAYS} days')`, [s.id, sha256(token)]);
    reply.setCookie(COOKIE, token, { path: '/vendedor', httpOnly: true, sameSite: 'strict', secure: config.isProd || req.protocol === 'https', maxAge: 60 * 60 * 24 * SESSION_DAYS });
    return { seller: publicSeller(s), shop: SHOP };
  });
  app.get('/vendedor/api/eu', async (req, reply) => {
    const s = await sellerFromReq(req);
    if (!s) return reply.code(401).send({ error: 'Faça login' });
    return { seller: publicSeller(s), shop: SHOP };
  });
  app.post('/vendedor/api/sair', async (req, reply) => {
    const token = req.cookies?.[COOKIE];
    if (token) await db.query('UPDATE seller_sessions SET revoked_at=now() WHERE token_hash=$1', [sha256(token)]);
    reply.clearCookie(COOKIE, { path: '/vendedor' });
    return { ok: true };
  });

  // ---------- busca ----------
  app.get('/vendedor/api/busca', { preHandler: needSeller, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const q = String(req.query.q || '').trim().slice(0, 60);
    if (q.length < 2) return { items: [] };
    try { return { items: await searchProducts(q) }; }
    catch { return reply.code(502).send({ error: 'O site não respondeu. Tente de novo em alguns segundos.' }); }
  });

  // ---------- registro do link mandado ----------
  app.post('/vendedor/api/link', { preHandler: needSeller, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = req.body || {};
    const action = b.acao === 'whatsapp' ? 'whatsapp' : b.acao === 'copiar' ? 'copiar' : null;
    const handle = b.produto ? (/^[a-z0-9][a-z0-9-]{0,200}$/i.test(String(b.produto)) ? String(b.produto) : null) : null;
    if (!action || (b.produto && !handle)) return reply.code(400).send({ error: 'Dados inválidos' });
    const s = req.seller;
    await db.query(`INSERT INTO seller_links(seller_code, seller_name, store, action, kind, product_handle, product_title)
      VALUES($1,$2,$3,$4,$5,$6,$7)`, [s.code, s.name, s.store, action, handle ? 'produto' : 'site', handle, String(b.titulo || '').slice(0, 160) || null]);
    return { ok: true };
  });

  // ---------- painel: vendedores (só administrador) ----------
  const adminOnly = {
    preHandler: async (req, reply) => {
      const s = await loadSession(req);
      if (!s || s.stage !== 'full') return reply.code(401).send({ error: 'Faça login' });
      if (s.role !== 'admin') return reply.code(403).send({ error: 'Sem permissão' });
      req.user = s;
    },
  };
  const anyRole = {
    preHandler: async (req, reply) => {
      const s = await loadSession(req);
      if (!s || s.stage !== 'full') return reply.code(401).send({ error: 'Faça login' });
      req.user = s;
    },
  };

  app.get('/admin/api/sellers', anyRole, async (req) => {
    const days = Math.min(365, Math.max(1, Number(req.query.dias) || 30));
    const rows = await db.all(`SELECT v.id, v.code, v.name, v.store, v.is_active, (v.pin_hash IS NOT NULL) AS has_pin, v.last_login_at, v.locked_until,
        count(l.id) FILTER (WHERE l.action='whatsapp')::int AS whatsapp,
        count(l.id) FILTER (WHERE l.action='copiar')::int AS copiar,
        max(l.occurred_at) AS last_link_at
      FROM sellers v LEFT JOIN seller_links l ON l.seller_code=v.code AND l.occurred_at > now() - ($1 || ' days')::interval
      GROUP BY v.id ORDER BY v.store, v.name`, [String(days)]);
    return { days, rows };
  });

  // Importar a lista (código, nome, loja). Atualiza nome e loja de quem já existe; não mexe no PIN.
  app.post('/admin/api/sellers/import', adminOnly, async (req, reply) => {
    const list = Array.isArray(req.body?.vendedores) ? req.body.vendedores : null;
    if (!list || !list.length || list.length > 500) return reply.code(400).send({ error: 'Lista vazia ou grande demais.' });
    const seen = new Set(); const clean = [];
    for (const [i, v] of list.entries()) {
      const code = cleanCode(v.codigo), name = String(v.nome || '').trim().slice(0, 80), store = String(v.loja || '').trim().slice(0, 40);
      if (!code || !name) return reply.code(400).send({ error: `Linha ${i + 1}: código ou nome inválido.` });
      if (seen.has(code)) return reply.code(400).send({ error: `Código ${code} repetido na lista.` });
      seen.add(code); clean.push({ code, name, store });
    }
    let novos = 0;
    for (const v of clean) {
      const r = await db.one(`INSERT INTO sellers(code,name,store) VALUES($1,$2,$3)
        ON CONFLICT(code) DO UPDATE SET name=EXCLUDED.name, store=EXCLUDED.store, updated_at=now() RETURNING (xmax = 0) AS novo`, [v.code, v.name, v.store]);
      if (r?.novo) novos++;
    }
    await audit(req, 'importou', 'vendedores', null, { total: clean.length, novos });
    return { total: clean.length, novos };
  });

  // Editar um vendedor: nome, loja, ativo, gerar PIN novo, liberar bloqueio
  app.put('/admin/api/sellers/:id', adminOnly, async (req, reply) => {
    const id = Number(req.params.id);
    const before = await db.one('SELECT * FROM sellers WHERE id=$1', [id]);
    if (!before) return reply.code(404).send({ error: 'Vendedor não encontrado' });
    const b = req.body || {};
    const v = {
      name: String(b.nome ?? before.name).trim().slice(0, 80) || before.name,
      store: String(b.loja ?? before.store).trim().slice(0, 40),
      is_active: typeof b.ativo === 'boolean' ? b.ativo : before.is_active,
    };
    await db.query('UPDATE sellers SET name=$2, store=$3, is_active=$4, updated_at=now() WHERE id=$1', [id, v.name, v.store, v.is_active]);
    let pin = null;
    if (b.gerar_pin) {
      pin = newPin();
      await db.query('UPDATE sellers SET pin_hash=$2, failed_attempts=0, locked_until=NULL WHERE id=$1', [id, await hashPassword(pin)]);
      await audit(req, 'gerou_pin', 'vendedor', before.code);
    }
    if (b.desbloquear) await db.query('UPDATE sellers SET failed_attempts=0, locked_until=NULL WHERE id=$1', [id]);
    if (!v.is_active || pin) await db.query('UPDATE seller_sessions SET revoked_at=now() WHERE seller_id=$1 AND revoked_at IS NULL', [id]);
    const ch = {};
    for (const k of ['name', 'store', 'is_active']) if (before[k] !== v[k]) ch[k] = { de: before[k], para: v[k] };
    if (Object.keys(ch).length) await audit(req, 'alterou', 'vendedor', before.code, ch);
    return { ok: true, pin };
  });

  // Exportar os links mandados (CSV)
  app.get('/admin/api/sellers/links.csv', anyRole, async (req, reply) => {
    const days = Math.min(365, Math.max(1, Number(req.query.dias) || 30));
    const rows = await db.all(`SELECT occurred_at, seller_code, seller_name, store, action, kind, product_title, product_handle
      FROM seller_links WHERE occurred_at > now() - ($1 || ' days')::interval ORDER BY occurred_at DESC LIMIT 50000`, [String(days)]);
    const q = (s) => { const t = String(s ?? ''); return /[";\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const fmt = (d) => new Date(d).toLocaleString('pt-BR', { timeZone: config.tz });
    const csv = ['Data e hora;Código;Vendedor;Loja;Ação;Tipo;Produto;Link'].concat(rows.map((r) =>
      [fmt(r.occurred_at), r.seller_code, r.seller_name, r.store, r.action === 'whatsapp' ? 'WhatsApp' : 'Copiou', r.kind === 'site' ? 'Site inteiro' : 'Produto', r.product_title,
        r.product_handle ? `${SHOP}/products/${r.product_handle}?v=${r.seller_code}` : `${SHOP}/?v=${r.seller_code}`].map(q).join(';'))).join('\n');
    await audit(req, 'exportou_csv', 'links_vendedores', null, { dias: days, linhas: rows.length });
    reply.header('content-disposition', `attachment; filename="links-vendedores-${days}d.csv"`);
    return reply.type('text/csv; charset=utf-8').send('﻿' + csv);
  });
}
