-- ============================================================
-- Migration 006 — Dia encerrado ≠ dia lotado, e 1 agendamento por conta
-- Executar no SQL Editor do Supabase Dashboard
-- ============================================================
--
-- DUAS CORREÇÕES
--
-- 1. O calendário pintava de VERMELHO ("lotado") o dia de hoje depois
--    do horário de fechamento. Quem abrisse o site às 21h de terça via
--    a terça em vermelho, como se estivesse cheia — quando na verdade
--    ela só tinha acabado.
--
--    resumo_do_mes() devolvia apenas `livres` e `total`. Um dia com
--    total > 0 e livres = 0 era indistinguível entre "encheu" e
--    "passou da hora". Agora devolve `encerrado`, que separa os dois.
--
-- 2. O limite de agendamentos em aberto por conta era 2. A regra do
--    negócio é UM: mensalista tem horário fixo cadastrado pelo
--    quem atende, não agenda pelo site.
-- ============================================================


-- ============================================================
-- PARTE 1 — Um agendamento em aberto por conta
-- ============================================================

-- Só na PRIMEIRA vez: depois disso o limite é de quem atende, que pode ter
-- subido para 3 em Ajustes. Colar este arquivo de novo não pode voltar
-- o valor para 1 por baixo dele. O sinal de "primeira vez" é o padrão
-- da coluna, que esta mesma migration troca logo em seguida.
DO $$
BEGIN
  IF (SELECT column_default FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'agenda_config'
         AND column_name = 'max_ativos') IS DISTINCT FROM '1' THEN
    UPDATE public.agenda_config SET max_ativos = 1 WHERE id = 1 AND max_ativos <> 1;
  END IF;
END $$;

ALTER TABLE public.agenda_config ALTER COLUMN max_ativos SET DEFAULT 1;

-- Quem atende pode mudar isso em Ajustes se algum dia quiser afrouxar.


-- ============================================================
-- PARTE 2 — resumo_do_mes distingue encerrado de lotado
-- ============================================================

DROP FUNCTION IF EXISTS public.resumo_do_mes(int, int, text);

CREATE OR REPLACE FUNCTION public.resumo_do_mes(
  p_ano int, p_mes int, p_servico text DEFAULT NULL
)
RETURNS TABLE (data date, aberto boolean, livres int, total int, encerrado boolean)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_inicio date := make_date(p_ano, p_mes, 1);
  v_fim    date := (make_date(p_ano, p_mes, 1) + interval '1 month' - interval '1 day')::date;
  d        date;
  v_passados int;
BEGIN
  FOR d IN SELECT gs::date FROM generate_series(v_inicio, v_fim, interval '1 day') gs LOOP
    SELECT count(*) FILTER (WHERE s.livre)::int,
           count(*)::int,
           count(*) FILTER (WHERE s.motivo = 'passado')::int
      INTO livres, total, v_passados
      FROM public.slots_do_dia(d, p_servico) s;

    data   := d;
    aberto := total > 0;              -- sem grade = dia fechado

    -- Dia cuja grade inteira já passou: para o cliente é igual a um
    -- dia fechado, e não a um dia disputado.
    encerrado := total > 0 AND v_passados = total;

    RETURN NEXT;
  END LOOP;
END $$;


-- ============================================================
-- CONFERE
-- ============================================================

DO $$
DECLARE
  v_max int;
BEGIN
  SELECT max_ativos INTO v_max FROM public.agenda_config WHERE id = 1;
  RAISE NOTICE 'max_ativos agora: %', v_max;
  RAISE NOTICE 'resumo_do_mes recriada com a coluna `encerrado`.';
END $$;
