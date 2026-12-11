// ── WhatsApp ──
//
// Hoje o envio é "assistido": o sistema monta o link wa.me com a
// mensagem pronta e alguém toca para enviar. Custo zero, sem
// verificação na Meta, funciona desde o primeiro dia.
//
// Automatizar o envio exige a Cloud API oficial, que cobra por
// mensagem entregue e pede um número dedicado. Para trocar depois,
// basta implementar enviar() aqui — nada fora deste arquivo sabe
// como a mensagem chega ao destino.

import { formatarData, formatarDataLonga, hhmm } from './dates.js';

/**
 * Normaliza telefone brasileiro e devolve o link wa.me.
 * Aceita '(31) 99999-9999', '31999999999' ou '5531999999999'.
 */
export function linkWhatsApp(telefone, mensagem) {
  const digitos = String(telefone ?? '').replace(/\D/g, '');
  if (digitos.length < 10) return null;

  // 10 ou 11 dígitos = número nacional, falta o DDI 55
  const completo = digitos.length <= 11 ? `55${digitos}` : digitos;
  return `https://wa.me/${completo}?text=${encodeURIComponent(mensagem)}`;
}

// ── Textos ──
// Ficam juntos de propósito: quando o tom precisar mudar, muda aqui.

/** Cliente → Giovanna Lash, logo após confirmar. Deixa registro na conversa. */
export function textoConfirmacao({ nome, servico, data, horario }) {
  return `Olá! Acabei de agendar pelo site ✨\n\n`
       + `*${servico}*\n`
       + `${formatarDataLonga(data)} às ${hhmm(horario)}\n`
       + `Em nome de ${nome}\n\n`
       + `Até lá!`;
}

/** Giovanna Lash → cliente, na véspera. */
export function textoLembrete({ nome, servico, data, horario }) {
  const primeiro = String(nome ?? '').trim().split(/\s+/)[0] || 'tudo bem';
  return `Oi, ${primeiro}! Passando pra lembrar do seu horário amanhã ✨\n\n`
       + `*${servico}*\n`
       + `${formatarDataLonga(data)} às ${hhmm(horario)}\n\n`
       + `Se precisar remarcar, é só me avisar.`;
}

/** Giovanna Lash → cliente sumido. Tom de convite, não de cobrança. */
export function textoRetorno({ nome, diasSemVir }) {
  const primeiro = String(nome ?? '').trim().split(/\s+/)[0] || 'tudo bem';
  return `Oi, ${primeiro}! Faz um tempo que você não aparece por aqui ✨\n\n`
       + `Bora marcar um horário? É só responder ou agendar pelo site.`;
}

/** Cliente → Giovanna Lash, quando o cliente desmarca. */
export function textoClienteCancelou({ nome, servico, data, horario }) {
  return `Olá! Preciso cancelar meu horário 🙏\n\n`
       + `*${servico}*\n`
       + `${formatarDataLonga(data)} às ${hhmm(horario)}\n`
       + `Em nome de ${nome}\n\n`
       + `Desculpe o transtorno!`;
}

/** Cliente → Giovanna Lash, quando desmarca já sabendo que vai remarcar. */
export function textoClienteVaiRemarcar({ nome, servico, data, horario }) {
  return `Olá! Preciso remarcar meu horário 🙏\n\n`
       + `Cancelei este:\n`
       + `*${servico}* — ${formatarDataLonga(data)} às ${hhmm(horario)}\n`
       + `Em nome de ${nome}\n\n`
       + `Já vou escolher outro horário pelo site.`;
}

/**
 * Giovanna Lash → cliente, quando o dia inteiro cai (ou encolhe) e leva o
 * horário junto. Diferente do cancelamento avulso: aqui a pessoa não
 * fez nada de errado e o motivo é de quem atende, então ele aparece.
 */
export function textoDiaCancelado({ nome, servico, data, horario }, motivo) {
  const primeiro = String(nome ?? '').trim().split(/\s+/)[0] || 'tudo bem';
  const porque = motivo ? ` (${motivo})` : '';
  return `Oi, ${primeiro}. Não vou poder atender em ${formatarData(data)}${porque}, `
       + `então seu horário de *${servico}* às ${hhmm(horario)} foi cancelado.\n\n`
       + `Desculpa o transtorno! Me diz qual outro dia funciona que eu já encaixo, `
       + `ou escolha um novo horário pelo site.`;
}

/** Giovanna Lash → cliente, quando precisa cancelar. */
export function textoCancelamento({ nome, servico, data, horario }) {
  const primeiro = String(nome ?? '').trim().split(/\s+/)[0] || 'tudo bem';
  return `Oi, ${primeiro}. Infelizmente preciso cancelar seu horário de `
       + `*${servico}* em ${formatarData(data)} às ${hhmm(horario)}.\n\n`
       + `Me avisa qual outro dia funciona pra você que eu já encaixo.`;
}
