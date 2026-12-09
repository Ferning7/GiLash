// ════════════════════════════════════════════════════════════════════
// Testa o caminho de INSTALAÇÃO DO ZERO: 000 → 003, num banco vazio.
//
// A suíte agenda.test.mjs cobre o outro caminho — migração por cima de
// um banco que já estava em uso. Os dois precisam funcionar, e é fácil
// quebrar um mexendo no outro: foi assim que o 001 passou despercebido
// exigindo tabelas que projeto novo não tem.
//
//   node backend/tests/instalacao.test.mjs
// ════════════════════════════════════════════════════════════════════

import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'fs';

const sql = (arquivo) =>
  readFileSync(new URL(`../migrations/${arquivo}`, import.meta.url), 'utf8');

let pass = 0, fail = 0;
const ok = (cond, label, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); }
  else      { fail++; console.log(`  ✗ ${label}${extra ? '  → ' + extra : ''}`); }
};

const db = await PGlite.create();
await db.exec("SET TIME ZONE 'UTC';");

// O Supabase fornece o schema auth; num Postgres cru ele precisa existir
// para as chaves estrangeiras e o gatilho de cadastro funcionarem.
await db.exec(`
  CREATE SCHEMA IF NOT EXISTS auth;
  CREATE TABLE auth.users (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email              text UNIQUE,
    raw_user_meta_data jsonb DEFAULT '{}'::jsonb
  );
  CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
`);

// Conta que já existia ANTES das migrations — é o caso de um projeto
// restaurado, em que auth.users volta mas o schema public não.
await db.query(`
  INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('cccccccc-0000-0000-0000-000000000001', 'antigo@teste.com',
   '{"nome":"Conta Antiga ","telefone":"(31) 99126-2492"}'::jsonb),
  ('cccccccc-0000-0000-0000-000000000002', 'sem.meta@teste.com', '{}'::jsonb)`);

console.log('▶ Instalação em banco vazio');

try {
  await db.exec(sql('000_instalacao.sql'));
  ok(true, '000_instalacao.sql roda em banco vazio');
} catch (e) {
  ok(false, '000_instalacao.sql roda em banco vazio', e.message);
  process.exit(1);
}

try {
  await db.exec(sql('003_agenda_v2.sql'));
  ok(true, '003_agenda_v2.sql roda por cima do 000 (sem dias_bloqueados)');
} catch (e) {
  ok(false, '003_agenda_v2.sql roda por cima do 000', e.message);
  process.exit(1);
}

const q = async (s, p) => (await db.query(s, p)).rows;

console.log('\n▶ O que ficou de pé');
{
  const tabelas = (await q(`
    SELECT table_name FROM information_schema.tables
     WHERE table_schema='public' ORDER BY table_name`)).map(r => r.table_name);

  for (const t of ['agenda_config', 'agenda_excecoes', 'agendamentos',
                   'bloqueios', 'bloqueios_excecoes', 'horario_semana',
                   'profiles', 'servicos']) {
    ok(tabelas.includes(t), `tabela ${t}`);
  }

  const cons = await q(`
    SELECT conname FROM pg_constraint
     WHERE conrelid='public.agendamentos'::regclass AND contype='x'`);
  ok(cons.length === 1, 'trava contra horário duplicado instalada', String(cons.length));

  const svc = await q('SELECT count(*)::int n FROM public.servicos');
  ok(svc[0].n === 10, 'dez serviços semeados', String(svc[0].n));

  const sem = await q('SELECT count(*)::int n FROM public.horario_semana WHERE aberto');
  ok(sem[0].n === 5, 'cinco dias abertos por padrão (ter-sáb)', String(sem[0].n));
}

console.log('\n▶ Contas que já existiam ganham perfil');
{
  const a = await q(`SELECT nome, telefone, papel FROM public.profiles
                      WHERE id='cccccccc-0000-0000-0000-000000000001'`);
  ok(a[0]?.nome === 'Conta Antiga', 'nome vem do metadata, sem espaço sobrando', JSON.stringify(a[0]?.nome));
  ok(a[0]?.telefone === '(31) 99126-2492', 'telefone também', a[0]?.telefone);

  // sem metadata: cai para a parte local do email, nunca para NULL
  // (profiles.nome é NOT NULL — sem isso a migration quebraria)
  const b = await q(`SELECT nome, telefone FROM public.profiles
                      WHERE id='cccccccc-0000-0000-0000-000000000002'`);
  ok(b[0]?.nome === 'sem.meta', 'conta sem metadata usa o email como nome', b[0]?.nome);
  ok(b[0]?.telefone === null, 'e telefone fica nulo, não string vazia', JSON.stringify(b[0]?.telefone));

  // agora essa conta pode ser promovida — era o que ficava impossível
  await db.query(`UPDATE public.profiles SET papel='profissional'
                   WHERE id='cccccccc-0000-0000-0000-000000000001'`);
  const p = await q(`SELECT papel FROM public.profiles
                      WHERE id='cccccccc-0000-0000-0000-000000000001'`);
  ok(p[0]?.papel === 'profissional', 'e dá para promovê-la a profissional', p[0]?.papel);
}

console.log('\n▶ O cadastro cria o perfil sozinho');
{
  await db.query(`
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('aaaaaaaa-0000-0000-0000-000000000001', 'novo@teste.com',
     '{"nome":"Cliente Novo","telefone":"31999998888"}'::jsonb)`);

  const p = await q(`SELECT nome, telefone, papel, bloqueado FROM public.profiles
                      WHERE id='aaaaaaaa-0000-0000-0000-000000000001'`);

  ok(p[0]?.nome === 'Cliente Novo', 'gatilho copiou o nome do cadastro', p[0]?.nome);
  ok(p[0]?.telefone === '31999998888', 'e o telefone', p[0]?.telefone);
  ok(p[0]?.papel === 'cliente', 'papel começa como cliente', p[0]?.papel);
  ok(p[0]?.bloqueado === false, 'e desbloqueado', String(p[0]?.bloqueado));

  // cadastro sem nome não pode quebrar o gatilho (profiles.nome é NOT NULL)
  await db.query(`
    INSERT INTO auth.users (id, email) VALUES
    ('aaaaaaaa-0000-0000-0000-000000000002', 'semnome@teste.com')`);
  const p2 = await q(`SELECT nome FROM public.profiles
                       WHERE id='aaaaaaaa-0000-0000-0000-000000000002'`);
  ok(p2[0]?.nome === 'Cliente', 'cadastro sem nome não quebra o gatilho', p2[0]?.nome);
}

console.log('\n▶ Apagar um cliente não trava no banco');
{
  // Sem ON DELETE CASCADE em profiles, apagar a conta falha com
  // "violates foreign key constraint" — e quem atende fica sem
  // conseguir remover ninguém pelo painel do Supabase.
  const regras = await q(`
    SELECT c.conrelid::regclass::text AS tabela, c.confdeltype
      FROM pg_constraint c
     WHERE c.contype='f' AND c.confrelid='auth.users'::regclass
       AND c.conrelid IN ('public.profiles'::regclass, 'public.agendamentos'::regclass)`);

  const perfil = regras.find(r => r.tabela.includes('profiles'));
  const agend  = regras.find(r => r.tabela.includes('agendamentos'));
  ok(perfil?.confdeltype === 'c', 'profiles apaga em cascata com a conta', perfil?.confdeltype);
  ok(agend?.confdeltype === 'n',  'agendamentos só perde o vínculo (SET NULL)', agend?.confdeltype);

  // Prova prática: um cliente com agendamento pode ser removido
  await db.query(`
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('dddddddd-0000-0000-0000-000000000001','descartavel@teste.com','{"nome":"Descartável"}'::jsonb)`);
  await db.query(`
    INSERT INTO public.agendamentos (nome, servico, data, horario, duracao_min, user_id)
    VALUES ('Descartável','Corte Masculino','2030-01-15','10:00',30,
            'dddddddd-0000-0000-0000-000000000001')`);

  let erro = null;
  try { await db.query(`DELETE FROM auth.users WHERE id='dddddddd-0000-0000-0000-000000000001'`); }
  catch (e) { erro = e.message; }
  ok(erro === null, 'a conta é apagada sem erro de chave estrangeira', erro?.slice(0, 90));

  const sobrou = await q(`SELECT nome, user_id FROM public.agendamentos WHERE nome='Descartável'`);
  ok(sobrou.length === 1 && sobrou[0].user_id === null,
     'o agendamento fica no histórico, sem vínculo', JSON.stringify(sobrou[0]));

  const perfilSumiu = await q(`SELECT 1 FROM public.profiles WHERE nome='Descartável'`);
  ok(perfilSumiu.length === 0, 'e o perfil some junto com a conta');

  await db.query(`DELETE FROM public.agendamentos WHERE nome='Descartável'`);
}

console.log('\n▶ A agenda já funciona logo após instalar');
{
  // próxima terça, pelo menos 3 dias à frente
  const hoje = new Date(); hoje.setUTCHours(12, 0, 0, 0);
  let d = new Date(hoje); d.setUTCDate(d.getUTCDate() + 3);
  while (d.getUTCDay() !== 2) d.setUTCDate(d.getUTCDate() + 1);
  const terca = d.toISOString().slice(0, 10);

  const slots = await q('SELECT hora::text, livre FROM public.slots_do_dia($1,$2)',
                        [terca, 'Corte Masculino']);
  ok(slots.length > 0 && slots.every(s => s.livre),
     `terça abre com ${slots.length} horários, todos livres`);

  const novo = await q(
    'SELECT * FROM public.criar_agendamento($1,$2,$3,$4,$5,$6,$7)',  // audit:ignore — SELECT * de função que retorna TABLE, não de tabela
    ['aaaaaaaa-0000-0000-0000-000000000001', 'Cliente Novo', '31999998888',
     'Corte Masculino', terca, '10:00', 'site']);
  ok(!!novo[0]?.id, 'agendamento entra sem nenhum ajuste manual');

  let erro = null;
  try {
    await db.query('SELECT public.criar_agendamento($1,$2,$3,$4,$5,$6,$7)',
      ['aaaaaaaa-0000-0000-0000-000000000002', 'Outro', '31900000000',
       'Corte Masculino', terca, '10:00', 'site']);
  } catch (e) { erro = (e.message || '').replace(/^.*?:\s*/, '').trim(); }
  ok(erro === 'SLOT_OCUPADO', 'e o mesmo horário é recusado para outra pessoa', erro ?? 'passou!');
}

console.log('\n▶ Rodar de novo não estraga nada (idempotência)');
{
  await db.exec(sql('000_instalacao.sql'));
  await db.exec(sql('003_agenda_v2.sql'));

  const svc = await q('SELECT count(*)::int n FROM public.servicos');
  ok(svc[0].n === 10, 'serviços não duplicaram', String(svc[0].n));

  const ags = await q(`SELECT count(*)::int n FROM public.agendamentos WHERE status='agendado'`);
  ok(ags[0].n === 1, 'agendamento existente continua lá', String(ags[0].n));
}

console.log(`\n${'═'.repeat(52)}`);
console.log(fail === 0 ? `✅ ${pass} testes passaram` : `❌ ${pass} passaram, ${fail} FALHARAM`);
await db.close();
process.exit(fail === 0 ? 0 : 1);
