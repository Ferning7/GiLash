// ════════════════════════════════════════════════════════════════════
// Testa a migration 012 — correções da revisão de outubro/2026.
//
//   node backend/tests/correcoes.test.mjs
//
// Cada seção leva o código do achado da revisão (F07, F08…) e
// reproduz o cenário que ele descrevia — o teste só passa se aquele
// cenário deixou de acontecer.
// ════════════════════════════════════════════════════════════════════

import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'fs';

const sql = (arq) => readFileSync(new URL(`../migrations/${arq}`, import.meta.url), 'utf8');

let pass = 0, fail = 0;
const ok = (c, l, e = '') => { c ? (pass++, console.log(`  ✓ ${l}`)) : (fail++, console.log(`  ✗ ${l}${e ? '  → ' + e : ''}`)); };

const db = await PGlite.create();
await db.exec("SET TIME ZONE 'UTC';");
await db.exec(readFileSync(new URL('baseline.sql', import.meta.url), 'utf8'));
for (const m of ['000_instalacao.sql', '003_agenda_v2.sql', '004_limpeza_e_rls.sql',
                 '005_policies.sql', '006_calendario_e_limite.sql', '007_corrige_policy_perfil.sql',
                 '008_contato.sql', '009_resumo_mensal.sql', '010_conflitos_e_mes.sql',
                 '011_fecha_funcoes.sql', '012_correcoes_revisao.sql']) {
  await db.exec(sql(m));
}

const q = async (s, p) => (await db.query(s, p)).rows;
const erro = async (s, p) => { try { await db.query(s, p); return null; } catch (e) { return e.message; } };

/** Próxima data (a partir de hoje+3) com esse dia da semana. 0=dom … 6=sáb. */
async function proxima(dow, depoisDe = 3) {
  const [{ d }] = await q(`
    SELECT gs::date::text d FROM generate_series(
      (now() AT TIME ZONE 'America/Sao_Paulo')::date + $2::int,
      (now() AT TIME ZONE 'America/Sao_Paulo')::date + $2::int + 6, interval '1 day') gs
     WHERE EXTRACT(DOW FROM gs) = $1 LIMIT 1`, [dow, depoisDe]);
  return d;
}

const CRIAR = `SELECT id FROM public.criar_agendamento($1, $2, $3, $4, $5::date, $6::time, $7)`;
const encaixe = async (nome, servico, data, hora) =>
  (await q(CRIAR, [null, nome, '31900000000', servico, data, hora, 'admin']))[0].id;

const statusDe = async (id) => (await q(`SELECT status FROM public.agendamentos WHERE id = $1`, [id]))[0]?.status;

const mudar = (acao, dados, aplicar = false, cancelar = false) =>
  q(`SELECT * FROM public.mudar_agenda($1, $2::jsonb, $3, $4)`,  // audit:ignore — função que retorna TABLE
    [acao, JSON.stringify(dados), aplicar, cancelar]);

const DOM = await proxima(0), TER = await proxima(2), QUA = await proxima(3), SAB = await proxima(6);

// ════════════════════════════════════════════════════════════
console.log('▶ F08 — "Voltar ao padrão" num domingo aberto por exceção');
{
  await mudar('excecoes', { datas: [DOM], fechado: false, abre: '09:00', fecha: '12:00' }, true);
  const id = await encaixe('Domingueiro', 'Corte Masculino', DOM, '10:00');

  const prev = await mudar('remover', { datas: [DOM] });
  ok(prev.length === 1 && prev[0].nome === 'Domingueiro', 'a prévia mostra quem perde o horário',
     JSON.stringify(prev.map(p => p.nome)));
  ok(prev[0]?.janela_abre === null, 'e diz que o dia fica fechado');

  const [{ n }] = await q(`SELECT count(*)::int n FROM public.agenda_excecoes WHERE data = $1`, [DOM]);
  ok(n === 1, 'a prévia não muda nada');

  const semConfirmar = await erro(`SELECT * FROM public.mudar_agenda('remover', $1::jsonb, true, false)`,  // audit:ignore
                                  [JSON.stringify({ datas: [DOM] })]);
  ok(/CONFLITOS/.test(semConfirmar ?? ''), 'aplicar sem confirmar o cancelamento é recusado', semConfirmar ?? 'PASSOU');
  const [{ n: n2 }] = await q(`SELECT count(*)::int n FROM public.agenda_excecoes WHERE data = $1`, [DOM]);
  ok(n2 === 1 && await statusDe(id) === 'agendado', 'e a recusa não deixa nada pela metade');

  const aplicado = await mudar('remover', { datas: [DOM] }, true, true);
  ok(aplicado.length === 1, 'confirmado, devolve quem avisar');
  ok(await statusDe(id) === 'cancelado', 'o agendamento é cancelado junto, na mesma transação');
}

console.log('\n▶ F08 — encurtar o sábado no horário da semana');
{
  const id = await encaixe('Sabadeiro', 'Corte Masculino', SAB, '14:00');
  const cedo = await encaixe('Madrugador', 'Corte Masculino', SAB, '09:00');
  const semana = (await q(`SELECT dow, aberto, abre::text, fecha::text FROM public.horario_semana ORDER BY dow`));
  const nova = semana.map(d => d.dow === 6 ? { ...d, abre: '09:00', fecha: '12:00' } : d);

  const prev = await mudar('semana', { semana: nova });
  ok(prev.length === 1 && prev[0].nome === 'Sabadeiro', 'só quem fica fora da janela nova', prev.map(p => p.nome).join(','));
  ok(String(prev[0]?.janela_fecha).startsWith('12:00'), 'e a prévia diz até que horas o dia vai', String(prev[0]?.janela_fecha));

  await mudar('semana', { semana: nova }, true, true);
  ok(await statusDe(id) === 'cancelado' && await statusDe(cedo) === 'agendado', 'cancela só quem não cabe');

  await mudar('semana', { semana }, true, true);   // volta ao original
  await q(`DELETE FROM public.agendamentos WHERE id = ANY($1)`, [[id, cedo]]);
}

console.log('\n▶ F02/F09 — "abro mais tarde" sem trocar o fechamento do dia');
{
  // fecha nulo herda o fechamento da semana: num sábado (09–16) vira
  // 11–16, e não 11–20 como a terça.
  await mudar('excecoes', { datas: [SAB], fechado: false, abre: '11:00', fecha: null }, true);
  const [j] = await q(`SELECT abre::text, fecha::text FROM public.janela_do_dia($1)`, [SAB]);
  ok(j?.abre === '11:00:00' && j?.fecha === '16:00:00', 'sábado fica 11:00–16:00', JSON.stringify(j));
  await mudar('remover', { datas: [SAB] }, true, true);
}

console.log('\n▶ "Voltar todos ao padrão"');
{
  await mudar('excecoes', { datas: [TER, QUA], fechado: true }, true);
  await mudar('limpar', {}, true, true);
  const [{ n }] = await q(`SELECT count(*)::int n FROM public.agenda_excecoes WHERE data >= $1`, [TER]);
  ok(n === 0, 'remove as exceções futuras');
}

console.log('\n▶ Fechar o dia pela mesma porta');
{
  const id = await encaixe('Terçado', 'Corte Masculino', TER, '15:00');
  const prev = await mudar('excecoes', { datas: [TER], fechado: true, motivo: 'Médico' });
  ok(prev.length === 1 && prev[0].janela_abre === null, 'fechar mostra o afetado com o dia fechado');
  await mudar('excecoes', { datas: [TER], fechado: true, motivo: 'Médico' }, true, true);
  ok(await statusDe(id) === 'cancelado', 'e cancela ao confirmar');
  await mudar('remover', { datas: [TER] }, true, true);
}

console.log('\n▶ F07 — remarcar por cima de reserva fixa');
{
  await q(`INSERT INTO public.bloqueios (titulo, hora_inicio, hora_fim, dow, vigencia_inicio)
           VALUES ('João — mensalista', '15:00', '16:00', 3, now()::date)`);
  const id = await encaixe('Pedro', 'Corte Masculino', QUA, '10:00');
  const e = await erro(`SELECT public.remarcar_agendamento($1, $2::date, '15:00', 'Corte Masculino')`, [id, QUA]);
  ok(/HORARIO_BLOQUEADO/.test(e ?? ''), 'recusa mover para o horário do mensalista', e ?? 'PASSOU');
  const e2 = await erro(`SELECT public.remarcar_agendamento($1, $2::date, '11:00', 'Corte Masculino')`, [id, QUA]);
  ok(e2 === null, 'mas move para horário livre normalmente', e2 ?? '');
  await q(`DELETE FROM public.agendamentos WHERE id = $1`, [id]);
}

console.log('\n▶ F27 — corrigir dados de quem tem serviço desativado');
{
  const id = await encaixe('Cliente da Escova', 'Escova', TER, '10:00');
  await q(`UPDATE public.servicos SET ativo = false WHERE nome = 'Escova'`);
  const e = await erro(`SELECT public.remarcar_agendamento($1, $2::date, '10:00', 'Escova')`, [id, TER]);
  ok(e === null, 'editar sem mudar data, hora ou serviço não revalida nada', e ?? '');
  const e2 = await erro(`SELECT public.remarcar_agendamento($1, $2::date, '11:00', 'Escova')`, [id, TER]);
  ok(e2 === null, 'mudar só a hora mantém o serviço com a duração original', e2 ?? '');
  const e3 = await erro(`SELECT public.remarcar_agendamento($1, $2::date, '12:00', 'Tintura')`, [id, TER]);
  ok(e3 === null, 'e trocar para um serviço ativo continua valendo', e3 ?? '');
  await q(`UPDATE public.servicos SET ativo = true WHERE nome = 'Escova'`);

  await q(`UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1`, [id]);
  const e4 = await erro(`SELECT public.remarcar_agendamento($1, $2::date, '13:00', 'Tintura')`, [id, TER]);
  ok(/AGENDAMENTO_CANCELADO/.test(e4 ?? ''), 'agendamento cancelado não é remarcado', e4 ?? 'PASSOU');
}

console.log('\n▶ F15 — registrar falta');
{
  const U = 'cccccccc-0000-4000-8000-000000000001';
  await q(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, 'faltoso@t.com', '{"nome":"Faltoso"}')`, [U]);
  await q(`UPDATE public.profiles SET faltas = 4 WHERE id = $1`, [U]);
  const [{ id }] = await q(`
    INSERT INTO public.agendamentos (user_id, nome, telefone, servico, data, horario, duracao_min, status, origem)
    VALUES ($1, 'Faltoso', '31900000001', 'Corte Masculino', '2020-05-05', '10:00', 30, 'agendado', 'site')
    RETURNING id`, [U]);
  const faltas = async () => (await q(`SELECT faltas FROM public.profiles WHERE id = $1`, [U]))[0].faltas;

  ok(await erro(`SELECT public.registrar_falta($1)`, [id]) === null, 'marca a falta');
  ok(await faltas() === 5, 'o contador sobe de 4 para 5, dentro do banco');
  const e = await erro(`SELECT public.registrar_falta($1)`, [id]);
  ok(/STATUS_MUDOU/.test(e ?? ''), 'segundo toque é recusado', e ?? 'PASSOU');
  ok(await faltas() === 5, 'e não soma de novo');

  const futuro = await encaixe('Ainda Vem', 'Corte Masculino', QUA, '17:00');
  const e2 = await erro(`SELECT public.registrar_falta($1)`, [futuro]);
  ok(/FALTA_ANTES_DA_HORA/.test(e2 ?? ''), 'não dá falta antes da hora', e2 ?? 'PASSOU');

  const e3 = await erro(`SELECT public.registrar_falta('00000000-0000-4000-8000-000000000000')`);
  ok(/NAO_ENCONTRADO/.test(e3 ?? ''), 'id inexistente', e3 ?? 'PASSOU');
}

console.log('\n▶ F25 — cliente só agenda nos horários da grade');
{
  const U = 'cccccccc-0000-4000-8000-000000000002';
  await q(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, 'grade@t.com', '{"nome":"Grade"}')`, [U]);
  const e = await erro(CRIAR, [U, 'Grade', '31900000002', 'Corte Masculino', TER, '10:15', 'site']);
  ok(/HORARIO_INVALIDO/.test(e ?? ''), '10:15 numa grade de 30 em 30 é recusado', e ?? 'PASSOU');
  const e2 = await erro(CRIAR, [U, 'Grade', '31900000002', 'Corte Masculino', TER, '10:30', 'site']);
  ok(e2 === null, '10:30 passa', e2 ?? '');
  const e3 = await erro(CRIAR, [null, 'Encaixe', '31900000003', 'Barba', TER, '13:15', 'admin']);
  ok(e3 === null, 'quem atende continua encaixando em qualquer minuto', e3 ?? '');
}

console.log('\n▶ F29 — reserva fixa não lista quem já passou ou já foi atendido');
{
  await q(`
    INSERT INTO public.agendamentos (nome, telefone, servico, data, horario, duracao_min, status, origem) VALUES
      ('Já Passou', '1', 'Corte Masculino', '2020-06-05', '08:00', 30, 'agendado', 'admin'),
      ('Atendido',  '2', 'Corte Masculino', $1::date, '08:30', 30, 'concluido', 'admin')`, [QUA]);
  const r = await q(`SELECT nome FROM public.conflitos_do_bloqueio('08:00', '10:00', NULL, 3::smallint, '2020-01-01', NULL)`);
  ok(!r.some(x => x.nome === 'Já Passou' || x.nome === 'Atendido'), 'nenhum dos dois aparece', r.map(x => x.nome).join(','));
}

console.log('\n▶ F47 — colar 006 e 008 de novo não desfaz ajuste de quem atende');
{
  await q(`UPDATE public.agenda_config SET max_ativos = 3, instagram = NULL WHERE id = 1`);
  await db.exec(sql('006_calendario_e_limite.sql'));
  await db.exec(sql('008_contato.sql'));
  const [c] = await q(`SELECT max_ativos, instagram FROM public.agenda_config WHERE id = 1`);
  ok(c.max_ativos === 3, 'limite continua 3', String(c.max_ativos));
  ok(c.instagram === null, 'Instagram apagado continua apagado', String(c.instagram));
}

console.log(`\n${'═'.repeat(54)}`);
console.log(fail === 0 ? `✅ ${pass} testes passaram` : `❌ ${pass} passaram, ${fail} FALHARAM`);
await db.close();
process.exit(fail === 0 ? 0 : 1);
