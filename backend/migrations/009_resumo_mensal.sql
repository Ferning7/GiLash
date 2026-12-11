-- ============================================================
-- Migration 009 — Resumo mensal para o gerenciador
-- Executar no SQL Editor do Supabase Dashboard
-- ============================================================
--
-- Números do mês numa chamada só, para quem atende ter noção de
-- movimento sem abrir planilha nenhuma.
--
-- DUAS RESSALVAS QUE O NÚMERO SOZINHO ESCONDE
--
-- 1. FATURAMENTO É ESTIMADO. O agendamento não guarda o preço da época,
--    então o cálculo usa o preço de HOJE. Se quem atende reajustar, meses
--    passados mudam de valor retroativamente. Guardar o preço no
--    agendamento resolveria — é mudança de schema, fica para quando o
--    número precisar valer para contabilidade.
--
-- 2. "A partir de R$ 60" NÃO É SOMÁVEL. Selagem e Tintura têm preço a
--    combinar. Em vez de chutar, eles saem da soma e são contados à
--    parte, para a tela poder dizer "+2 a combinar" em vez de mentir.
-- ============================================================

CREATE OR REPLACE FUNCTION public.resumo_mensal(p_ano int, p_mes int)
RETURNS TABLE (
  atendidos     int,      -- status concluido
  agendados     int,      -- ainda por vir
  cancelados    int,
  clientes      int,      -- pessoas distintas
  novos         int,      -- primeira vez na Giovanna Lash
  servico_top   text,
  servico_top_n int,
  hora_top      text,
  faturamento   numeric,  -- só serviços de preço fixo
  sem_preco     int       -- atendidos com preço "a combinar"
)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_inicio date := make_date(p_ano, p_mes, 1);
  v_fim    date := (make_date(p_ano, p_mes, 1) + interval '1 month' - interval '1 day')::date;
BEGIN
  -- Chave de identidade: conta quando existe; senão telefone; senão nome.
  -- Encaixe manual de quem atende não tem user_id, e ignorá-lo faria o
  -- número de clientes ficar menor que a realidade.
  WITH doMes AS (
    SELECT a.*,
           COALESCE(a.user_id::text, NULLIF(btrim(a.telefone), ''), a.nome) AS quem
      FROM public.agendamentos a
     WHERE a.data BETWEEN v_inicio AND v_fim
  ),
  primeira AS (
    -- primeira vez de cada pessoa, olhando o histórico inteiro
    SELECT COALESCE(user_id::text, NULLIF(btrim(telefone), ''), nome) AS quem,
           min(data) AS estreia
      FROM public.agendamentos
     WHERE status <> 'cancelado'
     GROUP BY 1
  )
  SELECT
    count(*) FILTER (WHERE d.status = 'concluido')::int,
    count(*) FILTER (WHERE d.status = 'agendado')::int,
    count(*) FILTER (WHERE d.status = 'cancelado')::int,
    count(DISTINCT d.quem) FILTER (WHERE d.status <> 'cancelado')::int,
    count(DISTINCT d.quem) FILTER (
      WHERE d.status <> 'cancelado'
        AND EXISTS (SELECT 1 FROM primeira p
                     WHERE p.quem = d.quem AND p.estreia BETWEEN v_inicio AND v_fim)
    )::int
    INTO atendidos, agendados, cancelados, clientes, novos
  FROM doMes d;

  -- Serviço mais pedido (ignora cancelado: não houve atendimento)
  SELECT a.servico, count(*)::int INTO servico_top, servico_top_n
    FROM public.agendamentos a
   WHERE a.data BETWEEN v_inicio AND v_fim AND a.status <> 'cancelado'
   GROUP BY a.servico
   ORDER BY count(*) DESC, a.servico
   LIMIT 1;

  -- Faixa de horário mais movimentada
  SELECT to_char(a.horario, 'HH24:00') INTO hora_top
    FROM public.agendamentos a
   WHERE a.data BETWEEN v_inicio AND v_fim AND a.status <> 'cancelado'
   GROUP BY 1
   ORDER BY count(*) DESC, 1
   LIMIT 1;

  -- Faturamento: só preço fixo. "A partir de ..." vai para sem_preco.
  SELECT
    COALESCE(sum(
      CASE WHEN s.preco_str ILIKE 'a partir%' THEN 0
           ELSE COALESCE(NULLIF(regexp_replace(s.preco_str, '[^0-9]', '', 'g'), '')::numeric, 0)
      END), 0),
    count(*) FILTER (WHERE s.preco_str ILIKE 'a partir%' OR s.preco_str IS NULL)::int
    INTO faturamento, sem_preco
    FROM public.agendamentos a
    LEFT JOIN public.servicos s ON s.nome = a.servico
   WHERE a.data BETWEEN v_inicio AND v_fim AND a.status = 'concluido';

  RETURN NEXT;
END $$;


-- ── Confere com o mês corrente ──
DO $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM public.resumo_mensal(
    EXTRACT(YEAR  FROM (now() AT TIME ZONE 'America/Sao_Paulo'))::int,
    EXTRACT(MONTH FROM (now() AT TIME ZONE 'America/Sao_Paulo'))::int);
  RAISE NOTICE 'mês atual: % atendido(s), % agendado(s), % cancelado(s), % cliente(s), R$ %',
    r.atendidos, r.agendados, r.cancelados, r.clientes, r.faturamento;
END $$;
