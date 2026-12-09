// ════════════════════════════════════════════════════════════════════
// Testa a migration 011 — funções do public fechadas para o navegador.
//
//   node backend/tests/privilegios.test.mjs
//
// Simula os papéis do Supabase (anon, authenticated, service_role e o
// papel do Auth) com os mesmos privilégios-padrão que ele concede, e
// confere três coisas:
//
//   1. o furo existia — sem isso o teste passaria por vazio;
//   2. depois da 011, anon e authenticated não executam função nenhuma;
//   3. o que precisa continuar funcionando continua: o Worker
//      (service_role) agenda, remarca e lê, e o cadastro pelo Auth
//      ainda cria o perfil pelo gatilho.
//
// O teste de segurança contra produção não pegava isso porque só
// tentava ler tabelas, nunca chamar /rest/v1/rpc.
// ════════════════════════════════════════════════════════════════════

import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'fs';

const sql = (arq) => readFileSync(new URL(`../migrations/${arq}`, import.meta.url), 'utf8');

let pass = 0, fail = 0;
const ok = (c, l, e = '') => { c ? (pass++, console.log(`  ✓ ${l}`)) : (fail++, console.log(`  ✗ ${l}${e ? '  → ' + e : ''}`)); };

const db = await PGlite.create();
await db.exec("SET TIME ZONE 'UTC';");

// Papéis e padrões do Supabase. O ponto que importa: funções novas no
// public ganham EXECUTE para anon e authenticated, além do PUBLIC que
// o próprio Postgres já dá.
await db.exec(`
  CREATE ROLE anon                NOLOGIN NOINHERIT;
  CREATE ROLE authenticated       NOLOGIN NOINHERIT;
  CREATE ROLE service_role        NOLOGIN NOINHERIT BYPASSRLS;
  CREATE ROLE supabase_auth_admin NOLOGIN NOINHERIT;
  GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES    TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
`);

// Estado real de produção: baseline legado + tudo o que já rodou.
await db.exec(readFileSync(new URL('baseline.sql', import.meta.url), 'utf8'));
await db.exec(`
  GRANT USAGE ON SCHEMA auth TO supabase_auth_admin, anon, authenticated, service_role;
  GRANT ALL ON auth.users TO supabase_auth_admin;
`);
for (const m of ['000_instalacao.sql', '003_agenda_v2.sql', '004_limpeza_e_rls.sql',
                 '005_policies.sql', '006_calendario_e_limite.sql', '007_corrige_policy_perfil.sql',
                 '008_contato.sql', '009_resumo_mensal.sql', '010_conflitos_e_mes.sql']) {
  await db.exec(sql(m));
}

const q = async (s, p) => (await db.query(s, p)).rows;

/** Roda `fn` como outro papel e sempre volta a ser superusuário. */
async function como(papel, fn) {
  await db.exec(`SET ROLE ${papel}`);
  try { return await fn(); }
  finally { await db.exec('RESET ROLE'); }
}

/** Erro devolvido pela chamada, ou null se passou. */
async function erroDe(s, p) {
  try { await db.query(s, p); return null; }
  catch (e) { return e.message; }
}

// Uma terça futura dentro da janela de agendamento: aberta no horário
// padrão e longe da antecedência mínima.
const [{ terca }] = await q(`
  SELECT (SELECT gs::date FROM generate_series(
            (now() AT TIME ZONE 'America/Sao_Paulo')::date + 3,
            (now() AT TIME ZONE 'America/Sao_Paulo')::date + 12, interval '1 day') gs
           WHERE EXTRACT(DOW FROM gs) = 2 LIMIT 1)::text AS terca`);

const CRIAR = `SELECT id FROM public.criar_agendamento($1, $2, $3, $4, $5::date, $6::time, $7)`;

const funcoesDoPublic = () => q(`
  SELECT p.oid, p.proname, p.prosecdef,
         has_function_privilege('anon',          p.oid, 'EXECUTE') AS anon,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth,
         has_function_privilege('service_role',  p.oid, 'EXECUTE') AS svc
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
   ORDER BY p.proname`);

// ════════════════════════════════════════════════════════════
console.log('▶ Antes da 011 — o furo existia');
{
  const fs = await funcoesDoPublic();
  const criar = fs.find(f => f.proname === 'criar_agendamento');
  ok(criar?.anon === true, 'anon podia executar criar_agendamento');
  ok(criar?.prosecdef === true, 'e ela rodava como SECURITY DEFINER, por cima do RLS');

  // A prova de verdade: anônimo, sem conta, origem 'admin', 300 dias à
  // frente — tudo o que o site recusaria.
  await db.exec('BEGIN');
  const longe = await q(`SELECT ($1::date + 294)::text d`, [terca]);
  const err = await como('anon', () =>
    erroDe(CRIAR, [null, 'Trote', '31900000000', 'Corte Masculino', longe[0].d, '10:00', 'admin']));
  await db.exec('ROLLBACK');
  ok(err === null, 'anônimo agendava 300 dias à frente com origem "admin"', err ?? '');
}

await db.exec(sql('011_fecha_funcoes.sql'));

// ════════════════════════════════════════════════════════════
console.log('\n▶ Depois da 011 — ninguém além do Worker');
{
  const fs = await funcoesDoPublic();
  const abertas = fs.filter(f => f.anon || f.auth).map(f => f.proname);
  ok(abertas.length === 0, `nenhuma das ${fs.length} funções executável por anon/authenticated`,
     abertas.join(', '));

  const semSvc = fs.filter(f => !f.svc).map(f => f.proname);
  ok(semSvc.length === 0, 'service_role (o Worker) executa todas', semSvc.join(', '));

  const definer = fs.filter(f => f.prosecdef && f.proname !== 'handle_new_user').map(f => f.proname);
  ok(definer.length === 0, 'só handle_new_user continua SECURITY DEFINER', definer.join(', '));
}

console.log('\n▶ O ataque agora falha');
for (const papel of ['anon', 'authenticated']) {
  const err = await como(papel, () =>
    erroDe(CRIAR, [null, 'Trote', '31900000000', 'Corte Masculino', terca, '10:00', 'admin']));
  ok(/permission denied/i.test(err ?? ''), `${papel}: criar_agendamento → permissão negada`, err ?? 'PASSOU');

  const err2 = await como(papel, () =>
    erroDe(`SELECT public.remarcar_agendamento(gen_random_uuid(), $1::date, '10:00', 'Corte Masculino')`, [terca]));
  ok(/permission denied/i.test(err2 ?? ''), `${papel}: remarcar_agendamento → permissão negada`, err2 ?? 'PASSOU');

  const err3 = await como(papel, () => erroDe('SELECT * FROM public.clientes_sumidos(0)'));  // audit:ignore — função que retorna TABLE
  ok(/permission denied/i.test(err3 ?? ''), `${papel}: clientes_sumidos → permissão negada`, err3 ?? 'PASSOU');
}

console.log('\n▶ O Worker (service_role) segue funcionando');
{
  const CLIENTE = 'aaaaaaaa-0000-4000-8000-000000000011';
  await q(`INSERT INTO auth.users (id, email, raw_user_meta_data)
           VALUES ($1, 'cli@t.com', '{"nome":"Cliente Teste","telefone":"31911111111"}')`, [CLIENTE]);

  const r = await como('service_role', async () => {
    const out = {};
    out.slots   = await erroDe(`SELECT * FROM public.slots_do_dia($1::date, NULL)`, [terca]);  // audit:ignore
    out.criar   = await erroDe(CRIAR, [CLIENTE, 'Cliente Teste', '31911111111', 'Corte Masculino', terca, '10:00', 'site']);
    out.limite  = await erroDe(CRIAR, [CLIENTE, 'Cliente Teste', '31911111111', 'Corte Masculino', terca, '14:00', 'site']);
    out.encaixe = await erroDe(CRIAR, [null, 'Encaixe', '31922222222', 'Barba', terca, '15:00', 'admin']);
    const [{ id }] = (await db.query(`SELECT id FROM public.agendamentos WHERE nome = 'Encaixe'`)).rows;
    out.remarcar = await erroDe(`SELECT public.remarcar_agendamento($1, $2::date, '16:00', 'Barba')`, [id, terca]);
    const ano = +terca.slice(0, 4), mes = +terca.slice(5, 7);
    out.leituras = [
      await erroDe(`SELECT * FROM public.bloqueios_do_dia($1::date)`, [terca]),  // audit:ignore
      await erroDe(`SELECT * FROM public.resumo_do_mes($1, $2, NULL)`, [ano, mes]),  // audit:ignore
      await erroDe(`SELECT * FROM public.mes_do_profissional($1, $2)`, [ano, mes]),  // audit:ignore
      await erroDe(`SELECT * FROM public.resumo_mensal($1, $2)`, [ano, mes]),  // audit:ignore
      await erroDe(`SELECT * FROM public.conflitos_das_datas(ARRAY[$1::date])`, [terca]),  // audit:ignore
      await erroDe(`SELECT * FROM public.clientes_sumidos(30)`),  // audit:ignore
      await erroDe(`SELECT * FROM public.conflitos_do_bloqueio('10:00', '11:00', $1::date)`, [terca]),  // audit:ignore
    ].filter(Boolean);
    return out;
  });

  ok(r.slots === null, 'lê a grade do dia', r.slots ?? '');
  ok(r.criar === null, 'cliente agenda pelo site', r.criar ?? '');
  ok(/LIMITE_ATINGIDO/.test(r.limite ?? ''),
     'e as travas do cliente seguem valendo (limite de 1 em aberto)', r.limite ?? 'PASSOU');
  ok(r.encaixe === null, 'profissional encaixa manualmente', r.encaixe ?? '');
  ok(r.remarcar === null, 'profissional remarca', r.remarcar ?? '');
  ok(r.leituras.length === 0, 'todas as leituras do gerenciador e do cron respondem', r.leituras.join(' | '));
}

console.log('\n▶ O cadastro pelo Auth ainda cria o perfil');
{
  // O Auth do Supabase grava em auth.users com o papel dele, que não
  // enxerga public.profiles — quem cria o perfil é o gatilho.
  const NOVO = 'aaaaaaaa-0000-4000-8000-000000000012';
  const err = await como('supabase_auth_admin', () =>
    erroDe(`INSERT INTO auth.users (id, email, raw_user_meta_data)
            VALUES ($1, 'novo@t.com', '{"nome":"Novo Cliente","telefone":"31933333333"}')`, [NOVO]));
  ok(err === null, 'o Auth consegue gravar o usuário', err ?? '');
  const [p] = await q(`SELECT nome, telefone FROM public.profiles WHERE id = $1`, [NOVO]);
  ok(p?.nome === 'Novo Cliente' && p?.telefone === '31933333333',
     'e o gatilho cria o perfil mesmo sem EXECUTE público', JSON.stringify(p ?? null));
}

console.log('\n▶ Funções criadas depois também nascem fechadas');
{
  // O que impede a próxima migration com DROP + CREATE de reabrir a porta
  await db.exec(`CREATE FUNCTION public.funcao_futura() RETURNS int LANGUAGE sql AS $f$ SELECT 1 $f$;`);
  const [f] = (await funcoesDoPublic()).filter(x => x.proname === 'funcao_futura');
  ok(!f.anon && !f.auth, 'anon e authenticated não executam a função nova');
  ok(f.svc, 'service_role executa');
  await db.exec('DROP FUNCTION public.funcao_futura()');
}

console.log('\n▶ Rodar a 011 de novo');
{
  let err = null;
  try { await db.exec(sql('011_fecha_funcoes.sql')); } catch (e) { err = e.message; }
  ok(err === null, 'é idempotente', err ?? '');
  const abertas = (await funcoesDoPublic()).filter(f => f.anon || f.auth);
  ok(abertas.length === 0, 'e o estado continua fechado');
}

console.log(`\n${'═'.repeat(54)}`);
console.log(fail === 0 ? `✅ ${pass} testes passaram` : `❌ ${pass} passaram, ${fail} FALHARAM`);
await db.close();
process.exit(fail === 0 ? 0 : 1);
