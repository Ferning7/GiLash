-- 016: sinal por Pix e confirmação manual.
--
-- Regra da Giovanna: o horário marcado pelo site só vale depois que a
-- cliente manda no WhatsApp a ficha de anamnese e o comprovante do sinal
-- por Pix. Até ela conferir, o horário fica reservado e "aguardando
-- sinal". Encaixe feito pelo gerenciador já nasce confirmado.
--
-- A ficha em si NÃO é guardada aqui: tem dado de saúde (LGPD, dado
-- sensível). Ela vai como texto no WhatsApp.

-- Quem já estava marcado antes desta regra conta como confirmado.
ALTER TABLE public.agendamentos
  ADD COLUMN IF NOT EXISTS sinal_confirmado boolean NOT NULL DEFAULT true;
ALTER TABLE public.agendamentos ALTER COLUMN sinal_confirmado SET DEFAULT false;

CREATE OR REPLACE FUNCTION public.agendamento_sinal_inicial()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.sinal_confirmado := (NEW.origem IS DISTINCT FROM 'site');
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS agendamento_sinal_inicial ON public.agendamentos;
CREATE TRIGGER agendamento_sinal_inicial
  BEFORE INSERT ON public.agendamentos
  FOR EACH ROW EXECUTE FUNCTION public.agendamento_sinal_inicial();

-- Funções novas nascem fechadas (ver 011). O gatilho dispara mesmo assim.
REVOKE EXECUTE ON FUNCTION public.agendamento_sinal_inicial() FROM PUBLIC;
DO $$
DECLARE papel text;
BEGIN
  FOREACH papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = papel) THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION public.agendamento_sinal_inicial() FROM %I', papel);
    END IF;
  END LOOP;
END $$;

ALTER TABLE public.agenda_config
  ADD COLUMN IF NOT EXISTS pix_chave text
    CHECK (pix_chave IS NULL OR char_length(pix_chave) <= 140),
  ADD COLUMN IF NOT EXISTS sinal_valor numeric(8,2)
    CHECK (sinal_valor IS NULL OR sinal_valor >= 0);
