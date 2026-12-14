// ── Email para a Giovanna Lash, via API HTTP da Brevo ──
//
// O nodemailer saiu junto com o Node: Worker não abre conexão SMTP.
// A Brevo entrega 300 emails/dia no plano gratuito, o que sobra para
// um studio (um email por agendamento + um resumo diário).

import { formatarData, hhmm } from './dates.js';

const ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

/**
 * Dispara um email. Nunca lança: falha de email não pode derrubar um
 * agendamento que já foi gravado.
 */
export async function enviarEmail(env, { assunto, html, para }) {
  const destino = para || env.PROFISSIONAL_EMAIL;
  if (!env.BREVO_API_KEY || !destino) return false;

  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'api-key':      env.BREVO_API_KEY,
        'content-type': 'application/json',
        'accept':       'application/json',
      },
      body: JSON.stringify({
        sender:      { name: 'Giovanna Lash', email: env.BREVO_SENDER || env.PROFISSIONAL_EMAIL },
        to:          [{ email: destino }],
        subject:     assunto,
        htmlContent: html,
      }),
    });

    if (!res.ok) {
      console.error('[email] Brevo respondeu', res.status, await res.text());
      return false;
    }
    return true;
  } catch (err) {
    console.error('[email] falhou:', err.message);
    return false;
  }
}

// ── Templates ──
// Email não lê o CSS do site: as cores vão inline, e saem todas daqui.
// Acompanha o bloco TEMA de public/css/app.css — mudou lá, muda aqui.
export const TEMA = {
  fundo:    '#0d0d0d',
  texto:    '#f5f0e8',
  apagado:  '#888888',
  borda:    '#333333',
  destaque: '#d45a5a',
  erro:     '#e05555',
};

const moldura = (titulo, cor, corpo) => `
  <div style="font-family:system-ui,sans-serif;background:${TEMA.fundo};color:${TEMA.texto};padding:32px;max-width:480px;margin:0 auto;border-radius:12px;">
    <h2 style="color:${cor};margin:0 0 20px;">${titulo}</h2>
    ${corpo}
  </div>`;

const linha = (rotulo, valor) => `
  <tr>
    <td style="padding:8px 0;color:${TEMA.apagado};font-size:13px;width:90px;">${rotulo}</td>
    <td style="padding:8px 0;color:${TEMA.texto};font-size:14px;font-weight:600;">${escapar(valor)}</td>
  </tr>`;

const tabela = ({ nome, telefone, servico, data, horario }) => `
  <table style="width:100%;border-collapse:collapse;">
    ${linha('Cliente',  nome)}
    ${linha('Telefone', telefone || '—')}
    ${linha('Serviço',  servico)}
    ${linha('Data',     formatarData(data))}
    ${linha('Horário',  hhmm(horario))}
  </table>`;

// Nome e telefone são digitados pelo cliente — escapar antes de
// interpolar no HTML do email.
function escapar(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

// Versão curta para o Telegram da Giovanna (HTML simples do Telegram:
// só <b>, <i>, <a>, <code>).
const resumoTelegram = (ag) => [
  `<b>${escapar(ag.nome)}</b>`,
  `${escapar(ag.servico)}`,
  `${formatarData(ag.data)} às ${hhmm(ag.horario)}`,
  ag.telefone ? `📱 ${escapar(ag.telefone)}` : '',
].filter(Boolean).join('\n');

export function emailNovoAgendamento(ag) {
  return {
    telegram: `✨ <b>Novo agendamento</b>\n\n${resumoTelegram(ag)}\n\nAguardando ficha e sinal.`,
    assunto: `✨ Novo agendamento — ${ag.nome} | ${formatarData(ag.data)} às ${hhmm(ag.horario)}`,
    html: moldura('✨ Novo Agendamento', TEMA.destaque, tabela(ag)),
  };
}

export function emailCancelamento(ag, porQuem = 'cliente') {
  const quem = porQuem === 'profissional' ? 'por você' : 'pelo cliente';
  return {
    telegram: `❌ <b>Cancelado ${porQuem === 'profissional' ? 'por você' : 'pela cliente'}</b>\n\n${resumoTelegram(ag)}\n\nO horário ficou livre.`,
    assunto: `❌ Agendamento cancelado ${quem} — ${ag.nome} | ${formatarData(ag.data)}`,
    html: moldura('❌ Agendamento Cancelado', TEMA.erro,
      `<p style="color:${TEMA.apagado};margin:0 0 16px;">Cancelado ${quem}.</p>${tabela(ag)}`),
  };
}

export function emailAgendaDoDia(dataISO, agendamentos) {
  const itens = agendamentos.length
    ? agendamentos.map(a =>
        `<li style="margin-bottom:6px;">${hhmm(a.horario)} — <strong>${escapar(a.nome)}</strong> (${escapar(a.servico)})</li>`
      ).join('')
    : `<li style="color:${TEMA.apagado};">Nenhum agendamento.</li>`;

  const linhasTg = agendamentos.length
    ? agendamentos.map(a => `${hhmm(a.horario)}  <b>${escapar(a.nome)}</b> · ${escapar(a.servico)}`).join('\n')
    : 'Nenhum horário marcado.';

  return {
    telegram: `📅 <b>Agenda de amanhã</b> · ${formatarData(dataISO)}\n\n${linhasTg}`,
    assunto: `📅 Agenda de amanhã — ${formatarData(dataISO)} (${agendamentos.length})`,
    html: moldura('📅 Agenda de amanhã', TEMA.destaque,
      `<p style="color:${TEMA.apagado};margin:0 0 16px;">${formatarData(dataISO)}</p>
       <ul style="padding-left:20px;line-height:1.8;margin:0;">${itens}</ul>`),
  };
}
