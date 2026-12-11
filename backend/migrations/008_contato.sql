-- ============================================================
-- Migration 008 — Dados de contato da Giovanna Lash
-- Executar no SQL Editor do Supabase Dashboard
-- ============================================================
--
-- Endereço e Instagram para o rodapé das telas do cliente.
--
-- Vão para agenda_config, editáveis em Ajustes, e não cravados no HTML:
-- se a Giovanna Lash mudar de sala ou trocar o @, quem atende resolve sozinho
-- — mesmo princípio dos serviços e do horário.
-- ============================================================

-- Semente com o que já está publicado na vitrine — só quando as colunas
-- acabam de nascer. "Preencher se estiver vazio" não bastava: se o
-- quem atende apagou o Instagram de propósito, colar este arquivo de novo
-- trazia o @ de volta para o rodapé.
DO $$
DECLARE
  v_nova boolean;
BEGIN
  v_nova := NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'agenda_config'
       AND column_name = 'endereco');

  ALTER TABLE public.agenda_config
    ADD COLUMN IF NOT EXISTS endereco  text,
    ADD COLUMN IF NOT EXISTS instagram text,   -- só o @, sem a URL
    ADD COLUMN IF NOT EXISTS maps_url  text;   -- link do Google Maps (opcional)

  IF v_nova THEN
    UPDATE public.agenda_config
       SET endereco  = NULL,
           instagram = NULL
     WHERE id = 1;
  END IF;
END $$;


-- ── Confere ──
DO $$
DECLARE c public.agenda_config%ROWTYPE;
BEGIN
  SELECT * INTO c FROM public.agenda_config WHERE id = 1;
  RAISE NOTICE 'endereço: %', COALESCE(c.endereco, '(vazio)');
  RAISE NOTICE 'instagram: %', COALESCE('@' || c.instagram, '(vazio)');
END $$;
