// ── Alertas para quem cuida do sistema ──
//
// Quando algo dá errado no servidor, avisa por Telegram (o principal,
// que chega no celular) e por email. Cada canal só funciona se os
// segredos dele estiverem configurados:
//
//   TELEGRAM_TOKEN    token do robô, dado pelo @BotFather
//   TELEGRAM_CHAT_ID  o chat de quem recebe (ver README)
//   ALERTA_EMAIL      email de quem recebe (opcional)
//
// Sem nenhum deles, os alertas ficam só no log da Cloudflare.
//
// Para não virar uma enxurrada, o mesmo tipo de alerta sai no máximo
// uma vez por hora. O controle usa o cache da Cloudflare, que é por
// região: na prática, um aviso por hora por problema.

import { enviarEmail } from './email.js';

const UMA_HORA = 3600;

/**
 * @param env      ambiente do Worker
 * @param tipo     chave curta do problema, usada no limite de 1 por hora
 * @param titulo   uma linha, o que aconteceu
 * @param detalhe  texto livre: mensagem do erro, rota, o que fazer
 */
export async function alertar(env, { tipo, titulo, detalhe = '' }) {
  if (!env?.TELEGRAM_TOKEN && !env?.ALERTA_EMAIL) return;

  try {
    if (await jaAvisou(tipo)) return;
  } catch { /* sem cache (testes): avisa assim mesmo */ }

  const texto = String(detalhe).slice(0, 1500);
  await Promise.all([
    telegram(env, `⚠️ <b>Agenda Giovanna Lash</b>\n${escapar(titulo)}\n\n<code>${escapar(texto)}</code>`),
    env.ALERTA_EMAIL && enviarEmail(env, {
      para: env.ALERTA_EMAIL,
      assunto: `Agenda Giovanna Lash: ${titulo}`,
      html: `<p>${escapar(titulo)}</p><pre style="white-space:pre-wrap">${escapar(texto)}</pre>`,
    }),
  ]);
}

/** Envia uma mensagem no Telegram. Nunca lança. */
export async function telegram(env, html) {
  if (!env?.TELEGRAM_TOKEN || !env?.TELEGRAM_CHAT_ID) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_CHAT_ID,
        text: html,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
    });
    if (!res.ok) console.error('[telegram] respondeu', res.status, await res.text());
    return res.ok;
  } catch (err) {
    console.error('[telegram] falhou:', err?.message);
    return false;
  }
}

async function jaAvisou(tipo) {
  const chave = new Request(`https://alerta.interno/${encodeURIComponent(tipo)}`);
  const cache = caches.default;
  if (await cache.match(chave)) return true;
  await cache.put(chave, new Response('1', { headers: { 'cache-control': `max-age=${UMA_HORA}` } }));
  return false;
}

const escapar = (s) => String(s ?? '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/**
 * Aviso de agendamento para a Giovanna: Telegram dela (TELEGRAM_CHAT_ID_GIOVANNA,
 * no mesmo robô) e email (se a Brevo estiver configurada). Nunca lança.
 * Devolve true se ao menos um canal entregou.
 */
export async function avisarGiovanna(env, msg, { link = true } = {}) {
  const rodape = link && env?.SITE_URL ? `\n\n<a href="${env.SITE_URL}/gerenciador">Abrir o gerenciador</a>` : '';
  const [tg, email] = await Promise.all([
    msg.telegram && env?.TELEGRAM_CHAT_ID_GIOVANNA
      ? telegram({ ...env, TELEGRAM_CHAT_ID: env.TELEGRAM_CHAT_ID_GIOVANNA }, msg.telegram + rodape)
      : false,
    msg.html ? enviarEmail(env, msg) : false,
  ]);
  return tg || email;
}

/** Dispara sem segurar a resposta (dentro do Worker) ou só ignora (testes). */
export function alertarDepois(c, alerta) {
  try { c.executionCtx.waitUntil(alertar(c.env, alerta)); } catch { /* fora do Worker */ }
}
