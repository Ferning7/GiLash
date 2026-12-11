// ════════════════════════════════════════════════════════════════════
// Testa a migration 017 — mais de um serviço no mesmo horário.
//
//   node backend/tests/varios.test.mjs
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
                 '011_fecha_funcoes.sql', '012_correcoes_revisao.sql', '013_vocabulario_gilash.sql',
                 '014_intervalo_entre_clientes.sql', '016_sinal_e_ficha.sql', '017_varios_servicos.sql']) {
  await db.exec(sql(m));
}

const q = async (s, p) => (await db.query(s, p)).rows;
const erro = async (s, p) => { try { await db.query(s, p); return null; } catch (e) { return e.message; } };

const C1 = 'bbbbbbbb-0000-0000-0000-000000000001';
const C2 = 'bbbbbbbb-0000-0000-0000-000000000002';
await db.exec(`INSERT INTO auth.users (id, email) VALUES ('${C1}', 'v1@teste'), ('${C2}', 'v2@teste')`);

const [{ d: TER }] = await q(`
  SELECT gs::date::text d FROM generate_series(
    (now() AT TIME ZONE 'America/Sao_Paulo')::date + 3,
    (now() AT TIME ZONE 'America/Sao_Paulo')::date + 9, interval '1 day') gs
   WHERE EXTRACT(DOW FROM gs) = 2 LIMIT 1`);

await db.exec(`
  INSERT INTO public.servicos (nome, preco_str, duracao_min, categoria, ordem) VALUES
    ('Cilios T', 'R$ 60', 120, 'principal', 90),
    ('Sobrancelha T', 'R$ 20', 60, 'principal', 91),
    ('Extra T', 'R$ 10', 30, 'complementar', 92),
    ('Quarto T', 'R$ 5', 30, 'complementar', 93)
  ON CONFLICT (nome) DO NOTHING;
  UPDATE public.agenda_config SET intervalo_min = 0, max_ativos = 5, slot_min = 30 WHERE id = 1;`);

const dur = async (s) => (await q(`SELECT public.duracao_servicos($1) d`, [s]))[0].d;

console.log('▶ duracao_servicos');
ok(await dur('Cilios T') === 120, 'um serviço: duração dele');
ok(await dur('Cilios T + Sobrancelha T') === 180, 'dois serviços: soma');
ok(await dur('Cilios T + Sobrancelha T + Extra T') === 210, 'três serviços: soma');
ok(await dur('Cilios T + Sobrancelha T + Extra T + Quarto T') === null, 'quatro serviços: recusa');
ok(await dur('Cilios T + Cilios T') === null, 'serviço repetido: recusa');
ok(await dur('Cilios T + Nao Existe') === null, 'serviço inexistente: recusa');
ok(await dur('') === null, 'vazio: recusa');

console.log('▶ Grade e criação');
{
  const livres = (await q(`SELECT hora::text h FROM public.slots_do_dia($1::date, 'Cilios T + Sobrancelha T') WHERE livre`, [TER])).map(r => r.h.slice(0, 5));
  const [{ fecha }] = await q(`SELECT fecha::text FROM public.janela_do_dia($1::date)`, [TER]);
  const ultimo = livres.at(-1);
  const [h, m] = fecha.split(':').map(Number);
  const limite = `${String(h - 3).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  ok(livres.length > 0 && ultimo <= limite, 'grade só oferece horário em que cabem as 3h somadas', `último ${ultimo}, fecha ${fecha}`);

  const [ag] = await q(`SELECT servico, duracao_min, sinal_confirmado FROM public.criar_agendamento($1, 'Cliente', '31900000001', 'Cilios T + Sobrancelha T', $2::date, '09:00', 'site')`, [C1, TER]);
  ok(ag.duracao_min === 180 && ag.servico === 'Cilios T + Sobrancelha T', 'combo vira um agendamento com 180 min');
  ok(ag.sinal_confirmado === false, 'combo pelo site também aguarda sinal');

  const e = await erro(`SELECT public.criar_agendamento($1, 'Outra', '31900000002', 'Sobrancelha T', $2::date, '11:00', 'site')`, [C2, TER]);
  ok(e !== null, 'horário dentro do combo fica ocupado', e ?? 'aceitou');

  const e2 = await erro(`SELECT public.criar_agendamento($1, 'Outra', '31900000002', 'Cilios T + Cilios T', $2::date, '15:00', 'site')`, [C2, TER]);
  ok(e2 && e2.includes('SERVICO_INVALIDO'), 'combo inválido: SERVICO_INVALIDO', e2);
}

console.log('▶ Remarcar e faturamento');
{
  const [{ id }] = await q(`SELECT id FROM public.criar_agendamento(NULL, 'Encaixe', '31900000003', 'Sobrancelha T', $1::date, '15:00', 'admin')`, [TER]);
  const [r] = await q(`SELECT duracao_min FROM public.remarcar_agendamento($1, $2::date, '15:00', 'Sobrancelha T + Extra T')`, [id, TER]);
  ok(r.duracao_min === 90, 'remarcar para combo soma a duração');

  await db.exec(`UPDATE public.agendamentos SET status = 'concluido' WHERE data = '${TER}'`);
  const [{ v }] = await q(`SELECT public.preco_servicos('Cilios T + Sobrancelha T') v`);
  ok(Number(v) === 80, 'preço do combo é a soma (60 + 20)');
  const ano = +TER.slice(0, 4), mes = +TER.slice(5, 7);
  const [res] = await q(`SELECT faturamento FROM public.resumo_mensal($1, $2)`, [ano, mes]);
  ok(Number(res.faturamento) >= 80 + 30, 'faturamento do mês inclui os combos', `faturamento ${res.faturamento}`);
}

console.log('▶ Almoço que o combo atravessa (018)');
{
  await db.exec(sql('018_almoco_flexivel.sql'));
  const [{ d: TER2 }] = await q(`SELECT ($1::date + 7)::text d`, [TER]);
  await db.exec(`INSERT INTO public.bloqueios (titulo, hora_inicio, hora_fim, data, atravessavel)
                 VALUES ('Almoço', '12:30', '13:00', '${TER2}', true),
                        ('Mensalista', '16:00', '17:00', '${TER2}', false)`);
  const livres = async (s) => (await q(`SELECT hora::text h FROM public.slots_do_dia($1::date, $2) WHERE livre`, [TER2, s])).map(r => r.h.slice(0, 5));

  const combo = await livres('Cilios T + Sobrancelha T');   // 3h
  const so    = await livres('Cilios T');                   // 2h
  ok(combo.includes('11:00'), 'combo das 11:00 às 14:00 passa pelo almoço');
  ok(!so.includes('11:00'), 'serviço sozinho das 11:00 às 13:00 continua barrado pelo almoço');
  ok(!combo.includes('14:00'), 'combo continua barrado por reserva comum (mensalista 16h)');

  const [ag] = await q(`SELECT horario::text h FROM public.criar_agendamento($1, 'Cliente2', '31900000002', 'Cilios T + Sobrancelha T', $2::date, '11:00', 'site')`, [C2, TER2]);
  ok(ag.h.startsWith('11:00'), 'criar o combo atravessando o almoço funciona');

  const e = await erro(`SELECT public.criar_agendamento(NULL, 'Encaixe', '31900000009', 'Cilios T', $1::date, '13:30', 'admin')`, [TER2]);
  ok(e !== null, 'o horário do combo fica ocupado depois do almoço', e ?? 'aceitou');

  const [{ n }] = await q(`SELECT count(*)::int n FROM public.bloqueios WHERE titulo ILIKE 'almo%' AND NOT atravessavel`);
  ok(n === 0, 'reservas de almoço ficam marcadas como atravessáveis');
}

console.log('▶ Começar até o meio-dia (019)');
{
  await db.exec(sql('019_inicio_ate.sql'));
  await db.exec(`INSERT INTO public.servicos (nome, preco_str, duracao_min, categoria, ordem, inicio_ate, atravessa_almoco)
                 VALUES ('Longo T', 'R$ 100', 240, 'principal', 94, '12:00', true)`);
  const [{ d: D }] = await q(`SELECT ($1::date + 14)::text d`, [TER]);
  await db.exec(`UPDATE public.agenda_config SET slot_min = 30 WHERE id = 1;
                 INSERT INTO public.bloqueios (titulo, hora_inicio, hora_fim, data, atravessavel)
                 VALUES ('Almoço', '12:30', '13:00', '${D}', true)`);
  const [{ abre, fecha }] = await q(`SELECT abre::text, fecha::text FROM public.janela_do_dia($1::date)`, [D]);
  const livres = async (s) => (await q(`SELECT hora::text h FROM public.slots_do_dia($1::date, $2) WHERE livre`, [D, s])).map(r => r.h.slice(0, 5));

  const longo = await livres('Longo T');
  const esperado = [];
  for (let m = +abre.slice(0, 2) * 60 + +abre.slice(3, 5); m <= 12 * 60; m += 30) {
    if (m + 240 <= +fecha.slice(0, 2) * 60 + +fecha.slice(3, 5)) esperado.push(`${String(m / 60 | 0).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
  }
  ok(JSON.stringify(longo) === JSON.stringify(esperado), 'serviço de 4h: todos os horários até 12:00 que cabem no dia', `${abre}-${fecha}: ${longo.join(' ')}`);
  ok(longo.every(h => h <= '12:00'), 'nada depois de 12:00');
  console.log('    (dia ' + abre + '-' + fecha + ': ' + longo.join(' ') + ')');

  const e = await erro(`SELECT public.criar_agendamento($1, 'C', '31900000004', 'Longo T', $2::date, '12:30', 'site')`, [C1, D]);
  ok(e && e.includes('HORARIO_INVALIDO'), 'site não marca depois de 12:00', e ?? 'aceitou');

  const curto = await livres('Cilios T');
  ok(!curto.includes('11:00'), 'serviço sem a marcação continua barrado pelo almoço');

  const [{ ate }] = await q(`SELECT public.inicio_ate_servicos('Longo T + Sobrancelha T')::text ate`);
  ok(ate === '12:00:00', 'combo herda o "começar até" do cílios');
}

console.log(`\n${pass} passaram, ${fail} falharam`);
process.exit(fail ? 1 : 0);
