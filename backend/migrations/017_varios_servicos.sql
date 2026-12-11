-- ============================================================
-- Migration 017 — Mais de um serviço no mesmo horário
-- Executar no SQL Editor do Supabase Dashboard, DEPOIS da 016
-- ============================================================
--
-- A cliente pode marcar, por exemplo, cílios e sobrancelha juntos. O
-- agendamento continua sendo UM só, com o nome dos serviços unidos por
-- " + " (ex.: "Volume Brasileiro + Design de Sobrancelhas") e a duração
-- somada. Assim o limite de um horário por cliente, os lembretes e a
-- agenda seguem iguais.
--
-- O que muda: onde as funções liam a duração de UM serviço pelo nome,
-- passam a usar duracao_servicos(), que aceita de 1 a 3 serviços
-- diferentes, todos ativos. O faturamento do mês soma o preço de cada
-- parte com preco_servicos().
--
-- As funções abaixo são cópias das versões vigentes (slots_do_dia e
-- criar_agendamento da 014; remarcar_agendamento e resumo_mensal da
-- 012) trocando só essas linhas.
--
-- É seguro rodar mais de uma vez.
-- ============================================================

-- Partes de um nome combinado, na ordem em que foram escolhidas
CREATE OR REPLACE FUNCTION public.partes_servico(p text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT array_agg(btrim(x) ORDER BY n)
    FROM unnest(string_to_array(p, ' + ')) WITH ORDINALITY AS u(x, n)
$$;

-- Duração somada; NULL se algo estiver errado (vazio, mais de 3,
-- repetido, inexistente ou inativo)
CREATE OR REPLACE FUNCTION public.duracao_servicos(p text)
RETURNS int LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE
  v_partes text[] := public.partes_servico(p);
  v_qtd    int;
  v_total  int;
BEGIN
  IF v_partes IS NULL OR cardinality(v_partes) NOT BETWEEN 1 AND 3 THEN RETURN NULL; END IF;
  IF (SELECT count(DISTINCT x) FROM unnest(v_partes) x) <> cardinality(v_partes) THEN RETURN NULL; END IF;

  SELECT count(*), sum(s.duracao_min) INTO v_qtd, v_total
    FROM public.servicos s WHERE s.nome = ANY (v_partes) AND s.ativo;

  IF v_qtd <> cardinality(v_partes) THEN RETURN NULL; END IF;
  RETURN v_total;
END $$;

-- Preço somado de um agendamento (ativo ou não: vale para o histórico);
-- NULL se alguma parte não tiver preço legível
CREATE OR REPLACE FUNCTION public.preco_servicos(p text)
RETURNS numeric LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE
  v_partes text[] := public.partes_servico(p);
  v_qtd    int;
  v_total  numeric;
BEGIN
  IF v_partes IS NULL THEN RETURN NULL; END IF;
  SELECT count(public.preco_numerico(s.preco_str)), sum(public.preco_numerico(s.preco_str))
    INTO v_qtd, v_total
    FROM public.servicos s WHERE s.nome = ANY (v_partes);
  IF v_qtd <> cardinality(v_partes) THEN RETURN NULL; END IF;
  RETURN v_total;
END $$;


-- ── slots_do_dia (da 014) ──
CREATE OR REPLACE FUNCTION public.slots_do_dia(p_data date, p_servico text DEFAULT NULL)
RETURNS TABLE (hora time, livre boolean, motivo text)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_abre  time;
  v_fecha time;
  v_dur   int;
  v_cfg   public.agenda_config%ROWTYPE;
  v_agora timestamp;
  v_folga interval;
BEGIN
  SELECT * INTO v_cfg FROM public.agenda_config WHERE id = 1;
  v_folga := make_interval(mins => COALESCE(v_cfg.intervalo_min, 0));

  SELECT j.abre, j.fecha INTO v_abre, v_fecha FROM public.janela_do_dia(p_data) j;
  IF v_abre IS NULL THEN RETURN; END IF;   -- dia fechado: nenhum slot

  IF p_servico IS NULL THEN
    v_dur := v_cfg.slot_min;
  ELSE
    v_dur := public.duracao_servicos(p_servico);
    IF v_dur IS NULL THEN RETURN; END IF;  -- serviço inexistente/inativo
  END IF;

  v_agora := now() AT TIME ZONE 'America/Sao_Paulo';

  RETURN QUERY
  WITH grade AS (
    SELECT gs::time AS h,
           gs       AS inicio,
           gs + make_interval(mins => v_dur) AS fim
      FROM generate_series(
             p_data + v_abre,
             (p_data + v_fecha) - make_interval(mins => v_dur),
             make_interval(mins => v_cfg.slot_min)
           ) AS gs
  )
  SELECT g.h,
         NOT (passou OR bloqueado OR ocupado),
         CASE WHEN passou    THEN 'passado'
              WHEN bloqueado THEN 'bloqueado'
              WHEN ocupado   THEN 'ocupado'
              ELSE NULL END
    FROM grade g
    CROSS JOIN LATERAL (
      SELECT
        g.inicio < v_agora + make_interval(mins => v_cfg.antecedencia_min) AS passou,
        EXISTS (
          SELECT 1 FROM public.bloqueios_do_dia(p_data) b
           WHERE tsrange(p_data + b.hora_inicio, p_data + b.hora_fim, '[)')
                 && tsrange(g.inicio, g.fim, '[)')
        ) AS bloqueado,
        EXISTS (
          SELECT 1 FROM public.agendamentos a
           WHERE a.data = p_data
             AND a.status <> 'cancelado'
             AND a.periodo && tsrange(g.inicio - v_folga, g.fim + v_folga, '[)')
        ) AS ocupado
    ) f
   ORDER BY g.h;
END $$;


-- ── criar_agendamento (da 014) ──
CREATE OR REPLACE FUNCTION public.criar_agendamento(
  p_user_id    uuid,
  p_nome       text,
  p_telefone   text,
  p_servico    text,
  p_data       date,
  p_horario    time,
  p_origem     text DEFAULT 'site',
  p_observacao text DEFAULT NULL
)
RETURNS public.agendamentos
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  v_cfg    public.agenda_config%ROWTYPE;
  v_dur    int;
  v_abre   time;
  v_fecha  time;
  v_inicio timestamp;
  v_fim    timestamp;
  v_agora  timestamp;
  v_folga  interval;
  v_novo   public.agendamentos;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(public.chave_trava_agenda());

  IF p_origem <> 'admin' AND p_user_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('cliente:' || p_user_id::text));
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(p_data::text));

  SELECT * INTO v_cfg FROM public.agenda_config WHERE id = 1;
  v_agora := now() AT TIME ZONE 'America/Sao_Paulo';
  v_folga := make_interval(mins => COALESCE(v_cfg.intervalo_min, 0));

  IF coalesce(btrim(p_nome), '') = '' THEN RAISE EXCEPTION 'NOME_OBRIGATORIO'; END IF;

  IF p_user_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.profiles WHERE id = p_user_id AND bloqueado)
  THEN
    RAISE EXCEPTION 'CLIENTE_BLOQUEADO';
  END IF;

  v_dur := public.duracao_servicos(p_servico);
  IF v_dur IS NULL THEN RAISE EXCEPTION 'SERVICO_INVALIDO'; END IF;

  v_inicio := p_data + p_horario;
  v_fim    := v_inicio + make_interval(mins => v_dur);

  IF p_origem <> 'admin' THEN
    IF v_inicio < v_agora + make_interval(mins => v_cfg.antecedencia_min) THEN
      RAISE EXCEPTION 'MUITO_EM_CIMA';
    END IF;

    IF p_data > (v_agora::date + v_cfg.dias_futuros_max) THEN
      RAISE EXCEPTION 'MUITO_LONGE';
    END IF;

    IF p_user_id IS NULL THEN
      RAISE EXCEPTION 'LOGIN_OBRIGATORIO';
    END IF;

    IF (SELECT count(*) FROM public.agendamentos
         WHERE user_id = p_user_id
           AND status = 'agendado'
           AND (data + horario) >= v_agora) >= v_cfg.max_ativos
    THEN
      RAISE EXCEPTION 'LIMITE_ATINGIDO';
    END IF;
  END IF;

  SELECT j.abre, j.fecha INTO v_abre, v_fecha FROM public.janela_do_dia(p_data) j;
  IF v_abre IS NULL THEN RAISE EXCEPTION 'DIA_FECHADO'; END IF;

  IF v_inicio < (p_data + v_abre) OR v_fim > (p_data + v_fecha) THEN
    RAISE EXCEPTION 'FORA_DO_HORARIO';
  END IF;

  -- O cliente só agenda nos horários da grade. Quem atende continua
  -- podendo encaixar em qualquer minuto.
  IF p_origem <> 'admin'
     AND (extract(epoch FROM (p_horario - v_abre))::bigint % (v_cfg.slot_min * 60) <> 0
          OR extract(second FROM p_horario) <> 0)
  THEN
    RAISE EXCEPTION 'HORARIO_INVALIDO';
  END IF;

  IF EXISTS (
       SELECT 1 FROM public.bloqueios_do_dia(p_data) b
        WHERE tsrange(p_data + b.hora_inicio, p_data + b.hora_fim, '[)')
              && tsrange(v_inicio, v_fim, '[)')
     ) THEN
    RAISE EXCEPTION 'HORARIO_BLOQUEADO';
  END IF;

  -- A folga entre clientes: mesmo critério de slots_do_dia. Sem isto
  -- um pedido direto à API marcaria encostado no atendimento vizinho.
  IF p_origem <> 'admin' AND v_folga > interval '0' AND EXISTS (
       SELECT 1 FROM public.agendamentos a
        WHERE a.data = p_data
          AND a.status <> 'cancelado'
          AND a.periodo && tsrange(v_inicio - v_folga, v_fim + v_folga, '[)')
     ) THEN
    RAISE EXCEPTION 'SLOT_OCUPADO';
  END IF;

  INSERT INTO public.agendamentos
    (user_id, nome, telefone, servico, data, horario, duracao_min, origem, observacao)
  VALUES
    (p_user_id, btrim(p_nome), btrim(p_telefone), p_servico,
     p_data, p_horario, v_dur, p_origem, p_observacao)
  RETURNING * INTO v_novo;

  RETURN v_novo;

EXCEPTION
  WHEN exclusion_violation THEN
    RAISE EXCEPTION 'SLOT_OCUPADO';
END $$;


-- ── remarcar_agendamento (da 012) ──
CREATE OR REPLACE FUNCTION public.remarcar_agendamento(
  p_id      uuid,
  p_data    date,
  p_horario time,
  p_servico text
)
RETURNS public.agendamentos
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  v_atual  public.agendamentos;
  v_dur    int;
  v_abre   time;
  v_fecha  time;
  v_inicio timestamp;
  v_fim    timestamp;
  v_novo   public.agendamentos;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(public.chave_trava_agenda());
  PERFORM pg_advisory_xact_lock(hashtext(p_data::text));

  SELECT * INTO v_atual FROM public.agendamentos WHERE id = p_id FOR UPDATE;
  IF v_atual.id IS NULL THEN RAISE EXCEPTION 'NAO_ENCONTRADO'; END IF;
  IF v_atual.status = 'cancelado' THEN RAISE EXCEPTION 'AGENDAMENTO_CANCELADO'; END IF;

  IF v_atual.data = p_data AND v_atual.horario = p_horario AND v_atual.servico = p_servico THEN
    RETURN v_atual;
  END IF;

  IF p_servico = v_atual.servico THEN
    v_dur := v_atual.duracao_min;
  ELSE
    v_dur := public.duracao_servicos(p_servico);
    IF v_dur IS NULL THEN RAISE EXCEPTION 'SERVICO_INVALIDO'; END IF;
  END IF;

  v_inicio := p_data + p_horario;
  v_fim    := v_inicio + make_interval(mins => v_dur);

  SELECT j.abre, j.fecha INTO v_abre, v_fecha FROM public.janela_do_dia(p_data) j;
  IF v_abre IS NULL THEN RAISE EXCEPTION 'DIA_FECHADO'; END IF;
  IF v_inicio < (p_data + v_abre) OR v_fim > (p_data + v_fecha) THEN
    RAISE EXCEPTION 'FORA_DO_HORARIO';
  END IF;

  IF EXISTS (
       SELECT 1 FROM public.bloqueios_do_dia(p_data) b
        WHERE tsrange(p_data + b.hora_inicio, p_data + b.hora_fim, '[)')
              && tsrange(v_inicio, v_fim, '[)')
     ) THEN
    RAISE EXCEPTION 'HORARIO_BLOQUEADO';
  END IF;

  UPDATE public.agendamentos
     SET data = p_data, horario = p_horario,
         servico = p_servico, duracao_min = v_dur
   WHERE id = p_id
  RETURNING * INTO v_novo;

  RETURN v_novo;

EXCEPTION
  WHEN exclusion_violation THEN
    RAISE EXCEPTION 'SLOT_OCUPADO';
END $$;


-- ── resumo_mensal (da 012) ──
CREATE OR REPLACE FUNCTION public.resumo_mensal(p_ano int, p_mes int)
RETURNS TABLE (
  atendidos     int,      -- status concluido
  agendados     int,      -- ainda por vir (hora não chegou)
  sem_baixa     int,      -- já passou e segue "agendado"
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
  v_agora  timestamp := now() AT TIME ZONE 'America/Sao_Paulo';
BEGIN
  WITH doMes AS (
    SELECT a.*,
           COALESCE(a.user_id::text, NULLIF(btrim(a.telefone), ''), a.nome) AS quem
      FROM public.agendamentos a
     WHERE a.data BETWEEN v_inicio AND v_fim
  ),
  primeira AS (
    SELECT COALESCE(user_id::text, NULLIF(btrim(telefone), ''), nome) AS quem,
           min(data) AS estreia
      FROM public.agendamentos
     WHERE status <> 'cancelado'
     GROUP BY 1
  )
  SELECT
    count(*) FILTER (WHERE d.status = 'concluido')::int,
    count(*) FILTER (WHERE d.status = 'agendado' AND (d.data + d.horario) >= v_agora)::int,
    count(*) FILTER (WHERE d.status = 'agendado' AND (d.data + d.horario) <  v_agora)::int,
    count(*) FILTER (WHERE d.status = 'cancelado')::int,
    count(DISTINCT d.quem) FILTER (WHERE d.status <> 'cancelado')::int,
    count(DISTINCT d.quem) FILTER (
      WHERE d.status <> 'cancelado'
        AND EXISTS (SELECT 1 FROM primeira p
                     WHERE p.quem = d.quem AND p.estreia BETWEEN v_inicio AND v_fim)
    )::int
    INTO atendidos, agendados, sem_baixa, cancelados, clientes, novos
  FROM doMes d;

  SELECT a.servico, count(*)::int INTO servico_top, servico_top_n
    FROM public.agendamentos a
   WHERE a.data BETWEEN v_inicio AND v_fim AND a.status <> 'cancelado'
   GROUP BY a.servico
   ORDER BY count(*) DESC, a.servico
   LIMIT 1;

  SELECT to_char(a.horario, 'HH24:00') INTO hora_top
    FROM public.agendamentos a
   WHERE a.data BETWEEN v_inicio AND v_fim AND a.status <> 'cancelado'
   GROUP BY 1
   ORDER BY count(*) DESC, 1
   LIMIT 1;

  SELECT COALESCE(sum(public.preco_servicos(a.servico)), 0),
         count(*) FILTER (WHERE public.preco_servicos(a.servico) IS NULL)::int
    INTO faturamento, sem_preco
    FROM public.agendamentos a
   WHERE a.data BETWEEN v_inicio AND v_fim AND a.status = 'concluido';

  RETURN NEXT;
END $$;


-- ════════════════════════════════════════════════════════════
-- Funções recriadas nascem fechadas (ver 011)
-- ════════════════════════════════════════════════════════════
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;

DO $$
DECLARE
  papel text;
BEGIN
  FOREACH papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = papel) THEN
      EXECUTE format('REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM %I', papel);
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role';
  END IF;
END $$;
