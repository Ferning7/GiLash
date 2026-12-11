// ════════════════════════════════════════════════════════════════════
// Testa a migration 016 — sinal por Pix.
//
//   node backend/tests/sinal.test.mjs
//
// Horário marcado pelo site nasce "aguardando sinal"; encaixe de quem
// atende nasce confirmado; quem já existia antes da migration fica
// confirmado; e nem o cliente consegue mandar sinal_confirmado = true
// na criação, porque o gatilho decide pela origem.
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
                 '014_intervalo_entre_clientes.sql']) {
  await db.exec(sql(m));
}

const q = async (s, p) => (await db.query(s, p)).rows;
const CRIAR = `SELECT id, sinal_confirmado FROM public.criar_agendamento($1, $2, $3, $4, $5::date, $6::time, $7)`;

const dias = (await q(`
  SELECT gs::date::text d FROM generate_series(
    (now() AT TIME ZONE 'America/Sao_Paulo')::date + 3,
    (now() AT TIME ZONE 'America/Sao_Paulo')::date + 20, interval '1 day') gs
   WHERE EXTRACT(DOW FROM gs) = 2 LIMIT 3`)).map(r => r.d);

await db.exec(`
  INSERT INTO public.servicos (nome, preco_str, duracao_min, categoria, ordem)
  VALUES ('Teste 60', 'R$ 10', 60, 'principal', 99) ON CONFLICT (nome) DO NOTHING;
  UPDATE public.agenda_config SET intervalo_min = 0, max_ativos = 5, slot_min = 30 WHERE id = 1;`);

const C1 = 'aaaaaaaa-0000-0000-0000-000000000001';
const C2 = 'aaaaaaaa-0000-0000-0000-000000000002';
await db.exec(`INSERT INTO auth.users (id, email) VALUES ('${C1}', 'c1@teste'), ('${C2}', 'c2@teste')`);

// Um horário de antes da regra
const [{ id: ANTIGO }] = await q(`SELECT id FROM public.criar_agendamento($1, 'Antiga', '31900000000', 'Teste 60', $2::date, '10:00', 'site')`, [C1, dias[0]]);

await db.exec(sql('016_sinal_e_ficha.sql'));

console.log('▶ Migration 016');
{
  const [a] = await q(`SELECT sinal_confirmado FROM public.agendamentos WHERE id = $1`, [ANTIGO]);
  ok(a.sinal_confirmado === true, 'horário que já existia fica confirmado');

  const [site] = await q(CRIAR, [C2, 'Cliente', '31900000001', 'Teste 60', dias[1], '10:00', 'site']);
  ok(site.sinal_confirmado === false, 'marcado pelo site nasce aguardando sinal');

  const [adm] = await q(CRIAR, [null, 'Encaixe', '31900000002', 'Teste 60', dias[1], '14:00', 'admin']);
  ok(adm.sinal_confirmado === true, 'encaixe de quem atende nasce confirmado');

  const [forcado] = await q(`
    INSERT INTO public.agendamentos (nome, telefone, servico, data, horario, duracao_min, origem, sinal_confirmado)
    VALUES ('Forçado', '31900000003', 'Teste 60', $1::date, '16:00', 60, 'site', true)
    RETURNING sinal_confirmado`, [dias[2]]);
  ok(forcado.sinal_confirmado === false, 'pedir sinal_confirmado = true na criação pelo site não funciona');

  const [cfg] = await q(`SELECT pix_chave, sinal_valor FROM public.agenda_config WHERE id = 1`);
  ok(cfg && 'pix_chave' in cfg && 'sinal_valor' in cfg, 'agenda_config ganha pix_chave e sinal_valor');

  const neg = await db.query(`UPDATE public.agenda_config SET sinal_valor = -1 WHERE id = 1`).then(() => null, e => e.message);
  ok(neg !== null, 'sinal negativo é recusado');

  // Reaplicar não quebra
  await db.exec(sql('016_sinal_e_ficha.sql'));
  ok(true, 'migration pode rodar de novo');
}

console.log(`\n${pass} passaram, ${fail} falharam`);
process.exit(fail ? 1 : 0);
