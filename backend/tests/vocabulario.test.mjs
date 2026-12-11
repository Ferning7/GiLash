// ════════════════════════════════════════════════════════════════════
// Testa a migration 013 — vocabulário da Giovanna Lash.
//
//   node backend/tests/vocabulario.test.mjs
//
// Dois caminhos: banco novo (a 013 não pode quebrar nada nem mudar
// nada) e banco que rodou as migrations da época da barbearia (papel
// 'barbeiro', coluna whatsapp_barbeiro, função mes_do_barbeiro).
// ════════════════════════════════════════════════════════════════════

import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'fs';

const sql = (arq) => readFileSync(new URL(`../migrations/${arq}`, import.meta.url), 'utf8');

let pass = 0, fail = 0;
const ok = (c, l, e = '') => { c ? (pass++, console.log(`  ✓ ${l}`)) : (fail++, console.log(`  ✗ ${l}${e ? '  → ' + e : ''}`)); };

const TODAS = ['000_instalacao.sql', '003_agenda_v2.sql', '004_limpeza_e_rls.sql',
               '005_policies.sql', '006_calendario_e_limite.sql', '007_corrige_policy_perfil.sql',
               '008_contato.sql', '009_resumo_mensal.sql', '010_conflitos_e_mes.sql',
               '011_fecha_funcoes.sql', '012_correcoes_revisao.sql'];

const PROF = '33333333-3333-3333-3333-333333333333';

async function banco() {
  const db = await PGlite.create();
  await db.exec("SET TIME ZONE 'UTC';");
  await db.exec(readFileSync(new URL('baseline.sql', import.meta.url), 'utf8'));
  for (const m of TODAS) await db.exec(sql(m));
  return db;
}

const erroDe = async (db, s, p) => { try { p ? await db.query(s, p) : await db.exec(s); return null; } catch (e) { return e.message; } };
const colunas = async (db) => (await db.query(`
  SELECT column_name FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'agenda_config'
     AND column_name LIKE 'whatsapp_%'`)).rows.map(r => r.column_name).sort();
const funcao = async (db, nome) =>
  (await db.query(`SELECT to_regprocedure($1) IS NOT NULL AS existe`, [`public.${nome}(int, int)`])).rows[0].existe;

console.log('▶ Banco novo');
{
  const db = await banco();
  ok(JSON.stringify(await colunas(db)) === '["whatsapp_profissional"]', 'a 003 já cria whatsapp_profissional', (await colunas(db)).join(','));
  ok(await funcao(db, 'mes_do_profissional'), 'a 012 já cria mes_do_profissional');
  ok(!(await funcao(db, 'mes_do_barbeiro')), 'mes_do_barbeiro não existe');

  ok(await erroDe(db, sql('013_vocabulario_gilash.sql')) === null, 'a 013 roda sem erro');
  ok(await erroDe(db, `UPDATE public.profiles SET papel = 'profissional' WHERE id = $1`, [PROF]) === null,
     "papel 'profissional' é aceito");
  ok(/profiles_papel_check/.test(await erroDe(db, `UPDATE public.profiles SET papel = 'barbeiro' WHERE id = $1`, [PROF]) ?? ''),
     "papel 'barbeiro' é recusado");
  await db.close();
}

console.log("\n▶ Banco da época da barbearia");
{
  const db = await banco();
  // Volta o banco para os nomes antigos, como estaria em produção.
  await db.exec(`
    ALTER TABLE public.profiles DROP CONSTRAINT profiles_papel_check;
    ALTER TABLE public.profiles ADD CONSTRAINT profiles_papel_check CHECK (papel IN ('cliente', 'barbeiro'));
    UPDATE public.profiles SET papel = 'barbeiro' WHERE id = '33333333-3333-3333-3333-333333333333';
    ALTER TABLE public.agenda_config RENAME COLUMN whatsapp_profissional TO whatsapp_barbeiro;
    UPDATE public.agenda_config SET whatsapp_barbeiro = '5531999999999' WHERE id = 1;
    ALTER FUNCTION public.mes_do_profissional(int, int) RENAME TO mes_do_barbeiro;`);

  ok(await erroDe(db, sql('013_vocabulario_gilash.sql')) === null, 'a 013 roda sem erro');

  const [p] = (await db.query(`SELECT papel FROM public.profiles WHERE id = $1`, [PROF])).rows;
  ok(p?.papel === 'profissional', "quem era 'barbeiro' vira 'profissional'", p?.papel);
  ok(JSON.stringify(await colunas(db)) === '["whatsapp_profissional"]', 'a coluna foi renomeada', (await colunas(db)).join(','));
  const [c] = (await db.query(`SELECT whatsapp_profissional w FROM public.agenda_config WHERE id = 1`)).rows;
  ok(c?.w === '5531999999999', 'o número veio junto', c?.w);
  ok(await funcao(db, 'mes_do_profissional') && !(await funcao(db, 'mes_do_barbeiro')), 'a função foi renomeada');

  const agora = new Date();
  ok(await erroDe(db, `SELECT * FROM public.mes_do_profissional($1, $2)`, [agora.getFullYear(), agora.getMonth() + 1]) === null,  // audit:ignore — função que retorna TABLE
     'e continua funcionando com o nome novo');

  ok(await erroDe(db, sql('013_vocabulario_gilash.sql')) === null, 'rodar a 013 de novo é inofensivo');
  await db.close();
}

console.log("\n▶ Banco antigo que recebeu a 003 e a 012 novas por cima");
{
  const db = await banco();
  // As duas funções e as duas colunas convivendo: a 012 nova criou
  // mes_do_profissional sem apagar a antiga.
  await db.exec(`
    ALTER TABLE public.agenda_config ADD COLUMN whatsapp_barbeiro text;
    UPDATE public.agenda_config SET whatsapp_barbeiro = '5531988888888', whatsapp_profissional = NULL WHERE id = 1;
    CREATE FUNCTION public.mes_do_barbeiro(int, int) RETURNS int LANGUAGE sql AS 'SELECT 1';`);

  ok(await erroDe(db, sql('013_vocabulario_gilash.sql')) === null, 'a 013 roda sem erro');
  const [c] = (await db.query(`SELECT whatsapp_profissional w FROM public.agenda_config WHERE id = 1`)).rows;
  ok(c?.w === '5531988888888', 'o número antigo preenche a coluna nova vazia', c?.w);
  ok(JSON.stringify(await colunas(db)) === '["whatsapp_profissional"]', 'a coluna antiga sai', (await colunas(db)).join(','));
  ok(!(await funcao(db, 'mes_do_barbeiro')), 'a função antiga sai');
  await db.close();
}

console.log(`\n${pass} passaram, ${fail} falharam`);
if (fail) process.exit(1);
