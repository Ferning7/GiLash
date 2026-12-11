-- ============================================================
-- Migration 012 — Correções da revisão de outubro/2026
-- Executar no SQL Editor do Supabase Dashboard, DEPOIS da 011
-- ============================================================
--
-- Cada bloco abaixo fecha um defeito encontrado na revisão completa
-- do sistema e confirmado por verificação independente. O código da
-- revisão (F07, F10…) está no título de cada bloco.
--
-- O MAIS IMPORTANTE: mudar_agenda()
--
-- Quatro telas mudam a janela de um dia: fechar/alterar o dia, voltar
-- um dia ao padrão, voltar todos ao padrão e mudar o horário da
-- semana. Só a primeira perguntava "quem perde o horário?" — as outras
-- três fechavam ou encolhiam o dia e deixavam os agendamentos daquele
-- dia como "agendado", com o cliente vendo confirmado e a porta fechada.
--
-- Em vez de repetir a regra de janela em JavaScript, mudar_agenda()
-- aplica a mudança de verdade dentro de uma subtransação, pergunta ao
-- próprio janela_do_dia() quem deixou de caber, e desfaz. A regra de
-- horário continua morando num lugar só. Quando é para valer, aplicar
-- e cancelar os afetados acontecem na mesma transação — sem o estado
-- intermediário de "dia fechado, cancelamento falhou".
--
-- É seguro rodar mais de uma vez.
-- ============================================================


-- ════════════════════════════════════════════════════════════
-- Trava global da agenda
-- ════════════════════════════════════════════════════════════
-- Agendar segura esta trava em modo COMPARTILHADO (agendamentos não se
-- bloqueiam entre si); mudar o horário a segura em modo EXCLUSIVO. Sem
-- isso, um cliente podia gravar às 18h no exato instante em que o
-- quem atende encurtava o dia para as 17h, e escapar do aviso.
CREATE OR REPLACE FUNCTION public.chave_trava_agenda()
RETURNS bigint LANGUAGE sql IMMUTABLE AS $$ SELECT 7700770077::bigint $$;


-- ════════════════════════════════════════════════════════════
-- F11 + F25 — criar_agendamento
-- ════════════════════════════════════════════════════════════
-- F11: o limite de 1 horário em aberto contava sem trava por cliente.
--      Dois pedidos simultâneos da mesma conta para DATAS diferentes
--      pegavam travas diferentes, contavam 0 cada um e gravavam os dois.
-- F25: pela API dava para pedir 10:15 numa grade de 30 em 30 — um
--      agendamento ocupava dois ou três horários da grade.
--
-- Ordem fixa das travas (global → cliente → data) para não haver
-- impasse entre transações.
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
  v_novo   public.agendamentos;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(public.chave_trava_agenda());

  IF p_origem <> 'admin' AND p_user_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('cliente:' || p_user_id::text));
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(p_data::text));

  SELECT * INTO v_cfg FROM public.agenda_config WHERE id = 1;
  v_agora := now() AT TIME ZONE 'America/Sao_Paulo';

  IF coalesce(btrim(p_nome), '') = '' THEN RAISE EXCEPTION 'NOME_OBRIGATORIO'; END IF;

  IF p_user_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.profiles WHERE id = p_user_id AND bloqueado)
  THEN
    RAISE EXCEPTION 'CLIENTE_BLOQUEADO';
  END IF;

  SELECT s.duracao_min INTO v_dur
    FROM public.servicos s WHERE s.nome = p_servico AND s.ativo;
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


-- ════════════════════════════════════════════════════════════
-- F07 + F27 — remarcar_agendamento
-- ════════════════════════════════════════════════════════════
-- F07: criar recusava horário em cima de reserva fixa; remarcar não
--      olhava as reservas, e quem atende movia um cliente para o horário
--      do mensalista sem aviso — dois na mesma maca.
-- F27: corrigir só o telefone de um agendamento cujo serviço foi
--      desativado (ou cujo horário não cabe mais no dia) falhava, porque
--      toda edição revalidava tudo. Agora, sem mudança de data, hora ou
--      serviço, não há o que revalidar; e manter o mesmo serviço usa a
--      duração com que foi marcado, mesmo que ele esteja inativo.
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
    SELECT s.duracao_min INTO v_dur
      FROM public.servicos s WHERE s.nome = p_servico AND s.ativo;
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


-- ════════════════════════════════════════════════════════════
-- F15 — registrar_falta
-- ════════════════════════════════════════════════════════════
-- Antes: a rota lia o contador, somava 1 no JavaScript e gravava de
-- volta. "Não veio" num agendamento que o cliente já tinha cancelado
-- somava falta mesmo assim; dois toques somavam duas; e uma leitura
-- que falhasse zerava o histórico de quem tinha 4 faltas.
--
-- Agora é uma operação só: só vale para quem está "agendado" e cuja
-- hora já chegou, e o contador sobe dentro do banco.
CREATE OR REPLACE FUNCTION public.registrar_falta(p_id uuid)
RETURNS public.agendamentos
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  v_ag public.agendamentos;
BEGIN
  UPDATE public.agendamentos
     SET status = 'cancelado'
   WHERE id = p_id
     AND status = 'agendado'
     AND (data + horario) <= (now() AT TIME ZONE 'America/Sao_Paulo')
  RETURNING * INTO v_ag;

  IF v_ag.id IS NULL THEN
    SELECT * INTO v_ag FROM public.agendamentos WHERE id = p_id;
    IF v_ag.id IS NULL              THEN RAISE EXCEPTION 'NAO_ENCONTRADO'; END IF;
    IF v_ag.status <> 'agendado'    THEN RAISE EXCEPTION 'STATUS_MUDOU'; END IF;
    RAISE EXCEPTION 'FALTA_ANTES_DA_HORA';
  END IF;

  IF v_ag.user_id IS NOT NULL THEN
    UPDATE public.profiles SET faltas = faltas + 1 WHERE id = v_ag.user_id;
  END IF;

  RETURN v_ag;
END $$;


-- ════════════════════════════════════════════════════════════
-- F02 + F08 + F09 — mudar_agenda
-- ════════════════════════════════════════════════════════════
-- p_acao:
--   'excecoes'  { datas: [...], fechado, abre, fecha, motivo }
--               abre/fecha nulos herdam o horário da semana daquele dia
--               (é o que permite "abro às 11h" num período sem trocar o
--               fechamento do sábado pelo da terça)
--   'remover'   { datas: [...] }   — dias voltam ao horário padrão
--   'limpar'    {}                 — todas as exceções de hoje em diante
--   'semana'    { semana: [{dow, aberto, abre, fecha}, ...] }
--
-- p_aplicar = false  → só simula: devolve quem perderia o horário
-- p_aplicar = true   → aplica. Se alguém perde o horário e p_cancelar
--                      não veio true, recusa com CONFLITOS — a tela
--                      precisa ter perguntado antes.
--
-- Devolve cada afetado com a janela que o dia TERÁ (null = fechado),
-- para a mensagem dizer "não vou atender" ou "vou atender até 12h".
CREATE OR REPLACE FUNCTION public._aplicar_mudanca_agenda(p_acao text, p_dados jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
BEGIN
  IF p_acao = 'excecoes' THEN
    INSERT INTO public.agenda_excecoes (data, fechado, abre, fecha, motivo)
    SELECT d::date,
           COALESCE((p_dados->>'fechado')::boolean, true),
           CASE WHEN COALESCE((p_dados->>'fechado')::boolean, true) THEN NULL
                ELSE NULLIF(p_dados->>'abre', '')::time END,
           CASE WHEN COALESCE((p_dados->>'fechado')::boolean, true) THEN NULL
                ELSE NULLIF(p_dados->>'fecha', '')::time END,
           NULLIF(btrim(p_dados->>'motivo'), '')
      FROM jsonb_array_elements_text(p_dados->'datas') AS d
    ON CONFLICT (data) DO UPDATE
       SET fechado = EXCLUDED.fechado, abre = EXCLUDED.abre,
           fecha = EXCLUDED.fecha, motivo = EXCLUDED.motivo;

  ELSIF p_acao = 'remover' THEN
    DELETE FROM public.agenda_excecoes
     WHERE data IN (SELECT d::date FROM jsonb_array_elements_text(p_dados->'datas') AS d);

  ELSIF p_acao = 'limpar' THEN
    DELETE FROM public.agenda_excecoes
     WHERE data >= (now() AT TIME ZONE 'America/Sao_Paulo')::date;

  ELSIF p_acao = 'semana' THEN
    INSERT INTO public.horario_semana (dow, aberto, abre, fecha)
    SELECT (x->>'dow')::smallint,
           (x->>'aberto')::boolean,
           CASE WHEN (x->>'aberto')::boolean THEN NULLIF(x->>'abre', '')::time END,
           CASE WHEN (x->>'aberto')::boolean THEN NULLIF(x->>'fecha', '')::time END
      FROM jsonb_array_elements(p_dados->'semana') AS x
    ON CONFLICT (dow) DO UPDATE
       SET aberto = EXCLUDED.aberto, abre = EXCLUDED.abre, fecha = EXCLUDED.fecha;

  ELSE
    RAISE EXCEPTION 'ACAO_INVALIDA';
  END IF;
END $$;


/** Quem está marcado, ainda não terminou e cabe na janela do seu dia. */
CREATE OR REPLACE FUNCTION public._agendamentos_que_cabem()
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT a.id
    FROM public.agendamentos a
   WHERE a.status = 'agendado'
     AND upper(a.periodo) > (now() AT TIME ZONE 'America/Sao_Paulo')
     AND EXISTS (
           SELECT 1 FROM public.janela_do_dia(a.data) j
            WHERE lower(a.periodo) >= a.data + j.abre
              AND upper(a.periodo) <= a.data + j.fecha
         );
$$;


DROP FUNCTION IF EXISTS public.mudar_agenda(text, jsonb, boolean, boolean);

CREATE OR REPLACE FUNCTION public.mudar_agenda(
  p_acao     text,
  p_dados    jsonb,
  p_aplicar  boolean DEFAULT false,
  p_cancelar boolean DEFAULT false
)
RETURNS TABLE (
  id           uuid,
  data         date,
  horario      time,
  nome         text,
  telefone     text,
  servico      text,
  user_id      uuid,
  janela_abre  time,    -- janela do dia DEPOIS da mudança; null = fechado
  janela_fecha time
)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  v_antes    uuid[];
  v_afetados jsonb := '[]'::jsonb;
BEGIN
  -- Exclusiva: nenhum agendamento novo entra enquanto a janela muda
  PERFORM pg_advisory_xact_lock(public.chave_trava_agenda());

  SELECT COALESCE(array_agg(x), '{}') INTO v_antes FROM public._agendamentos_que_cabem() x;

  BEGIN
    PERFORM public._aplicar_mudanca_agenda(p_acao, p_dados);

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'id', a.id, 'data', a.data, 'horario', a.horario, 'nome', a.nome,
             'telefone', a.telefone, 'servico', a.servico, 'user_id', a.user_id,
             'janela_abre', j.abre, 'janela_fecha', j.fecha
           ) ORDER BY a.data, a.horario), '[]'::jsonb)
      INTO v_afetados
      FROM public.agendamentos a
      LEFT JOIN LATERAL public.janela_do_dia(a.data) j ON true
     WHERE a.id = ANY (v_antes)
       AND a.id NOT IN (SELECT x FROM public._agendamentos_que_cabem() x);

    IF NOT p_aplicar THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = '__SIMULACAO__';
    END IF;
  EXCEPTION
    WHEN raise_exception THEN
      IF SQLERRM <> '__SIMULACAO__' THEN RAISE; END IF;
      -- simulação: a subtransação foi desfeita; v_afetados sobrevive
  END;

  IF p_aplicar AND jsonb_array_length(v_afetados) > 0 THEN
    IF NOT p_cancelar THEN RAISE EXCEPTION 'CONFLITOS'; END IF;

    UPDATE public.agendamentos ag
       SET status = 'cancelado'
     WHERE ag.id IN (SELECT (e->>'id')::uuid FROM jsonb_array_elements(v_afetados) e);
  END IF;

  RETURN QUERY
  SELECT (e->>'id')::uuid, (e->>'data')::date, (e->>'horario')::time,
         e->>'nome', e->>'telefone', e->>'servico', (e->>'user_id')::uuid,
         (e->>'janela_abre')::time, (e->>'janela_fecha')::time
    FROM jsonb_array_elements(v_afetados) e;
END $$;


-- ════════════════════════════════════════════════════════════
-- F28 + F29 — quem está em atendimento também conta
-- ════════════════════════════════════════════════════════════
-- Os dois filtravam pelo INÍCIO do atendimento: quem começou às 14h e
-- estava na maca às 14h05 não era avisado quando quem atende fechava
-- o dia. E a reserva fixa listava como "conflito" gente que já tinha
-- passado ou até sido atendida, ensinando quem atende a ignorar o aviso.
CREATE OR REPLACE FUNCTION public.conflitos_das_datas(
  p_datas date[],
  p_abre  time DEFAULT NULL,
  p_fecha time DEFAULT NULL
)
RETURNS TABLE (id uuid, data date, horario time, nome text, telefone text, servico text, user_id uuid)
LANGUAGE sql STABLE AS $$
  SELECT a.id, a.data, a.horario, a.nome, a.telefone, a.servico, a.user_id
    FROM public.agendamentos a
   WHERE a.status = 'agendado'
     AND a.data = ANY (p_datas)
     AND upper(a.periodo) > (now() AT TIME ZONE 'America/Sao_Paulo')
     AND (
           p_abre IS NULL OR p_fecha IS NULL
           OR lower(a.periodo) <  (a.data + p_abre)
           OR upper(a.periodo) >  (a.data + p_fecha)
         )
   ORDER BY a.data, a.horario;
$$;

CREATE OR REPLACE FUNCTION public.conflitos_do_bloqueio(
  p_hora_inicio     time,
  p_hora_fim        time,
  p_data            date DEFAULT NULL,
  p_dow             smallint DEFAULT NULL,
  p_vigencia_inicio date DEFAULT NULL,
  p_vigencia_fim    date DEFAULT NULL
)
RETURNS TABLE (id uuid, data date, horario time, nome text, servico text)
LANGUAGE sql STABLE AS $$
  SELECT a.id, a.data, a.horario, a.nome, a.servico
    FROM public.agendamentos a
   WHERE a.status = 'agendado'
     AND upper(a.periodo) > (now() AT TIME ZONE 'America/Sao_Paulo')
     AND (p_data IS NULL OR a.data = p_data)
     AND (p_dow  IS NULL OR EXTRACT(DOW FROM a.data)::smallint = p_dow)
     AND (p_vigencia_inicio IS NULL OR a.data >= p_vigencia_inicio)
     AND (p_vigencia_fim    IS NULL OR a.data <= p_vigencia_fim)
     AND a.periodo && tsrange(a.data + p_hora_inicio, a.data + p_hora_fim, '[)')
   ORDER BY a.data, a.horario;
$$;


-- ════════════════════════════════════════════════════════════
-- F10 — preço em formato brasileiro
-- ════════════════════════════════════════════════════════════
-- O faturamento tirava tudo que não fosse dígito: "R$ 45,00" virava
-- 4500 e o resumo saía cem vezes maior. Agora a vírgula é decimal, o
-- ponto seguido de três dígitos é milhar, e "R$ 30 a 40" vale 30.
CREATE OR REPLACE FUNCTION public.preco_numerico(p text)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  t text;
BEGIN
  IF p IS NULL OR p ILIKE 'a partir%' THEN RETURN NULL; END IF;

  t := substring(p FROM '[0-9][0-9.,]*');
  IF t IS NULL THEN RETURN NULL; END IF;
  t := rtrim(t, '.,');

  IF t ~ ',[0-9]{1,2}$' THEN
    t := replace(replace(t, '.', ''), ',', '.');      -- 1.200,50
  ELSIF t ~ '\.[0-9]{1,2}$' THEN
    t := replace(t, ',', '');                         -- 45.50
  ELSE
    t := replace(replace(t, '.', ''), ',', '');       -- 1.200 / 45
  END IF;

  RETURN t::numeric;
EXCEPTION
  WHEN others THEN RETURN NULL;
END $$;


-- ════════════════════════════════════════════════════════════
-- F10 + F26 — resumo_mensal
-- ════════════════════════════════════════════════════════════
-- F26: "Ainda por vir" contava todo "agendado" do mês, sem olhar a hora.
--      Agendamento que já passou e ninguém marcou como atendido ou falta
--      aparecia como futuro — inclusive em meses encerrados. Agora ele
--      vai para sem_baixa, para a tela pedir que quem atende dê baixa.
DROP FUNCTION IF EXISTS public.resumo_mensal(int, int);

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

  SELECT COALESCE(sum(public.preco_numerico(s.preco_str)), 0),
         count(*) FILTER (WHERE public.preco_numerico(s.preco_str) IS NULL)::int
    INTO faturamento, sem_preco
    FROM public.agendamentos a
    LEFT JOIN public.servicos s ON s.nome = a.servico
   WHERE a.data BETWEEN v_inicio AND v_fim AND a.status = 'concluido';

  RETURN NEXT;
END $$;


-- ════════════════════════════════════════════════════════════
-- F26 — mes_do_profissional
-- ════════════════════════════════════════════════════════════
DROP FUNCTION IF EXISTS public.mes_do_profissional(int, int);

CREATE OR REPLACE FUNCTION public.mes_do_profissional(p_ano int, p_mes int)
RETURNS TABLE (
  data       date,
  aberto     boolean,
  agendados  int,       -- ainda por vir
  sem_baixa  int,       -- já passou e segue "agendado"
  atendidos  int,
  livres     int,
  reservas   int,
  alterado   boolean,
  motivo     text
)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_inicio date := make_date(p_ano, p_mes, 1);
  v_fim    date := (make_date(p_ano, p_mes, 1) + interval '1 month' - interval '1 day')::date;
  v_agora  timestamp := now() AT TIME ZONE 'America/Sao_Paulo';
  d        date;
  v_exc    public.agenda_excecoes%ROWTYPE;
  v_total  int;
BEGIN
  FOR d IN SELECT gs::date FROM generate_series(v_inicio, v_fim, interval '1 day') gs LOOP
    SELECT count(*) FILTER (WHERE s.livre)::int, count(*)::int
      INTO livres, v_total
      FROM public.slots_do_dia(d, NULL) s;

    SELECT count(*) FILTER (WHERE a.status = 'agendado' AND (a.data + a.horario) >= v_agora)::int,
           count(*) FILTER (WHERE a.status = 'agendado' AND (a.data + a.horario) <  v_agora)::int,
           count(*) FILTER (WHERE a.status = 'concluido')::int
      INTO agendados, sem_baixa, atendidos
      FROM public.agendamentos a
     WHERE a.data = d AND a.status <> 'cancelado';

    SELECT count(*)::int INTO reservas FROM public.bloqueios_do_dia(d);

    v_exc := NULL;
    SELECT * INTO v_exc FROM public.agenda_excecoes e WHERE e.data = d;

    data     := d;
    aberto   := v_total > 0;
    alterado := v_exc.data IS NOT NULL AND NOT v_exc.fechado;
    motivo   := v_exc.motivo;

    RETURN NEXT;
  END LOOP;
END $$;


-- ════════════════════════════════════════════════════════════
-- Funções novas ou recriadas nascem fechadas (ver 011)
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


DO $$
BEGIN
  RAISE NOTICE '012 aplicada: mudar_agenda, registrar_falta, preco_numerico; criar/remarcar, resumo e mês corrigidos.';
END $$;
