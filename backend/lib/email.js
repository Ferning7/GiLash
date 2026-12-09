// ── Email para o barbeiro, via API HTTP da Brevo ──
//
// O nodemailer saiu junto com o Node: Worker não abre conexão SMTP.
// A Brevo entrega 300 emails/dia no plano gratuito, o que sobra para
// uma barbearia (um email por agendamento + um resumo diário).

import { formatarData, hhmm } from './dates.js';

const ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

/**
 * Dispara um email. Nunca lança: falha de email não pode derrubar um
 * agendamento que já foi gravado.
 */
export async function enviarEmail(env, { assunto, html }) {
  if (!env.BREVO_API_KEY || !env.BARBER_EMAIL) return false;

  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'api-key':      env.BREVO_API_KEY,
        'content-type': 'application/json',
        'accept':       'application/json',
      },
      body: JSON.stringify({
        sender:      { name: 'GiLash', email: env.BREVO_SENDER || env.BARBER_EMAIL },
        to:          [{ email: env.BARBER_EMAIL }],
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
// Mesma identidade visual dos emails antigos (fundo escuro, dourado).

const moldura = (titulo, cor, corpo) => `
  <div style="font-family:system-ui,sans-serif;background:#0d0d0d;color:#f5f0e8;padding:32px;max-width:480px;margin:0 auto;border-radius:12px;">
    <h2 style="color:${cor};margin:0 0 20px;">${titulo}</h2>
    ${corpo}
  </div>`;

const linha = (rotulo, valor) => `
  <tr>
    <td style="padding:8px 0;color:#888;font-size:13px;width:90px;">${rotulo}</td>
    <td style="padding:8px 0;color:#f5f0e8;font-size:14px;font-weight:600;">${escapar(valor)}</td>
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

export function emailNovoAgendamento(ag) {
  return {
    assunto: `✂️ Novo agendamento — ${ag.nome} | ${formatarData(ag.data)} às ${hhmm(ag.horario)}`,
    html: moldura('✂️ Novo Agendamento', '#c9a84c', tabela(ag)),
  };
}

export function emailCancelamento(ag, porQuem = 'cliente') {
  const quem = porQuem === 'barbeiro' ? 'por você' : 'pelo cliente';
  return {
    assunto: `❌ Agendamento cancelado ${quem} — ${ag.nome} | ${formatarData(ag.data)}`,
    html: moldura('❌ Agendamento Cancelado', '#e05555',
      `<p style="color:#888;margin:0 0 16px;">Cancelado ${quem}.</p>${tabela(ag)}`),
  };
}

export function emailAgendaDoDia(dataISO, agendamentos) {
  const itens = agendamentos.length
    ? agendamentos.map(a =>
        `<li style="margin-bottom:6px;">${hhmm(a.horario)} — <strong>${escapar(a.nome)}</strong> (${escapar(a.servico)})</li>`
      ).join('')
    : '<li style="color:#888;">Nenhum agendamento.</li>';

  return {
    assunto: `📅 Agenda de amanhã — ${formatarData(dataISO)} (${agendamentos.length})`,
    html: moldura('📅 Agenda de amanhã', '#c9a84c',
      `<p style="color:#888;margin:0 0 16px;">${formatarData(dataISO)}</p>
       <ul style="padding-left:20px;line-height:1.8;margin:0;">${itens}</ul>`),
  };
}
