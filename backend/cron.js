// ── Rotina diária (Cron Trigger do Cloudflare, 08:00 BRT) ──
//
// Substitui o node-cron, que exigia um processo Node vivo 24h.
//
// As filas de WhatsApp NÃO são materializadas aqui: o gerenciador as
// calcula na hora, em /api/gerenciador/filas. Fila gravada envelhece —
// o cliente cancela às 22h e quem atende manda lembrete às 8h.
// O cron cuida do que precisa ser empurrado: o email da agenda.

import { db } from './lib/db.js';
import { enviarEmail, emailAgendaDoDia, TEMA } from './lib/email.js';
import { amanhaBrasilia } from './lib/dates.js';

export async function rodarCron(env) {
  const amanha = amanhaBrasilia();
  const sb = db(env);

  const { data: agendamentos, error } = await sb
    .from('agendamentos')
    .select('nome, telefone, servico, data, horario')
    .eq('data', amanha)
    .eq('status', 'agendado')
    .order('horario');

  if (error) {
    console.error('[cron] falha ao buscar a agenda de amanhã:', error.message);
    return;
  }

  const lista = (agendamentos ?? []).map(a => ({ ...a, horario: String(a.horario).slice(0, 5) }));

  const { data: sumidos } = await sb.rpc('clientes_sumidos', { p_dias: 30 });

  const msg = emailAgendaDoDia(amanha, lista);

  // Empurra quem atende para as filas, que é onde a ação acontece
  const rodape = `
    <p style="margin:24px 0 0;padding-top:16px;border-top:1px solid ${TEMA.borda};color:${TEMA.apagado};font-size:13px;">
      ${lista.length} lembrete(s) para enviar${(sumidos?.length ?? 0) > 0
        ? ` &nbsp;·&nbsp; ${sumidos.length} cliente(s) sem aparecer há mais de 30 dias` : ''}.<br>
      <a href="${env.SITE_URL ?? ''}/gerenciador" style="color:${TEMA.destaque};">Abrir o gerenciador</a>
    </p>`;

  await enviarEmail(env, {
    assunto: msg.assunto,
    html:    msg.html.replace('</div>', `${rodape}</div>`),
  });

  console.log(`[cron] agenda de ${amanha}: ${lista.length} agendamento(s), ${sumidos?.length ?? 0} sumido(s).`);
}
