-- ============================================================
-- Migration 013 — Vocabulário da Giovanna Lash
-- Executar no SQL Editor do Supabase Dashboard, DEPOIS da 012
-- ============================================================
--
-- O sistema nasceu numa barbearia, e três nomes do banco carregavam
-- isso. As migrations anteriores já foram reescritas com os nomes
-- novos, então num banco criado do zero esta aqui não muda nada.
-- Ela existe para o banco que rodou as versões antigas:
--
--   papel 'barbeiro'                     → 'profissional'
--   agenda_config.whatsapp_barbeiro      → whatsapp_profissional
--   função mes_do_barbeiro(int, int)     → mes_do_profissional
--
-- O Worker já fala com os nomes novos. Até esta migration rodar,
-- o gerenciador não abre num banco antigo.
--
-- É seguro rodar mais de uma vez.
-- ============================================================

BEGIN;

-- ── Papel ─────────────────────────────────────────────────────
-- A constraint sai antes do UPDATE: com ela no lugar, 'profissional'
-- seria recusado.
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_papel_check;

UPDATE public.profiles SET papel = 'profissional' WHERE papel = 'barbeiro';

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_papel_check CHECK (papel IN ('cliente', 'profissional'));


-- ── WhatsApp de quem atende ──────────────────────────────────
-- Se as duas colunas existirem (003 nova colada por cima de um banco
-- antigo não cria a coluna, mas por garantia), o número antigo só
-- preenche a nova quando ela estiver vazia.
DO $$
DECLARE
  tem_antiga boolean;
  tem_nova   boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'agenda_config'
                    AND column_name = 'whatsapp_barbeiro')     INTO tem_antiga;
  SELECT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'agenda_config'
                    AND column_name = 'whatsapp_profissional') INTO tem_nova;

  IF tem_antiga AND tem_nova THEN
    UPDATE public.agenda_config
       SET whatsapp_profissional = COALESCE(whatsapp_profissional, whatsapp_barbeiro);
    ALTER TABLE public.agenda_config DROP COLUMN whatsapp_barbeiro;
  ELSIF tem_antiga THEN
    ALTER TABLE public.agenda_config RENAME COLUMN whatsapp_barbeiro TO whatsapp_profissional;
  END IF;
END $$;


-- ── Calendário do mês no gerenciador ─────────────────────────
-- RENAME preserva corpo e privilégios (fechada para anon e
-- authenticated desde a 011). Se a 012 nova já criou a função com o
-- nome novo, a antiga só sobra e sai.
DO $$
BEGIN
  IF to_regprocedure('public.mes_do_barbeiro(int, int)') IS NOT NULL THEN
    IF to_regprocedure('public.mes_do_profissional(int, int)') IS NOT NULL THEN
      DROP FUNCTION public.mes_do_barbeiro(int, int);
    ELSE
      ALTER FUNCTION public.mes_do_barbeiro(int, int) RENAME TO mes_do_profissional;
    END IF;
  END IF;
END $$;

COMMIT;

DO $$
BEGIN
  RAISE NOTICE '013 aplicada: papel profissional, whatsapp_profissional e mes_do_profissional.';
END $$;
