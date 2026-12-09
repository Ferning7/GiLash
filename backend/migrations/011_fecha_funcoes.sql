-- ============================================================
-- Migration 011 — Funções do schema public deixam de ser públicas
-- Executar no SQL Editor do Supabase Dashboard
-- ============================================================
--
-- O FURO
--
-- O Supabase publica toda função do schema public em
-- POST /rest/v1/rpc/<nome>, e o Postgres dá EXECUTE de toda função
-- nova a PUBLIC por padrão. Nenhuma migration revogava isso.
--
-- A anon key é pública — o próprio /api/config entrega. Então qualquer
-- pessoa podia chamar criar_agendamento direto, sem passar pelo Worker,
-- e como ela era SECURITY DEFINER rodava com permissão total, por cima
-- do RLS. Passando p_origem = 'admin', caíam todas as travas do
-- cliente: login, antecedência mínima, limite de 60 dias e limite de
-- 1 agendamento. Umas mil requisições lotavam dois meses de agenda com
-- nomes falsos, sem quem atende receber aviso nenhum.
--
-- remarcar_agendamento, também DEFINER, movia o agendamento de
-- qualquer pessoa cujo id fosse conhecido.
--
-- A CORREÇÃO, EM DUAS CAMADAS
--
-- 1. Ninguém além do Worker executa função nenhuma. O Worker usa a
--    service_role; anon e authenticated perdem o EXECUTE de tudo, e o
--    padrão para funções FUTURAS também muda — senão a próxima
--    migration que fizer DROP + CREATE reabriria a porta sozinha.
--
-- 2. criar_agendamento e remarcar_agendamento viram SECURITY INVOKER.
--    A service_role já ignora RLS por natureza, então para o Worker
--    nada muda. Mas se algum dia uma permissão voltar por engano, a
--    função passa a esbarrar no RLS (ligado, sem nenhuma policy) em
--    vez de passar por cima dele.
--
-- handle_new_user CONTINUA SECURITY DEFINER: é o gatilho que cria o
-- perfil quando o Auth do Supabase grava em auth.users, com o papel
-- dele, que não tem acesso a public.profiles. Gatilho não confere
-- EXECUTE na hora de disparar — o cadastro segue funcionando, e o
-- teste backend/tests/privilegios.test.mjs prova isso.
--
-- É seguro rodar mais de uma vez.
-- ============================================================


-- ── 1. Duas funções deixam de passar por cima do RLS ──────────
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN ('criar_agendamento', 'remarcar_agendamento')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SECURITY INVOKER', f);
  END LOOP;
END $$;


-- ── 2. Ninguém além do Worker executa função do public ────────
-- REVOKE de quem não existe é erro, e o teste local não tem os papéis
-- do Supabase — daí o DO com a checagem.
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;

DO $$
DECLARE
  papel text;
BEGIN
  FOREACH papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = papel) THEN
      EXECUTE format('REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM %I', papel);
      -- O Supabase concede EXECUTE a esses dois em toda função nova do
      -- public. Sem desfazer o padrão, cada CREATE FUNCTION futuro
      -- reabriria a porta.
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM %I', papel);
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role';
  END IF;
END $$;

-- O EXECUTE de PUBLIC em funções novas vem de um padrão GLOBAL, que um
-- "IN SCHEMA" não consegue tirar. Vale para funções criadas daqui em
-- diante por quem roda o SQL Editor (postgres) — as funções internas
-- do Supabase são de outro dono e não são afetadas.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;


-- ── Confere ──────────────────────────────────────────────────
DO $$
DECLARE
  v_abertas  int := 0;
  v_definer  text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    SELECT count(*) INTO v_abertas
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND (has_function_privilege('anon', p.oid, 'EXECUTE')
         OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  END IF;

  SELECT string_agg(p.proname, ', ') INTO v_definer
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.prosecdef AND p.proname <> 'handle_new_user';

  RAISE NOTICE 'Funções do public executáveis por anon/authenticated: % (esperado: 0)', v_abertas;
  RAISE NOTICE 'SECURITY DEFINER além de handle_new_user: % (esperado: nenhuma)',
               COALESCE(v_definer, 'nenhuma');
END $$;
