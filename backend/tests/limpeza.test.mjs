// ════════════════════════════════════════════════════════════════════
// Testa a migration 004 — fechar o RLS e remover o que saiu de escopo.
//
// O caso que importa: `agendamentos` estava sem row level security no
// banco real, e a anon key é pública. Nome e telefone de cliente eram
// legíveis por qualquer visitante que copiasse a chave da página.
//
//   node backend/tests/limpeza.test.mjs
// ════════════════════════════════════════════════════════════════════

import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'fs';

const sql = (arq) => readFileSync(new URL(`../migrations/${arq}`, import.meta.url), 'utf8');

let pass = 0, fail = 0;
const ok = (c, l, e = '') => { c ? (pass++, console.log(`  ✓ ${l}`)) : (fail++, console.log(`  ✗ ${l}${e ? '  → ' + e : ''}`)); };

const db = await PGlite.create();
await db.exec("SET TIME ZONE 'UTC';");
// Reproduz o estado REAL do banco em 25/08/2026: só o 003 foi
// aplicado. O 000 nunca rodou — é por isso que agendamentos ficou sem
// RLS, já que é o 000 que liga. Testar assim é o que dá sentido à 004.
await db.exec(readFileSync(new URL('baseline.sql', import.meta.url), 'utf8'));
await db.exec(sql('003_agenda_v2.sql'));

const q = async (s, p) => (await db.query(s, p)).rows;

const semRls = () => q(`
  SELECT c.relname FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname='public' AND c.relkind='r' AND NOT c.relrowsecurity
   ORDER BY 1`);

const existe = async (t) =>
  (await q(`SELECT to_regclass($1) IS NOT NULL AS e`, [`public.${t}`]))[0].e;

// ════════════════════════════════════════════════════════════
console.log('▶ Antes da 004');
{
  const abertas = (await semRls()).map(r => r.relname);
  ok(abertas.includes('agendamentos'),
     'agendamentos está SEM RLS — o problema que a 004 conserta',
     abertas.join(', ') || '(nenhuma)');
  ok(await existe('assinantes'),      'assinantes ainda existe');
  ok(await existe('dias_bloqueados'), 'dias_bloqueados ainda existe');

  const v = await q(`SELECT to_regclass('public.horarios_ocupados') IS NOT NULL AS e`);
  ok(v[0].e, 'a view horarios_ocupados ainda existe');
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ Uma tabela COM dados não pode ser apagada');
{
  // Guarda contra o pior caso: rodar a limpeza e perder histórico.
  await db.query(`INSERT INTO public.assinantes (telefone, nome) VALUES ('31999999999','Não me apague')`);
}

await db.exec(sql('004_limpeza_e_rls.sql'));

{
  ok(await existe('assinantes'), 'assinantes com 1 linha foi PRESERVADA');
  const n = await q('SELECT count(*)::int n FROM public.assinantes');
  ok(n[0].n === 1, 'e a linha continua lá', String(n[0].n));
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ RLS depois da 004');
{
  const abertas = (await semRls()).map(r => r.relname);
  ok(abertas.length === 0, 'nenhuma tabela do schema public ficou sem RLS',
     abertas.join(', '));
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ Removidas (estavam vazias)');
{
  // dias_bloqueados tem uma linha no baseline, então a proteção a
  // mantém — mesmo comportamento de assinantes. O conteúdo dela já
  // está a salvo em agenda_excecoes, migrado pela 003.
  ok(await existe('dias_bloqueados'), 'dias_bloqueados com dados foi preservada');
  const migrada = await q(`SELECT count(*)::int n FROM public.agenda_excecoes
                            WHERE data = (SELECT data FROM public.dias_bloqueados LIMIT 1)`);
  ok(migrada[0].n === 1, 'e o dia dela já está em agenda_excecoes', String(migrada[0].n));

  ok(!(await existe('test_agendamentos')),    'test_agendamentos removida');
  ok(!(await existe('test_profiles')),        'test_profiles removida');
  ok(!(await existe('test_assinantes')),      'test_assinantes removida');
  ok(!(await existe('test_dias_bloqueados')), 'test_dias_bloqueados removida');

  const v = await q(`SELECT to_regclass('public.horarios_ocupados') IS NOT NULL AS e`);
  ok(!v[0].e, 'view horarios_ocupados removida');
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ Nada do que é usado foi tocado');
{
  for (const t of ['agendamentos', 'profiles', 'servicos', 'bloqueios',
                   'bloqueios_excecoes', 'agenda_excecoes', 'horario_semana', 'agenda_config']) {
    ok(await existe(t), `${t} continua lá`);
  }

  const svc = await q('SELECT count(*)::int n FROM public.servicos');
  ok(svc[0].n === 10, 'os 10 serviços continuam', String(svc[0].n));

  const ags = await q(`SELECT count(*)::int n FROM public.agendamentos`);
  ok(ags[0].n === 3, 'os agendamentos antigos continuam', String(ags[0].n));

  // profiles não deve ter policy: o navegador nunca acessa a tabela
  const pol = await q(`SELECT count(*)::int n FROM pg_policy
                        WHERE polrelid='public.profiles'::regclass`);
  ok(pol[0].n === 0, 'profiles segue sem policy', String(pol[0].n));
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ A agenda continua funcionando');
{
  const d = new Date(); d.setUTCHours(12, 0, 0, 0); d.setUTCDate(d.getUTCDate() + 3);
  while (d.getUTCDay() !== 2) d.setUTCDate(d.getUTCDate() + 1);
  const terca = d.toISOString().slice(0, 10);

  const slots = await q('SELECT hora::text, livre FROM public.slots_do_dia($1,$2)',
                        [terca, 'Corte Masculino']);
  ok(slots.length > 0, `slots_do_dia continua respondendo (${slots.length})`);

  const novo = await q('SELECT * FROM public.criar_agendamento($1,$2,$3,$4,$5,$6,$7)',  // audit:ignore — SELECT * de função que retorna TABLE, não de tabela
    ['11111111-1111-1111-1111-111111111111', 'Pós limpeza', '31900000000',
     'Corte Masculino', terca, slots.find(s => s.livre).hora.slice(0, 5), 'site']);
  ok(!!novo[0]?.id, 'e ainda dá para agendar');
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ Rodar de novo não quebra');
{
  await db.exec(sql('004_limpeza_e_rls.sql'));
  const abertas = (await semRls()).map(r => r.relname);
  ok(abertas.length === 0, 'segunda execução é inofensiva', abertas.join(', '));
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 005 — policy permissiva não sobrevive');
{
  // Reproduz o template do painel do Supabase ("Enable read access for
  // all users"): RLS ligado, mas com USING (true) liberando tudo.
  // Ligar RLS sozinho não resolve — foi o que deixou agendamentos
  // aberta mesmo depois da 004.
  await db.exec(`CREATE POLICY "Enable read access for all users"
                   ON public.agendamentos FOR SELECT USING (true)`);

  const antes = await q(`SELECT count(*)::int n FROM pg_policy
                          WHERE polrelid='public.agendamentos'::regclass`);
  ok(antes[0].n === 1, 'policy permissiva criada para o teste', String(antes[0].n));

  await db.exec(sql('005_policies.sql'));

  const depois = await q(`SELECT count(*)::int n FROM pg_policy
                           WHERE polrelid='public.agendamentos'::regclass`);
  ok(depois[0].n === 0, 'a 005 removeu a policy permissiva', String(depois[0].n));

  const todas = await q(`SELECT count(*)::int n FROM pg_policy p
                           JOIN pg_class c ON c.oid = p.polrelid
                           JOIN pg_namespace ns ON ns.oid = c.relnamespace
                          WHERE ns.nspname='public'`);
  ok(todas[0].n === 0, 'e não sobrou policy em nenhuma tabela', String(todas[0].n));

  // A 007 deve deixar profiles sem policy mesmo se alguém recriar as
  // antigas: era ali que morava a brecha do auto-desbloqueio.
  await db.exec(`
    CREATE POLICY "profiles_update_own" ON public.profiles
      FOR UPDATE USING (id = auth.uid())
      WITH CHECK (id = auth.uid() AND papel = 'cliente' AND NOT bloqueado)`);
  await db.exec(sql('007_corrige_policy_perfil.sql'));
  const perfil = await q(`SELECT count(*)::int n FROM pg_policy
                           WHERE polrelid='public.profiles'::regclass`);
  ok(perfil[0].n === 0, 'a 007 remove a policy vulnerável de profiles', String(perfil[0].n));

  // A agenda tem que seguir funcionando sem policy nenhuma, porque o
  // Worker usa service_role e ignora RLS.
  const d2 = new Date(); d2.setUTCHours(12, 0, 0, 0); d2.setUTCDate(d2.getUTCDate() + 17);
  while (d2.getUTCDay() !== 2) d2.setUTCDate(d2.getUTCDate() + 1);
  const outraTerca = d2.toISOString().slice(0, 10);
  const slots2 = await q('SELECT hora::text, livre FROM public.slots_do_dia($1,$2)',
                         [outraTerca, 'Corte Masculino']);
  ok(slots2.filter(s => s.livre).length > 0, 'e a agenda continua respondendo depois da 005');

  await db.exec(sql('005_policies.sql'));
  await db.exec(sql('007_corrige_policy_perfil.sql'));
  const idem = await q(`SELECT count(*)::int n FROM pg_policy p
                          JOIN pg_class c ON c.oid = p.polrelid
                          JOIN pg_namespace ns ON ns.oid = c.relnamespace
                         WHERE ns.nspname='public'`);
  ok(idem[0].n === 0, 'rodar 005 e 007 de novo é inofensivo', String(idem[0].n));
}

console.log(`\n${'═'.repeat(52)}`);
console.log(fail === 0 ? `✅ ${pass} testes passaram` : `❌ ${pass} passaram, ${fail} FALHARAM`);
await db.close();
process.exit(fail === 0 ? 0 : 1);
