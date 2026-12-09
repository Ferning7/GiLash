-- ============================================================
-- Migration 004 — Fecha o RLS e remove o que saiu de escopo
-- Executar no SQL Editor do Supabase Dashboard
-- ============================================================
--
-- DUAS COISAS, e a primeira é urgente.
--
-- 1. RLS. A tabela `agendamentos` estava SEM row level security, e a
--    anon key é pública por design — ela vai no código da página, ao
--    alcance de qualquer visitante. Na prática, nome, telefone,
--    serviço e horário de todo cliente eram legíveis por qualquer um
--    que abrisse o site e copiasse a chave.
--
--    Conferido assim: com a anon key, `servicos` (10 linhas) devolvia
--    0 — RLS funcionando. `agendamentos` devolvia as 2 linhas reais.
--
--    Ninguém precisa de acesso direto às tabelas: o navegador só fala
--    com o Worker, e o Worker usa service_role, que ignora RLS. Então
--    o padrão correto aqui é negar tudo.
--
-- 2. Limpeza. Tabelas do Stripe e do antigo TABLE_PREFIX, mais a view
--    horarios_ocupados do sistema antigo. Todas vazias.
--
-- Seguro rodar mais de uma vez.
-- ============================================================


-- ============================================================
-- PARTE 1 — RLS em tudo que restar no schema public
-- ============================================================
-- Percorre as tabelas em vez de listá-las: tabela nova que apareça
-- depois entra automaticamente, sem depender de alguém lembrar.

DO $$
DECLARE
  r record;
  n int := 0;
BEGIN
  FOR r IN
    SELECT c.oid::regclass AS tabela
      FROM pg_class c
      JOIN pg_namespace ns ON ns.oid = c.relnamespace
     WHERE ns.nspname = 'public'
       AND c.relkind = 'r'          -- só tabelas comuns
       AND NOT c.relrowsecurity     -- só as que ainda estão abertas
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', r.tabela);
    RAISE NOTICE 'RLS ligado em %', r.tabela;
    n := n + 1;
  END LOOP;

  IF n = 0 THEN
    RAISE NOTICE 'RLS já estava ligado em todas as tabelas.';
  END IF;
END $$;

-- Sem POLICY nenhuma, anon e authenticated não leem nada. A única
-- exceção continua sendo profiles, que a 003 abre para o próprio dono
-- (usado no cadastro).


-- ============================================================
-- PARTE 2 — Remove o que não é mais usado
-- ============================================================
-- Só apaga tabela vazia. Se alguma tiver dado, o bloco avisa e deixa
-- quieto — apagar dado de quem atende por engano não é reversível.

-- View do sistema antigo: expunha data/horário sem passar por RLS.
-- Quem informa disponibilidade hoje é slots_do_dia().
DROP VIEW IF EXISTS public.horarios_ocupados;

DO $$
DECLARE
  t text;
  n bigint;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    -- assinaturas: Stripe saiu de escopo
    'assinantes',
    -- substituída por agenda_excecoes na migration 003
    'dias_bloqueados',
    -- ambiente de teste antigo por prefixo; hoje o isolamento é por
    -- schema (DB_SCHEMA), porque prefixo não alcança nome de tabela
    -- dentro de função SQL
    'test_agendamentos', 'test_profiles', 'test_assinantes', 'test_dias_bloqueados'
  ]
  LOOP
    IF to_regclass('public.' || t) IS NULL THEN
      CONTINUE;
    END IF;

    EXECUTE format('SELECT count(*) FROM public.%I', t) INTO n;

    IF n > 0 THEN
      RAISE WARNING 'public.% tem % linha(s) — NÃO foi apagada. Confira antes de remover na mão.', t, n;
    ELSE
      EXECUTE format('DROP TABLE public.%I CASCADE', t);
      RAISE NOTICE 'public.% removida (estava vazia).', t;
    END IF;
  END LOOP;
END $$;


-- ============================================================
-- PARTE 3 — Confere o resultado
-- ============================================================

DO $$
DECLARE
  abertas text;
BEGIN
  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO abertas
    FROM pg_class c
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
   WHERE ns.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity;

  IF abertas IS NULL THEN
    RAISE NOTICE 'OK: nenhuma tabela do schema public está sem RLS.';
  ELSE
    RAISE WARNING 'Ainda sem RLS: %', abertas;
  END IF;
END $$;
