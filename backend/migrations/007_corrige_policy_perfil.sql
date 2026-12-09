-- ============================================================
-- Migration 007 — Corrige policy de profiles (vulnerabilidade)
-- Executar no SQL Editor do Supabase Dashboard
-- ============================================================
--
-- O QUE ESTAVA ERRADO
--
-- A policy de UPDATE em profiles era:
--
--   USING      (id = auth.uid())
--   WITH CHECK (id = auth.uid() AND papel = 'cliente' AND NOT bloqueado)
--
-- WITH CHECK valida a linha NOVA. Ou seja, gravar `bloqueado = false`
-- SATISFAZIA a condição — era exatamente a permissão que se queria
-- negar. Um cliente bloqueado por quem atende conseguia se desbloquear
-- com uma chamada PATCH direta ao Supabase usando a anon key, que é
-- pública, e voltava a agendar.
--
-- Confirmado por teste negativo contra o site publicado antes da
-- correção: bloqueado=true → PATCH do próprio cliente → bloqueado=false
-- → agendamento aceito.
--
-- A parte de `papel` funcionava: autopromoção a profissional era barrada,
-- porque exigia que o valor NOVO fosse 'cliente'.
--
-- O CONSERTO
--
-- Não é ajustar a condição — é remover o acesso. O navegador nunca lê
-- nem escreve em profiles: ele só fala com o Worker, que usa
-- service_role. Conferido: nenhuma referência a profiles em public/js.
--
-- Sem policy, anon e authenticated não fazem nada na tabela. Se um dia
-- existir tela de "editar meu perfil", ela passa por rota do Worker,
-- com allowlist de campos — nunca por PATCH direto.
-- ============================================================

DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
DROP POLICY IF EXISTS "profiles_select_own" ON public.profiles;

-- Garante que a tabela está com RLS ligado (sem policy = nega tudo)
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;


-- ── Confere ──
DO $$
DECLARE
  n int;
  abertas text;
BEGIN
  SELECT count(*) INTO n FROM pg_policy
   WHERE polrelid = 'public.profiles'::regclass;

  IF n > 0 THEN
    RAISE WARNING 'profiles ainda tem % policy(ies) — esperado 0.', n;
  ELSE
    RAISE NOTICE 'OK: profiles sem policy. Só o Worker (service_role) acessa.';
  END IF;

  SELECT string_agg(c.relname, ', ') INTO abertas
    FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
   WHERE ns.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity;

  IF abertas IS NOT NULL THEN
    RAISE WARNING 'Tabelas sem RLS: %', abertas;
  ELSE
    RAISE NOTICE 'OK: RLS ligado em todas as tabelas do schema public.';
  END IF;
END $$;
