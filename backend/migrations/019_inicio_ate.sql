-- ============================================================
-- Migration 019 — Cílios podem começar até o meio-dia
-- Executar no SQL Editor do Supabase Dashboard, DEPOIS da 018
-- ============================================================
--
-- Pedido da Giovanna: os serviços de cílios (4h) podem ser marcados em
-- qualquer horário das 08:00 até as 12:00, e não depois. Antes só
-- sobravam 08:00 e 08:30, porque o almoço (12:30–13:00) barrava quem
-- começasse mais tarde.
--
-- Duas colunas novas em servicos:
--   inicio_ate        último horário em que a cliente pode começar
--                     (NULL = qualquer um que caiba no dia)
--   atravessa_almoco  o atendimento pode passar pelo almoço
--
-- Combo ("A + B"): começa até o menor "inicio_ate" das partes e, como
-- na 018, sempre pode passar pelo almoço. Quem atende (origem 'admin')
-- continua podendo encaixar em qualquer horário.
--
-- As três funções abaixo são cópias das da 018 com essas regras.
-- É seguro rodar mais de uma vez.
-- ============================================================

ALTER TABLE public.servicos
  ADD COLUMN IF NOT EXISTS inicio_ate       time,
  ADD COLUMN IF NOT EXISTS atravessa_almoco boolean NOT NULL DEFAULT false;

UPDATE public.servicos
   SET inicio_ate = '12:00', atravessa_almoco = true
 WHERE nome IN ('Volume Brasileiro', 'Volume Egípcio', 'Volume Rímel', 'Manutenção de Cílios');

-- Pode passar pelo almoço: combo, ou serviço marcado para isso
CREATE OR REPLACE FUNCTION public.atravessa_almoco(p text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT COALESCE(cardinality(public.partes_servico(p)) > 1, false)
      OR COALESCE((SELECT bool_or(s.atravessa_almoco) FROM public.servicos s
                    WHERE s.nome = ANY (public.partes_servico(p))), false)
$$;

-- Último horário de início (o menor entre as partes); NULL = sem limite
CREATE OR REPLACE FUNCTION public.inicio_ate_servicos(p text)
RETURNS time LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT min(s.inicio_ate) FROM public.servicos s
   WHERE s.nome = ANY (public.partes_servico(p))
$$;


-- ── slots_do_dia (da 018) ──
CREATE OR REPLACE FUNCTION public.slots_do_dia(p_data date, p_servico text DEFAULT NULL)
RETURNS TABLE (hora time, livre boolean, motivo text)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_abre  time;
  v_fecha time;
  v_dur   int;
  v_combo  boolean := public.atravessa_almoco(p_servico);
  v_ate    time    := public.inicio_ate_servicos(p_servico);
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
     WHERE v_ate IS NULL OR gs::time <= v_ate   -- "começar até" do serviço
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
             AND NOT (v_combo AND b.id IN (SELECT x.id FROM public.bloqueios x WHERE x.atravessavel))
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


-- ── criar_agendamento (da 018) ──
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
  v_combo  boolean := public.atravessa_almoco(p_servico);
  v_ate    time    := public.inicio_ate_servicos(p_servico);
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

  -- Serviço com "começar até" (ex.: cílios até 12:00). Quem atende pode
  -- encaixar fora disso.
  IF p_origem <> 'admin' AND v_ate IS NOT NULL AND p_horario > v_ate THEN
    RAISE EXCEPTION 'HORARIO_INVALIDO';
  END IF;

  IF EXISTS (
       SELECT 1 FROM public.bloqueios_do_dia(p_data) b
        WHERE tsrange(p_data + b.hora_inicio, p_data + b.hora_fim, '[)')
              && tsrange(v_inicio, v_fim, '[)')
             AND NOT (v_combo AND b.id IN (SELECT x.id FROM public.bloqueios x WHERE x.atravessavel))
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


-- ── remarcar_agendamento (da 018) ──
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
  v_combo  boolean := public.atravessa_almoco(p_servico);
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
             AND NOT (v_combo AND b.id IN (SELECT x.id FROM public.bloqueios x WHERE x.atravessavel))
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
