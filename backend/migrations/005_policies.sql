-- ============================================================
-- Migration 005 — Normaliza as policies de RLS
-- Executar no SQL Editor do Supabase Dashboard
-- ============================================================
--
-- A 004 ligou o RLS em todas as tabelas, mas `agendamentos` continuou
-- legível pela anon key. Ligar RLS não basta: se existir uma POLICY
-- permissiva, ela continua liberando. É o caso de templates do painel
-- do Supabase como "Enable read access for all users", que criam
-- USING (true) — na prática, acesso público.
--
-- REGRA DESTE SISTEMA: o navegador NUNCA lê tabela direto. Ele só
-- conversa com o Worker, e o Worker usa service_role, que ignora RLS.
-- Então a resposta certa é: nenhuma policy, em nenhuma tabela.
--
-- A única exceção é profiles, porque o cadastro precisa que a pessoa
-- leia e ajuste o próprio perfil pela anon key.
--
-- Seguro rodar mais de uma vez.
-- ============================================================


-- ============================================================
-- PARTE 1 — Mostra o que existe hoje, antes de mexer
-- ============================================================

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT n.nspname AS schema, c.relname AS tabela, p.polname AS policy,
           pg_get_expr(p.polqual, p.polrelid) AS condicao,
           array_to_string(p.polroles::regrole[], ',') AS papeis
      FROM pg_policy p
      JOIN pg_class c ON c.oid = p.polrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
     ORDER BY c.relname, p.polname
  LOOP
    RAISE NOTICE 'existente: %.% -> "%" para [%] com condição: %',
      r.schema, r.tabela, r.policy, r.papeis, coalesce(r.condicao, '(sem condição)');
  END LOOP;
END $$;


-- ============================================================
-- PARTE 2 — Remove TODAS as policies do schema public
-- ============================================================
-- Varre pg_policy em vez de listar nomes: policy criada pelo painel
-- tem nome imprevisível, e um DROP POLICY IF EXISTS com nome chutado
-- não pega. Foi exatamente o que deixou agendamentos aberta.

DO $$
DECLARE
  r record;
  n int := 0;
BEGIN
  FOR r IN
    SELECT c.oid::regclass AS tabela, p.polname
      FROM pg_policy p
      JOIN pg_class c ON c.oid = p.polrelid
      JOIN pg_namespace ns ON ns.oid = c.relnamespace
     WHERE ns.nspname = 'public'
  LOOP
    EXECUTE format('DROP POLICY %I ON %s', r.polname, r.tabela);
    RAISE NOTICE 'removida: % em %', r.polname, r.tabela;
    n := n + 1;
  END LOOP;

  RAISE NOTICE '% policy(ies) removida(s).', n;
END $$;


-- ============================================================
-- PARTE 3 — Nenhuma policy: só o Worker acessa
-- ============================================================
-- Uma versão anterior recriava aqui duas policies em profiles, com a
-- intenção de deixar o cliente ler e editar o próprio perfil. Era erro:
--
--   WITH CHECK (... AND NOT bloqueado)
--
-- WITH CHECK valida a linha NOVA, então gravar bloqueado = false
-- SATISFAZIA a condição. Um cliente bloqueado se desbloqueava sozinho
-- com um PATCH direto usando a anon key, que é pública. Ver a
-- migration 007, que removeu as duas.
--
-- O navegador não precisa de acesso a tabela nenhuma: ele só fala com o
-- Worker, que usa service_role. Sem policy, anon e authenticated não
-- leem nem escrevem nada — que é o padrão correto aqui.


-- ============================================================
-- PARTE 4 — Garante o RLS ligado (a 004 já fez; reforço)
-- ============================================================

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.oid::regclass AS tabela
      FROM pg_class c
      JOIN pg_namespace ns ON ns.oid = c.relnamespace
     WHERE ns.nspname='public' AND c.relkind='r' AND NOT c.relrowsecurity
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', r.tabela);
    RAISE NOTICE 'RLS ligado em %', r.tabela;
  END LOOP;
END $$;


-- ============================================================
-- PARTE 5 — Confere o resultado
-- ============================================================

DO $$
DECLARE
  sobrando text;
  abertas  text;
BEGIN
  SELECT string_agg(format('%s.%s', c.relname, p.polname), ', ')
    INTO sobrando
    FROM pg_policy p
    JOIN pg_class c ON c.oid = p.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname='public' AND c.relname <> 'profiles';

  IF sobrando IS NOT NULL THEN
    RAISE WARNING 'Ainda há policy fora de profiles: %', sobrando;
  ELSE
    RAISE NOTICE 'OK: só profiles tem policy.';
  END IF;

  SELECT string_agg(c.relname, ', ') INTO abertas
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname='public' AND c.relkind='r' AND NOT c.relrowsecurity;

  IF abertas IS NOT NULL THEN
    RAISE WARNING 'Ainda sem RLS: %', abertas;
  ELSE
    RAISE NOTICE 'OK: RLS ligado em todas as tabelas.';
  END IF;
END $$;
