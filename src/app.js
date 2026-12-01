import path from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import fstatic from '@fastify/static';
import formbody from '@fastify/formbody';
import rateLimit from '@fastify/rate-limit';
import { config, ROOT } from './config.js';
import publicRoutes from './public-routes.js';
import adminRoutes from './admin-routes.js';
import sellerRoutes from './seller-routes.js';

export async function buildApp({ logger = true } = {}) {
  const app = Fastify({
    logger: logger ? { level: 'warn' } : false,
    trustProxy: config.trustProxy,
    bodyLimit: 64 * 1024,
  });

  // Definido antes dos plugins para valer em todas as rotas (os plugins herdam o tratador vigente ao serem registrados)
  app.setErrorHandler((err, req, reply) => {
    if (err.statusCode === 429) return reply.code(429).send({ error: 'Muitas tentativas. Aguarde um pouco.' });
    req.log.error(err);
    const code = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    // Mensagens sempre em português (erros do Fastify vêm em inglês)
    const pt = { 400: 'Dados inválidos. Confira os campos e tente de novo.', 401: 'Faça login', 403: 'Sem permissão', 404: 'Não encontrado',
      413: 'O conteúdo enviado é grande demais.', 415: 'Formato de dados não aceito.' };
    return reply.code(code).send({ error: code === 500 ? 'Erro interno no servidor. Tente de novo em instantes.' : (pt[code] || 'Não foi possível concluir. Tente de novo.') });
  });
  app.addContentTypeParser('text/plain', { parseAs: 'string', bodyLimit: 8 * 1024 }, (req, body, done) => done(null, body));
  await app.register(cookie);
  await app.register(formbody);
  await app.register(rateLimit, { global: false });

  // Cabeçalhos de segurança
  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', reply.getHeader('referrer-policy') || 'strict-origin-when-cross-origin');
    reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    if (!reply.getHeader('content-security-policy')) reply.header('content-security-policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    if (config.isProd) reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    return payload;
  });

  await app.register(fstatic, { root: path.join(ROOT, 'public'), prefix: '/static/', maxAge: '7d' });
  await app.register(fstatic, { root: path.join(ROOT, 'admin'), prefix: '/admin/static/', decorateReply: false, maxAge: 0 });
  await app.register(fstatic, { root: path.join(ROOT, 'node_modules', 'chart.js', 'dist'), prefix: '/admin/vendor/', decorateReply: false, allowedPath: (p) => p === '/chart.umd.min.js' });

  await app.register(publicRoutes);
  await app.register(adminRoutes);
  await app.register(sellerRoutes);

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/admin/api') || req.url.startsWith('/vendedor/api')) return reply.code(404).send({ error: 'Não encontrado' });
    return reply.redirect('/', 302);
  });
  return app;
}
