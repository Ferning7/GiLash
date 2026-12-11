// ════════════════════════════════════════════════════════════════════
// Giovanna Lash — Worker único: serve o site e a API
//
// O site em public/ é servido pelo binding de assets (não consome cota
// de requisições); tudo em /api/* cai aqui. Como os dois vivem no mesmo
// domínio, não existe mais CORS entre frontend e backend.
// ════════════════════════════════════════════════════════════════════

import { Hono } from 'hono';
import publico from './routes/publico.js';
import agendamentos from './routes/agendamentos.js';
import gerenciador from './routes/gerenciador.js';
import { rodarCron } from './cron.js';

const app = new Hono();

// ── Cabeçalhos de segurança (o que o helmet fazia no Express) ──
app.use('*', async (c, next) => {
  await next();

  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  // Fechado: nenhuma fonte, script ou iframe externo. A vitrine, que
  // precisa de Google Fonts e do mapa, é outro Worker — separá-los é o
  // que permite manter esta política apertada.
  c.header('Content-Security-Policy', [
    "default-src 'self'",
    "img-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self'",
    // o login fala direto com o Supabase Auth
    "connect-src 'self' https://*.supabase.co",
    "frame-src 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; '));
});

// Respostas de API nunca devem ser cacheadas por intermediários:
// disponibilidade de horário muda a cada segundo.
app.use('/api/*', async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-store');
});

app.route('/api', publico);
app.route('/api/agendamentos', agendamentos);
app.route('/api/gerenciador', gerenciador);

app.get('/api/health', (c) => c.json({ status: 'ok', hora: new Date().toISOString() }));

// A raiz deste domínio é a agenda, não uma vitrine: quem abre o
// endereço quer marcar horário, então vai direto para lá. É o ponto
// da separação — ninguém precisa atravessar a landing para agendar.
app.get('/', (c) => c.redirect('/agendar', 302));

app.notFound(async (c) => {
  if (c.req.path.startsWith('/api')) {
    return c.json({ erro: 'Rota não encontrada.' }, 404);
  }

  // Caminho de página: devolve a página 404 do site, não JSON
  const url = new URL(c.req.url);
  url.pathname = '/404.html';
  const res = await c.env.ASSETS.fetch(new Request(url, { method: 'GET' }));
  return new Response(res.body, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } });
});

app.onError((err, c) => {
  console.error('[erro não tratado]', err?.stack || err?.message || err);
  return c.json({ erro: 'Erro interno do servidor.' }, 500);
});

export default {
  fetch: app.fetch,

  // Cron Trigger — configurado em wrangler.toml
  async scheduled(event, env, ctx) {
    ctx.waitUntil(rodarCron(env));
  },
};
