import { Hono } from 'hono';
import { db } from '../lib/db.js';
import { exigeProfissional } from '../lib/auth.js';
import { responderErro } from '../lib/erros.js';
import { enviarEmail, emailCancelamento } from '../lib/email.js';
import { linkWhatsApp, textoLembrete, textoRetorno, textoCancelamento,
         textoDiaCancelado } from '../lib/whatsapp.js';
import { hojeBrasilia, amanhaBrasilia, somarDias } from '../lib/dates.js';

const app = new Hono();
app.use('*', exigeProfissional);

const DATA_ISO = /^\d{4}-\d{2}-\d{2}$/;

// Faixa, não só formato — ver comentário em routes/agendamentos.js
const HORA     = /^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$/;

const dataValida = (d) => DATA_ISO.test(d ?? '') && !Number.isNaN(Date.parse(`${d}T12:00:00Z`));

// ════════════════════════════════════════════════════════════
// VISÃO DA AGENDA
// ════════════════════════════════════════════════════════════

/** Monta o retrato de um dia: janela, slots, agendamentos e bloqueios. */
async function retratoDoDia(sb, data) {
  const [slots, ags, blqs] = await Promise.all([
    sb.rpc('slots_do_dia', { p_data: data, p_servico: null }),
    sb.from('agendamentos')
      .select('id, nome, telefone, servico, data, horario, duracao_min, status, observacao, origem, user_id, sinal_confirmado')
      .eq('data', data)
      .neq('status', 'cancelado')
      .order('horario'),
    sb.rpc('bloqueios_do_dia', { p_data: data }),
  ]);

  return {
    data,
    aberto: (slots.data ?? []).length > 0,
    slots:  (slots.data ?? []).map(s => ({
      hora: String(s.hora).slice(0, 5), livre: s.livre, motivo: s.motivo,
    })),
    agendamentos: (ags.data ?? []).map(a => ({ ...a, horario: String(a.horario).slice(0, 5) })),
    bloqueios: (blqs.data ?? []).map(b => ({
      ...b,
      hora_inicio: String(b.hora_inicio).slice(0, 5),
      hora_fim:    String(b.hora_fim).slice(0, 5),
    })),
  };
}

// ── GET /api/gerenciador/dia?data= ──
app.get('/dia', async (c) => {
  const data = c.req.query('data') || hojeBrasilia();
  if (!dataValida(data)) return c.json({ erro: 'Data inválida.' }, 400);

  const [dia, excecao] = await Promise.all([
    retratoDoDia(db(c.env), data),
    db(c.env).from('agenda_excecoes').select('*').eq('data', data).maybeSingle(),
  ]);

  return c.json({ ...dia, excecao: excecao.data ?? null });
});

// ── GET /api/gerenciador/semana?inicio= ──
app.get('/semana', async (c) => {
  const inicio = c.req.query('inicio') || hojeBrasilia();
  if (!dataValida(inicio)) return c.json({ erro: 'Data inválida.' }, 400);

  const sb   = db(c.env);
  const dias = Array.from({ length: 7 }, (_, i) => somarDias(inicio, i));

  // 7 dias em paralelo — o Worker permite até 50 subrequisições
  const retratos = await Promise.all(dias.map(d => retratoDoDia(sb, d)));

  return c.json({ inicio, dias: retratos });
});

// ════════════════════════════════════════════════════════════
// AGENDAMENTOS
// ════════════════════════════════════════════════════════════

// ── POST /api/gerenciador/agendamentos ── (encaixe manual)
app.post('/agendamentos', async (c) => {
  const { nome, telefone, servico, data, horario, observacao } = await c.req.json().catch(() => ({}));

  if (!nome?.trim())            return c.json({ erro: 'Informe o nome do cliente.' }, 400);
  if (!servico?.trim())         return c.json({ erro: 'Escolha um serviço.' }, 400);
  if (!dataValida(data))        return c.json({ erro: 'Data inválida.' }, 400);
  if (!HORA.test(horario ?? '')) return c.json({ erro: 'Horário inválido.' }, 400);

  // origem 'admin' libera antecedência, teto de dias e limite por conta —
  // mas continua barrado em dia fechado e horário ocupado.
  const { data: criado, error } = await db(c.env).rpc('criar_agendamento', {
    p_user_id:    null,
    p_nome:       nome.trim(),
    p_telefone:   (telefone ?? '').trim(),
    p_servico:    servico.trim(),
    p_data:       data,
    p_horario:    horario,
    p_origem:     'admin',
    p_observacao: observacao?.trim() || null,
  });

  if (error) return responderErro(c, error, 'criar o agendamento');

  return c.json({ agendamento: Array.isArray(criado) ? criado[0] : criado }, 201);
});

// ── PUT /api/gerenciador/agendamentos/:id ── (remarcar / editar)
app.put('/agendamentos/:id', async (c) => {
  const id = c.req.param('id');
  const { nome, telefone, servico, data, horario, observacao } = await c.req.json().catch(() => ({}));

  if (!dataValida(data))         return c.json({ erro: 'Data inválida.' }, 400);
  if (!HORA.test(horario ?? ''))  return c.json({ erro: 'Horário inválido.' }, 400);
  if (!servico?.trim())          return c.json({ erro: 'Escolha um serviço.' }, 400);

  const sb = db(c.env);

  // remarcar_agendamento revalida janela e sobreposição na mesma
  // transação — a edição por quem atende não escapa das regras.
  const { error } = await sb.rpc('remarcar_agendamento', {
    p_id: id, p_data: data, p_horario: horario, p_servico: servico.trim(),
  });

  if (error) return responderErro(c, error, 'remarcar o agendamento');

  // Campos livres não passam pela RPC porque não afetam disponibilidade
  const campos = {};
  if (nome !== undefined)       campos.nome = String(nome).trim();
  if (telefone !== undefined)   campos.telefone = String(telefone).trim();
  if (observacao !== undefined) campos.observacao = observacao?.trim() || null;

  if (Object.keys(campos).length) {
    const { error: e2 } = await sb.from('agendamentos').update(campos).eq('id', id);
    if (e2) return responderErro(c, e2, 'salvar os dados do agendamento');
  }

  return c.json({ mensagem: 'Agendamento atualizado.' });
});

// ── PUT /api/gerenciador/agendamentos/:id/status ──
// ── PUT /api/gerenciador/agendamentos/:id/sinal ──
// A Giovanna conferiu no WhatsApp a ficha e o comprovante do Pix.
// { confirmado: false } desfaz, se marcou por engano.
app.put('/agendamentos/:id/sinal', async (c) => {
  const id = c.req.param('id');
  const { confirmado } = await c.req.json().catch(() => ({}));
  if (typeof confirmado !== 'boolean') return c.json({ erro: 'Informe se o sinal foi recebido.' }, 400);

  const { data, error } = await db(c.env).from('agendamentos')
    .update({ sinal_confirmado: confirmado }).eq('id', id).select('id').maybeSingle();
  if (error) return responderErro(c, error, 'atualizar o sinal');
  if (!data)  return c.json({ erro: 'Agendamento não encontrado.' }, 404);

  return c.json({ mensagem: confirmado ? 'Horário confirmado.' : 'Voltou para aguardando sinal.' });
});

app.put('/agendamentos/:id/status', async (c) => {
  const id = c.req.param('id');
  const { status } = await c.req.json().catch(() => ({}));

  if (!['agendado', 'concluido', 'cancelado', 'falta'].includes(status)) {
    return c.json({ erro: 'Status inválido.' }, 400);
  }

  const sb = db(c.env);
  const { data: ag } = await sb.from('agendamentos')
    .select('id, nome, telefone, servico, data, horario, user_id, status')
    .eq('id', id).maybeSingle();

  if (!ag) return c.json({ erro: 'Agendamento não encontrado.' }, 404);

  // "falta" não é um status da tabela: é um cancelamento que também
  // incrementa o contador do cliente, para quem atende ter histórico.
  const novoStatus = status === 'falta' ? 'cancelado' : status;

  const { error } = await sb.from('agendamentos').update({ status: novoStatus }).eq('id', id);
  if (error) return responderErro(c, error, 'atualizar o agendamento');

  if (status === 'falta' && ag.user_id) {
    const { data: p } = await sb.from('profiles').select('faltas').eq('id', ag.user_id).maybeSingle();
    await sb.from('profiles').update({ faltas: (p?.faltas ?? 0) + 1 }).eq('id', ag.user_id);
  }

  if (novoStatus === 'cancelado' && ag.status !== 'cancelado') {
    c.executionCtx.waitUntil(enviarEmail(c.env, emailCancelamento(ag, 'profissional')));
  }

  // Link pronto para avisar o cliente pelo WhatsApp.
  //
  // Falta não entra: por baixo ela também é um cancelamento, mas o
  // texto pede desculpas por desmarcar — mandado para quem não
  // apareceu, diria exatamente o contrário do que aconteceu. Cobrar
  // quem faltou é decisão de quem atende, não mensagem automática.
  const avisavel = novoStatus === 'cancelado' && status !== 'falta';

  return c.json({
    mensagem: 'Agendamento atualizado.',
    whatsapp: avisavel ? linkWhatsApp(ag.telefone, textoCancelamento(ag)) : null,
  });
});

// ════════════════════════════════════════════════════════════
// HORÁRIO DO DIA — fechar, abrir, mudar
// ════════════════════════════════════════════════════════════

// ── GET /api/gerenciador/excecoes ──
app.get('/excecoes', async (c) => {
  const { data, error } = await db(c.env)
    .from('agenda_excecoes').select('*')
    .gte('data', hojeBrasilia())
    .order('data');

  if (error) return responderErro(c, error, 'carregar as exceções');
  return c.json({ excecoes: data ?? [] });
});

/**
 * Valida o corpo de uma alteração de dia e devolve `{ lista, ... }`
 * pronto, ou `{ erro, status }`. Usado pelo PUT e pela prévia de
 * conflitos — que precisam concordar sobre o que é um pedido válido,
 * senão a prévia diz "ninguém é afetado" para algo que nem grava.
 */
async function lerAlteracaoDeDia(c) {
  const corpo = await c.req.json().catch(() => ({}));
  const { datas, fechado = true, abre = null, fecha = null, motivo = null } = corpo;

  const lista = Array.isArray(datas) ? datas : [datas];
  if (!lista.length || !lista.every(dataValida)) {
    return { erro: 'Informe ao menos uma data válida.', status: 400 };
  }
  if (lista.length > 366) return { erro: 'Período longo demais.', status: 400 };

  if (!fechado && !abre && !fecha) {
    return { erro: 'Para abrir o dia, informe o horário de abertura e fechamento.', status: 400 };
  }
  if (!fechado && (!HORA.test(abre ?? '') || !HORA.test(fecha ?? ''))) {
    return { erro: 'Horário inválido.', status: 400 };
  }
  if (abre && fecha && abre >= fecha) {
    return { erro: 'O fechamento precisa ser depois da abertura.', status: 400 };
  }

  return { lista, fechado, abre, fecha, motivo, cancelar: corpo.cancelar === true };
}

/**
 * Quem perde o horário se essa alteração for aplicada.
 * Dia fechado derruba todo mundo; janela nova derruba só quem fica
 * de fora dela.
 */
async function conflitosDaAlteracao(sb, { lista, fechado, abre, fecha }) {
  const { data, error } = await sb.rpc('conflitos_das_datas', {
    p_datas: lista,
    p_abre:  fechado ? null : abre,
    p_fecha: fechado ? null : fecha,
  });
  if (error) throw error;
  return (data ?? []).map(a => ({ ...a, horario: String(a.horario).slice(0, 5) }));
}

// ── POST /api/gerenciador/excecoes/conflitos ──
// Prévia: "se eu fechar esse dia, quem eu quebro?". O gerenciador
// pergunta ANTES de gravar, porque fechar um dia sem olhar deixa o
// cliente com "confirmado" na tela e a Giovanna Lash de porta fechada.
app.post('/excecoes/conflitos', async (c) => {
  const pedido = await lerAlteracaoDeDia(c);
  if (pedido.erro) return c.json({ erro: pedido.erro }, pedido.status);

  try {
    return c.json({ conflitos: await conflitosDaAlteracao(db(c.env), pedido) });
  } catch (error) {
    return responderErro(c, error, 'verificar quem seria afetado');
  }
});

// ── PUT /api/gerenciador/excecoes ──
// Fecha um dia, ou muda a janela dele. Um dia por chamada; para um
// período, o gerenciador manda `datas: [...]`.
//
// Com `cancelar: true`, também desmarca quem ficou de fora e devolve
// os links de WhatsApp prontos — quem atende fecha o dia e avisa todo
// mundo sem sair da tela.
app.put('/excecoes', async (c) => {
  const pedido = await lerAlteracaoDeDia(c);
  if (pedido.erro) return c.json({ erro: pedido.erro }, pedido.status);

  const { lista, fechado, abre, fecha, motivo, cancelar } = pedido;
  const sb = db(c.env);

  // Levantados ANTES do upsert: depois de fechar o dia a janela mudou
  // e a mesma pergunta devolveria outra resposta.
  let afetados = [];
  if (cancelar) {
    try {
      afetados = await conflitosDaAlteracao(sb, pedido);
    } catch (error) {
      return responderErro(c, error, 'verificar quem seria afetado');
    }
  }

  const linhas = lista.map(data => ({ data, fechado, abre, fecha, motivo }));

  const { error } = await sb
    .from('agenda_excecoes')
    .upsert(linhas, { onConflict: 'data' });

  if (error) return responderErro(c, error, 'salvar a alteração do dia');

  const avisos = [];
  if (afetados.length) {
    const { error: errCancel } = await sb.from('agendamentos')
      .update({ status: 'cancelado' })
      .in('id', afetados.map(a => a.id));

    // O dia já foi alterado. Falhar aqui em silêncio seria o pior dos
    // mundos: agenda fechada e cliente achando que está marcado.
    if (errCancel) return responderErro(c, errCancel, 'cancelar os agendamentos do dia');

    for (const a of afetados) {
      avisos.push({
        id: a.id,
        nome: a.nome,
        data: a.data,
        horario: a.horario,
        servico: a.servico,
        whatsapp: linkWhatsApp(a.telefone, textoDiaCancelado(a, motivo)),
      });
    }
  }

  return c.json({
    mensagem: `${lista.length} dia(s) atualizado(s).`,
    cancelados: avisos.length,
    avisos,
  });
});

// ── GET /api/gerenciador/mes?ano=&mes= ──
// O mês inteiro numa chamada: como está cada dia, o que está fechado
// e onde o movimento se concentra.
app.get('/mes', async (c) => {
  const ano = Number(c.req.query('ano'));
  const mes = Number(c.req.query('mes'));

  if (!Number.isInteger(ano) || ano < 2020 || ano > 2100 ||
      !Number.isInteger(mes) || mes < 1 || mes > 12) {
    return c.json({ erro: 'Mês inválido.' }, 400);
  }

  const { data, error } = await db(c.env).rpc('mes_do_profissional', { p_ano: ano, p_mes: mes });
  if (error) return responderErro(c, error, 'carregar o mês');

  return c.json({ dias: data ?? [] });
});

// ── DELETE /api/gerenciador/excecoes/:data ── (volta ao horário padrão)
app.delete('/excecoes/:data', async (c) => {
  const data = c.req.param('data');
  if (!dataValida(data)) return c.json({ erro: 'Data inválida.' }, 400);

  const { error } = await db(c.env).from('agenda_excecoes').delete().eq('data', data);
  if (error) return responderErro(c, error, 'remover a exceção');

  return c.json({ mensagem: 'Dia voltou ao horário padrão.' });
});

// ── DELETE /api/gerenciador/excecoes ── (limpa todas as futuras)
app.delete('/excecoes', async (c) => {
  const { error } = await db(c.env)
    .from('agenda_excecoes').delete().gte('data', hojeBrasilia());

  if (error) return responderErro(c, error, 'remover as exceções');
  return c.json({ mensagem: 'Todas as alterações futuras foram removidas.' });
});

// ════════════════════════════════════════════════════════════
// BLOQUEIOS — avulsos e mensalistas
// ════════════════════════════════════════════════════════════

// ── GET /api/gerenciador/bloqueios ──
app.get('/bloqueios', async (c) => {
  const sb = db(c.env);
  const [blq, exc] = await Promise.all([
    sb.from('bloqueios').select('*').order('dow', { nullsFirst: false }).order('hora_inicio'),
    sb.from('bloqueios_excecoes').select('*').gte('data', hojeBrasilia()),
  ]);

  if (blq.error) return responderErro(c, blq.error, 'carregar os bloqueios');

  return c.json({
    bloqueios: blq.data ?? [],
    pulos:     exc.data ?? [],
  });
});

// ── POST /api/gerenciador/bloqueios/conflitos ──
// Consulta prévia: o que essa reserva atropelaria se fosse criada?
app.post('/bloqueios/conflitos', async (c) => {
  const b = await c.req.json().catch(() => ({}));

  const { data, error } = await db(c.env).rpc('conflitos_do_bloqueio', {
    p_hora_inicio:     b.hora_inicio,
    p_hora_fim:        b.hora_fim,
    p_data:            b.data ?? null,
    p_dow:             b.dow ?? null,
    p_vigencia_inicio: b.vigencia_inicio ?? null,
    p_vigencia_fim:    b.vigencia_fim ?? null,
  });

  if (error) return responderErro(c, error, 'verificar conflitos');
  return c.json({ conflitos: data ?? [] });
});

// ── POST /api/gerenciador/bloqueios ──
app.post('/bloqueios', async (c) => {
  const b = await c.req.json().catch(() => ({}));

  if (!b.titulo?.trim())            return c.json({ erro: 'Dê um nome ao bloqueio.' }, 400);
  if (!HORA.test(b.hora_inicio ?? '')) return c.json({ erro: 'Horário de início inválido.' }, 400);
  if (!HORA.test(b.hora_fim ?? ''))    return c.json({ erro: 'Horário de fim inválido.' }, 400);
  if (b.hora_fim <= b.hora_inicio)  return c.json({ erro: 'O fim precisa ser depois do início.' }, 400);

  const recorrente = b.dow !== undefined && b.dow !== null && b.dow !== '';
  if (recorrente === !!b.data) {
    return c.json({ erro: 'Escolha um dia da semana (recorrente) ou uma data (avulso).' }, 400);
  }

  const linha = {
    titulo:      b.titulo.trim(),
    hora_inicio: b.hora_inicio,
    hora_fim:    b.hora_fim,
    telefone:    b.telefone?.trim() || null,
    observacao:  b.observacao?.trim() || null,
    data:        recorrente ? null : b.data,
    dow:         recorrente ? Number(b.dow) : null,
    vigencia_inicio: recorrente ? (b.vigencia_inicio || hojeBrasilia()) : null,
    vigencia_fim:    recorrente ? (b.vigencia_fim || null) : null,
  };

  if (!recorrente && !dataValida(linha.data)) return c.json({ erro: 'Data inválida.' }, 400);

  const { data, error } = await db(c.env).from('bloqueios').insert(linha).select().single();
  if (error) return responderErro(c, error, 'criar o bloqueio');

  return c.json({ bloqueio: data }, 201);
});

// ── DELETE /api/gerenciador/bloqueios/:id ──
app.delete('/bloqueios/:id', async (c) => {
  const { error } = await db(c.env).from('bloqueios').delete().eq('id', c.req.param('id'));
  if (error) return responderErro(c, error, 'remover o bloqueio');
  return c.json({ mensagem: 'Bloqueio removido.' });
});

// ── POST /api/gerenciador/bloqueios/:id/pular ──
// "O João não vem essa semana" — sem apagar a recorrência.
app.post('/bloqueios/:id/pular', async (c) => {
  const { data } = await c.req.json().catch(() => ({}));
  if (!dataValida(data)) return c.json({ erro: 'Data inválida.' }, 400);

  const { error } = await db(c.env)
    .from('bloqueios_excecoes')
    .upsert({ bloqueio_id: c.req.param('id'), data }, { onConflict: 'bloqueio_id,data' });

  if (error) return responderErro(c, error, 'liberar essa data');
  return c.json({ mensagem: 'Horário liberado nessa data.' });
});

// ── DELETE /api/gerenciador/bloqueios/:id/pular/:data ── (desfaz o pulo)
app.delete('/bloqueios/:id/pular/:data', async (c) => {
  const { error } = await db(c.env)
    .from('bloqueios_excecoes').delete()
    .eq('bloqueio_id', c.req.param('id'))
    .eq('data', c.req.param('data'));

  if (error) return responderErro(c, error, 'restaurar a reserva');
  return c.json({ mensagem: 'Reserva restaurada nessa data.' });
});

// ════════════════════════════════════════════════════════════
// CLIENTES
// ════════════════════════════════════════════════════════════

// ── GET /api/gerenciador/clientes ──
app.get('/clientes', async (c) => {
  // A busca entra num filtro .or() do PostgREST, que é texto: vírgula,
  // parêntese, ponto e asterisco mudariam o filtro (dava para emendar
  // "x,papel.eq.profissional"). Só letras, números, espaço e hífen.
  const busca = (c.req.query('busca') ?? '')
    .normalize('NFC')
    .replace(/[^\p{L}\p{N} \-]/gu, '')
    .trim()
    .slice(0, 60);
  const sb = db(c.env);

  let query = sb.from('profiles')
    .select('id, nome, telefone, papel, bloqueado, faltas, created_at')
    .eq('papel', 'cliente')
    .order('nome')
    .limit(200);

  if (busca) query = query.or(`nome.ilike.%${busca}%,telefone.ilike.%${busca}%`);

  const { data, error } = await query;
  if (error) return responderErro(c, error, 'carregar os clientes');

  return c.json({ clientes: data ?? [] });
});

// ── GET /api/gerenciador/clientes/:id ── (ficha + histórico)
app.get('/clientes/:id', async (c) => {
  const id = c.req.param('id');
  const sb = db(c.env);

  const [perfil, hist] = await Promise.all([
    sb.from('profiles').select('id, nome, telefone, bloqueado, faltas, created_at')
      .eq('id', id).maybeSingle(),
    sb.from('agendamentos')
      .select('id, servico, data, horario, status')
      .eq('user_id', id).order('data', { ascending: false }).limit(50),
  ]);

  if (!perfil.data) return c.json({ erro: 'Cliente não encontrado.' }, 404);

  return c.json({ cliente: perfil.data, historico: hist.data ?? [] });
});

// ── PUT /api/gerenciador/clientes/:id ── (bloquear / zerar faltas)
app.put('/clientes/:id', async (c) => {
  const { bloqueado, faltas } = await c.req.json().catch(() => ({}));

  const campos = {};
  if (typeof bloqueado === 'boolean') campos.bloqueado = bloqueado;
  if (Number.isInteger(faltas) && faltas >= 0) campos.faltas = faltas;

  if (!Object.keys(campos).length) return c.json({ erro: 'Nada para atualizar.' }, 400);

  const { error } = await db(c.env).from('profiles')
    .update(campos).eq('id', c.req.param('id')).eq('papel', 'cliente');

  if (error) return responderErro(c, error, 'atualizar o cliente');
  return c.json({ mensagem: 'Cliente atualizado.' });
});

// ════════════════════════════════════════════════════════════
// FILAS DE WHATSAPP
// ════════════════════════════════════════════════════════════

// ── GET /api/gerenciador/filas ──
// Duas listas com o link já montado: quem atende toca e envia.
app.get('/filas', async (c) => {
  const sb = db(c.env);
  const amanha = amanhaBrasilia();
  const diasSumido = Number(c.req.query('dias') ?? 30);

  const [lembretes, sumidos] = await Promise.all([
    sb.from('agendamentos')
      .select('id, nome, telefone, servico, data, horario, user_id')
      .eq('data', amanha).eq('status', 'agendado').order('horario'),
    sb.rpc('clientes_sumidos', { p_dias: Number.isInteger(diasSumido) ? diasSumido : 30 }),
  ]);

  return c.json({
    lembretes: (lembretes.data ?? []).map(a => ({
      ...a,
      horario:  String(a.horario).slice(0, 5),
      whatsapp: linkWhatsApp(a.telefone, textoLembrete(a)),
    })),
    sumidos: (sumidos.data ?? []).map(s => ({
      ...s,
      whatsapp: linkWhatsApp(s.telefone, textoRetorno({ nome: s.nome, diasSemVir: s.dias_sem_vir })),
    })),
  });
});

// ════════════════════════════════════════════════════════════
// RESUMO DO MÊS
// ════════════════════════════════════════════════════════════

// ── GET /api/gerenciador/resumo?ano=&mes= ──
// Traz o mês pedido e o anterior, para a tela poder mostrar a variação
// — número solto não diz se o movimento subiu ou caiu.
app.get('/resumo', async (c) => {
  const hoje = hojeBrasilia();
  const ano = Number(c.req.query('ano') ?? hoje.slice(0, 4));
  const mes = Number(c.req.query('mes') ?? hoje.slice(5, 7));

  if (!Number.isInteger(ano) || ano < 2020 || ano > 2100 ||
      !Number.isInteger(mes) || mes < 1 || mes > 12) {
    return c.json({ erro: 'Mês inválido.' }, 400);
  }

  const anterior = mes === 1 ? { ano: ano - 1, mes: 12 } : { ano, mes: mes - 1 };
  const sb = db(c.env);

  const [atual, passado] = await Promise.all([
    sb.rpc('resumo_mensal', { p_ano: ano, p_mes: mes }),
    sb.rpc('resumo_mensal', { p_ano: anterior.ano, p_mes: anterior.mes }),
  ]);

  if (atual.error) return responderErro(c, atual.error, 'carregar o resumo do mês');

  const primeiro = (r) => (Array.isArray(r.data) ? r.data[0] : r.data) ?? null;

  return c.json({
    ano, mes,
    resumo: primeiro(atual),
    anterior: passado.error ? null : primeiro(passado),
  });
});

// ════════════════════════════════════════════════════════════
// CONFIGURAÇÕES
// ════════════════════════════════════════════════════════════

// ── GET /api/gerenciador/configuracoes ──
app.get('/configuracoes', async (c) => {
  const sb = db(c.env);
  const [servicos, semana, config] = await Promise.all([
    sb.from('servicos').select('*').order('ordem'),
    sb.from('horario_semana').select('*').order('dow'),
    sb.from('agenda_config').select('*').eq('id', 1).maybeSingle(),
  ]);

  return c.json({
    servicos: servicos.data ?? [],
    semana:   semana.data ?? [],
    config:   config.data ?? null,
  });
});

// ── PUT /api/gerenciador/horario-semana ──
app.put('/horario-semana', async (c) => {
  const { semana } = await c.req.json().catch(() => ({}));
  if (!Array.isArray(semana) || semana.length !== 7) {
    return c.json({ erro: 'Informe os sete dias da semana.' }, 400);
  }

  for (const d of semana) {
    if (d.aberto && (!HORA.test(d.abre ?? '') || !HORA.test(d.fecha ?? '') || d.abre >= d.fecha)) {
      return c.json({ erro: 'Horário inválido em um dos dias.' }, 400);
    }
  }

  const linhas = semana.map(d => ({
    dow:    Number(d.dow),
    aberto: !!d.aberto,
    abre:   d.aberto ? d.abre  : null,
    fecha:  d.aberto ? d.fecha : null,
  }));

  const { error } = await db(c.env).from('horario_semana').upsert(linhas, { onConflict: 'dow' });
  if (error) return responderErro(c, error, 'salvar o horário da semana');

  return c.json({ mensagem: 'Horário padrão atualizado.' });
});

// ── PUT /api/gerenciador/servicos ──
app.put('/servicos', async (c) => {
  const { servicos } = await c.req.json().catch(() => ({}));
  if (!Array.isArray(servicos) || !servicos.length) {
    return c.json({ erro: 'Informe ao menos um serviço.' }, 400);
  }

  for (const s of servicos) {
    if (!s.nome?.trim())      return c.json({ erro: 'Todo serviço precisa de nome.' }, 400);
    if (!s.preco_str?.trim()) return c.json({ erro: `Informe o preço de ${s.nome}.` }, 400);
    if (!Number.isInteger(s.duracao_min) || s.duracao_min < 5 || s.duracao_min > 480) {
      return c.json({ erro: `Duração inválida em ${s.nome}.` }, 400);
    }
    if (s.inicio_ate != null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.inicio_ate)) {
      return c.json({ erro: `Horário "começar até" inválido em ${s.nome}.` }, 400);
    }
  }

  const sb = db(c.env);
  const linhas = servicos.map((s, i) => ({
    ...(s.id ? { id: s.id } : {}),
    nome:        s.nome.trim(),
    preco_str:   s.preco_str.trim(),
    duracao_min: s.duracao_min,
    categoria:   s.categoria === 'complementar' ? 'complementar' : 'principal',
    ativo:       s.ativo !== false,
    ordem:       i + 1,
    // Ausente = não mexe (tela antiga); null = sem limite
    ...(s.inicio_ate !== undefined ? { inicio_ate: s.inicio_ate } : {}),
  }));

  const { error } = await sb.from('servicos').upsert(linhas, { onConflict: 'nome' });
  if (error) return responderErro(c, error, 'salvar os serviços');

  return c.json({ mensagem: 'Serviços atualizados.' });
});

// ── PUT /api/gerenciador/config ──
app.put('/config', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const campos = {};

  const inteiro = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

  if (b.slot_min !== undefined) {
    if (!inteiro(b.slot_min, 5, 120)) return c.json({ erro: 'Intervalo entre horários inválido.' }, 400);
    campos.slot_min = b.slot_min;
  }
  if (b.antecedencia_min !== undefined) {
    if (!inteiro(b.antecedencia_min, 0, 43200)) return c.json({ erro: 'Antecedência inválida.' }, 400);
    campos.antecedencia_min = b.antecedencia_min;
  }
  if (b.dias_futuros_max !== undefined) {
    if (!inteiro(b.dias_futuros_max, 1, 365)) return c.json({ erro: 'Limite de dias inválido.' }, 400);
    campos.dias_futuros_max = b.dias_futuros_max;
  }
  if (b.intervalo_min !== undefined) {
    if (!inteiro(b.intervalo_min, 0, 120)) return c.json({ erro: 'Intervalo entre clientes inválido.' }, 400);
    campos.intervalo_min = b.intervalo_min;
  }
  if (b.max_ativos !== undefined) {
    if (!inteiro(b.max_ativos, 1, 20)) return c.json({ erro: 'Limite de agendamentos inválido.' }, 400);
    campos.max_ativos = b.max_ativos;
  }
  if (b.whatsapp_profissional !== undefined) {
    campos.whatsapp_profissional = String(b.whatsapp_profissional).replace(/\D/g, '') || null;
  }
  if (b.endereco !== undefined) {
    campos.endereco = String(b.endereco).trim().slice(0, 200) || null;
  }
  if (b.pix_chave !== undefined) {
    campos.pix_chave = String(b.pix_chave).trim().slice(0, 140) || null;
  }
  if (b.sinal_valor !== undefined) {
    const v = b.sinal_valor === '' || b.sinal_valor === null ? null : Number(b.sinal_valor);
    if (v !== null && !(Number.isFinite(v) && v >= 0 && v <= 10000)) {
      return c.json({ erro: 'Valor do sinal inválido.' }, 400);
    }
    campos.sinal_valor = v === null ? null : Math.round(v * 100) / 100;
  }
  if (b.regiao !== undefined) {
    campos.regiao = String(b.regiao).trim().slice(0, 80) || null;
  }
  if (b.instagram !== undefined) {
    // Aceita "@perfil", "instagram.com/perfil" ou só "perfil" — guarda limpo
    campos.instagram = String(b.instagram).trim()
      .replace(/^https?:\/\/(www\.)?instagram\.com\//i, '')
      .replace(/^@/, '').replace(/\/.*$/, '').slice(0, 60) || null;
  }
  if (b.maps_url !== undefined) {
    const url = String(b.maps_url).trim();
    if (url && !/^https:\/\//i.test(url)) {
      return c.json({ erro: 'O link do mapa precisa começar com https://' }, 400);
    }
    campos.maps_url = url.slice(0, 500) || null;
  }

  if (!Object.keys(campos).length) return c.json({ erro: 'Nada para atualizar.' }, 400);

  const { error } = await db(c.env).from('agenda_config').update(campos).eq('id', 1);
  if (error) return responderErro(c, error, 'salvar as configurações');

  return c.json({ mensagem: 'Configurações salvas.' });
});

export default app;
