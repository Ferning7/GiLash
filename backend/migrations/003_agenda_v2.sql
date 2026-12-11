-- ============================================================
-- Migration 003 — Agenda v2
-- Executar no SQL Editor do Supabase Dashboard
-- ============================================================
--
-- O QUE ESTA MIGRATION FAZ
--
-- 1. Tira as regras de horário do código e põe no banco, num lugar só.
--    Antes: 09h-20h cravado em backend/lib/horarios.js, repetido em
--    adm.js, agenda.js e AgendarScreen.tsx. Mudar exigia deploy e
--    quase sempre alguma cópia ficava para trás.
--
-- 2. Torna agendamento duplicado IMPOSSÍVEL — não por validação de
--    aplicação, mas por constraint EXCLUDE. Dois pedidos simultâneos
--    para o mesmo horário: o Postgres rejeita o segundo, sempre.
--
-- 3. Dá a quem atende controle fino: fechar um dia, mudar o horário de
--    UMA data ("hoje saio 17h"), bloquear horário avulso e criar
--    reserva recorrente para mensalista ("toda terça 15h — João").
--
-- ORDEM: rode este arquivo INTEIRO, de uma vez. Ele é transacional
-- nas partes que importam e falha alto se encontrar dado inconsistente.
-- ============================================================


-- ============================================================
-- PARTE 0 — Checagem de segurança antes de mexer em nada
-- ============================================================
-- A constraint anti-sobreposição não pode ser criada se JÁ existirem
-- agendamentos sobrepostos (resultado do bug de corrida antigo).
-- Este bloco detecta e aborta com a lista, em vez de falhar com uma
-- mensagem críptica lá na frente.

DO $$
DECLARE
  v_conflitos text;
BEGIN
  -- só roda se a coluna de duração ainda não existe (primeira execução)
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'agendamentos'
               AND column_name = 'duracao_min') THEN
    RETURN;
  END IF;

  SELECT string_agg(
           format('%s %s (%s) x %s (%s)',
                  a.data, a.horario, a.nome, b.horario, b.nome),
           E'\n' ORDER BY a.data, a.horario)
    INTO v_conflitos
  FROM public.agendamentos a
  JOIN public.agendamentos b
    ON a.data = b.data
   AND a.id < b.id
   AND a.status <> 'cancelado'
   AND b.status <> 'cancelado'
   -- 30 min é a duração mínima; comparação conservadora só para detectar
   AND (a.horario, a.horario + interval '30 min')
       OVERLAPS (b.horario, b.horario + interval '30 min');

  IF v_conflitos IS NOT NULL THEN
    RAISE EXCEPTION E'Existem agendamentos sobrepostos. Resolva-os (cancele um de cada par) antes de rodar a migration:\n\n%', v_conflitos;
  END IF;
END $$;


-- ============================================================
-- PARTE 1 — Configuração geral da agenda
-- ============================================================
-- Tabela de uma linha só. São os botões de ajuste de quem atende que
-- não cabem em nenhuma outra tabela.

CREATE TABLE IF NOT EXISTS public.agenda_config (
  id                smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  slot_min          int NOT NULL DEFAULT 30  CHECK (slot_min BETWEEN 5 AND 120),
  -- antecedência mínima: cliente não agenda para daqui a 5 minutos
  antecedencia_min  int NOT NULL DEFAULT 60  CHECK (antecedencia_min >= 0),
  -- teto de quanto tempo à frente o cliente pode marcar
  dias_futuros_max  int NOT NULL DEFAULT 60  CHECK (dias_futuros_max BETWEEN 1 AND 365),
  -- quantos agendamentos futuros uma conta pode ter em aberto (anti-trote)
  max_ativos        int NOT NULL DEFAULT 1   CHECK (max_ativos BETWEEN 1 AND 20),
  -- usado nos links wa.me montados pelo gerenciador
  whatsapp_profissional text
);

INSERT INTO public.agenda_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;


-- ============================================================
-- PARTE 2 — Serviços (saem do código, viram dado)
-- ============================================================
-- Antes ficavam cravados em backend/routes/planos.js — mudar um preço
-- exigia deploy. Agora quem atende edita pelo gerenciador.

CREATE TABLE IF NOT EXISTS public.servicos (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome        text NOT NULL UNIQUE,
  preco_str   text NOT NULL,
  duracao_min int  NOT NULL CHECK (duracao_min > 0 AND duracao_min <= 480),
  categoria   text NOT NULL DEFAULT 'principal'
              CHECK (categoria IN ('principal', 'complementar')),
  ativo       boolean NOT NULL DEFAULT true,
  ordem       int NOT NULL DEFAULT 0
);

-- Seed com exatamente o que estava em planos.js + horarios.js
INSERT INTO public.servicos (nome, preco_str, duracao_min, categoria, ordem) VALUES
  ('Corte Masculino',     'R$ 45',             30, 'principal',    1),
  ('Corte & Sobrancelha', 'R$ 50',             30, 'principal',    2),
  ('Barba',               'R$ 30',             30, 'principal',    3),
  ('Corte & Barba',       'R$ 70',             60, 'principal',    4),
  ('Acabamento',          'R$ 20',             30, 'complementar', 5),
  ('Corte & Selagem',     'R$ 80',             90, 'complementar', 6),
  ('Escova',              'R$ 20',             30, 'complementar', 7),
  ('Relaxamento',         'R$ 45',             60, 'complementar', 8),
  ('Selagem',             'A partir de R$ 60', 60, 'complementar', 9),
  ('Tintura',             'A partir de R$ 25', 60, 'complementar', 10)
ON CONFLICT (nome) DO NOTHING;


-- ============================================================
-- PARTE 3 — Horário padrão da semana
-- ============================================================

CREATE TABLE IF NOT EXISTS public.horario_semana (
  dow    smallint PRIMARY KEY CHECK (dow BETWEEN 0 AND 6),  -- 0=Dom .. 6=Sáb
  aberto boolean NOT NULL,
  abre   time,
  fecha  time,
  CHECK (NOT aberto OR (abre IS NOT NULL AND fecha IS NOT NULL AND fecha > abre))
);

-- Seed replicando o comportamento atual de lib/horarios.js:
-- domingo e segunda fechados, terça a sexta 09-20, sábado 09-16.
INSERT INTO public.horario_semana (dow, aberto, abre, fecha) VALUES
  (0, false, NULL,    NULL),
  (1, false, NULL,    NULL),
  (2, true,  '09:00', '20:00'),
  (3, true,  '09:00', '20:00'),
  (4, true,  '09:00', '20:00'),
  (5, true,  '09:00', '20:00'),
  (6, true,  '09:00', '16:00')
ON CONFLICT (dow) DO NOTHING;


-- ============================================================
-- PARTE 4 — Exceções por data
-- ============================================================
-- Cobre os dois casos que quem atende pediu:
--   fechado = true            → "dia 12 não abro"
--   abre/fecha preenchidos    → "dia 15 abro 11h e saio 17h"
-- Uma exceção também pode ABRIR um dia normalmente fechado.

CREATE TABLE IF NOT EXISTS public.agenda_excecoes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  data       date NOT NULL UNIQUE,
  fechado    boolean NOT NULL DEFAULT false,
  abre       time,
  fecha      time,
  motivo     text,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- ou fecha o dia, ou define algum horário — exceção vazia não faz sentido
  CHECK (fechado OR abre IS NOT NULL OR fecha IS NOT NULL),
  CHECK (abre IS NULL OR fecha IS NULL OR fecha > abre)
);

-- Migra os bloqueios de dia inteiro que já existiam.
-- Condicional: em instalação nova (000 → 003) a tabela dias_bloqueados
-- nunca existiu, e o arquivo precisa rodar do mesmo jeito.
DO $$
BEGIN
  IF to_regclass('public.dias_bloqueados') IS NOT NULL THEN
    INSERT INTO public.agenda_excecoes (data, fechado, motivo)
    SELECT d.data, true, d.motivo
      FROM public.dias_bloqueados d
    ON CONFLICT (data) DO NOTHING;

    RAISE NOTICE 'dias_bloqueados migrada para agenda_excecoes.';
  END IF;
END $$;


-- ============================================================
-- PARTE 5 — Bloqueios de horário (avulsos e recorrentes)
-- ============================================================
-- É aqui que moram os mensalistas de horário fixo. Antes quem atende
-- precisava criar um agendamento falso para segurar o horário.

CREATE TABLE IF NOT EXISTS public.bloqueios (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  titulo          text NOT NULL,
  hora_inicio     time NOT NULL,
  hora_fim        time NOT NULL,
  telefone        text,          -- do mensalista, alimenta o botão de WhatsApp
  observacao      text,
  -- AVULSO: preenche data. RECORRENTE: preenche dow + vigência.
  data            date,
  dow             smallint CHECK (dow BETWEEN 0 AND 6),
  vigencia_inicio date,
  vigencia_fim    date,          -- NULL = sem prazo
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (hora_fim > hora_inicio),
  CHECK (num_nonnulls(data, dow) = 1),
  CHECK (data IS NOT NULL OR vigencia_inicio IS NOT NULL),
  CHECK (vigencia_fim IS NULL OR vigencia_inicio IS NULL OR vigencia_fim >= vigencia_inicio)
);

CREATE INDEX IF NOT EXISTS idx_bloqueios_data ON public.bloqueios(data) WHERE data IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bloqueios_dow  ON public.bloqueios(dow)  WHERE dow  IS NOT NULL;

-- "O João não vem essa terça" — pula uma ocorrência sem apagar a recorrência
CREATE TABLE IF NOT EXISTS public.bloqueios_excecoes (
  bloqueio_id uuid NOT NULL REFERENCES public.bloqueios(id) ON DELETE CASCADE,
  data        date NOT NULL,
  PRIMARY KEY (bloqueio_id, data)
);


-- ============================================================
-- PARTE 6 — Agendamentos: duração + trava real contra duplicidade
-- ============================================================

ALTER TABLE public.agendamentos
  ADD COLUMN IF NOT EXISTS duracao_min int,
  ADD COLUMN IF NOT EXISTS observacao  text,
  ADD COLUMN IF NOT EXISTS origem      text;

-- Backfill: pega a duração do serviço; 30 min para serviço que não existe mais
UPDATE public.agendamentos a
   SET duracao_min = COALESCE(s.duracao_min, 30)
  FROM (SELECT nome, duracao_min FROM public.servicos) s
 WHERE a.duracao_min IS NULL AND a.servico = s.nome;

UPDATE public.agendamentos SET duracao_min = 30 WHERE duracao_min IS NULL;

-- Normaliza `origem` antes de criar a restrição.
--
-- A coluna era texto livre e o sistema antigo gravava rótulos próprios
-- ('cliente', por exemplo). Qualquer valor fora do conjunto novo vira
-- 'site', que é de onde esses agendamentos de fato vieram — e o NOTICE
-- registra o que mudou, para a conversão não ser silenciosa.
DO $$
DECLARE
  v_legados text;
BEGIN
  SELECT string_agg(DISTINCT format('%L (%s linha(s))', origem, n), ', ')
    INTO v_legados
    FROM (
      SELECT origem, count(*) AS n
        FROM public.agendamentos
       WHERE origem IS NOT NULL AND origem NOT IN ('site', 'admin', 'app')
       GROUP BY origem
    ) t;

  IF v_legados IS NOT NULL THEN
    RAISE NOTICE 'origem: convertendo % para ''site''.', v_legados;
  END IF;

  UPDATE public.agendamentos
     SET origem = 'site'
   WHERE origem IS NULL OR origem NOT IN ('site', 'admin', 'app');
END $$;

ALTER TABLE public.agendamentos
  ALTER COLUMN duracao_min SET NOT NULL,
  ALTER COLUMN duracao_min SET DEFAULT 30,
  ALTER COLUMN origem      SET NOT NULL,
  ALTER COLUMN origem      SET DEFAULT 'site';

ALTER TABLE public.agendamentos
  DROP CONSTRAINT IF EXISTS agendamentos_origem_check;
ALTER TABLE public.agendamentos
  ADD CONSTRAINT agendamentos_origem_check
  CHECK (origem IN ('site', 'admin', 'app'));

-- Coluna gerada com o intervalo real ocupado pelo atendimento.
-- date + time → timestamp; ambos os operadores são IMMUTABLE, que é o
-- que uma coluna GENERATED exige.
ALTER TABLE public.agendamentos
  ADD COLUMN IF NOT EXISTS periodo tsrange
  GENERATED ALWAYS AS (
    tsrange(
      (data + horario),
      (data + horario) + make_interval(mins => duracao_min),
      '[)'
    )
  ) STORED;

-- ── A TRAVA ──
-- Enquanto o status não for 'cancelado', dois agendamentos não podem
-- ocupar intervalos que se cruzam. Isso vale mesmo com dois INSERTs
-- disparados no mesmo milissegundo — é o banco que decide, não o código.
--
-- gist sobre tsrange é nativo do Postgres, sem extensão. (Se um dia
-- entrar mais alguém atendendo, aí sim: EXCLUDE (profissional_id WITH =,
-- periodo WITH &&) passa a exigir CREATE EXTENSION btree_gist.)
ALTER TABLE public.agendamentos
  DROP CONSTRAINT IF EXISTS ag_sem_sobreposicao;
ALTER TABLE public.agendamentos
  ADD CONSTRAINT ag_sem_sobreposicao
  EXCLUDE USING gist (periodo WITH &&) WHERE (status <> 'cancelado');

CREATE INDEX IF NOT EXISTS idx_agendamentos_data_status
  ON public.agendamentos(data, status);


-- ============================================================
-- PARTE 7 — Perfis: papel, bloqueio de cliente, faltas
-- ============================================================
-- Aposenta o ADMIN_PASSWORD compartilhado do .env. Quem atende passa a
-- ter conta de verdade, com papel.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS papel     text    NOT NULL DEFAULT 'cliente',
  ADD COLUMN IF NOT EXISTS bloqueado boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS faltas    int     NOT NULL DEFAULT 0;

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_papel_check;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_papel_check CHECK (papel IN ('cliente', 'profissional'));

CREATE INDEX IF NOT EXISTS idx_profiles_papel ON public.profiles(papel)
  WHERE papel <> 'cliente';


-- ============================================================
-- PARTE 8 — A regra de horário, em um lugar só
-- ============================================================

-- ── janela_do_dia: a que horas abre e fecha nesta data ──
-- Sem linha de retorno = fechado.
CREATE OR REPLACE FUNCTION public.janela_do_dia(p_data date)
RETURNS TABLE (abre time, fecha time)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_h public.horario_semana%ROWTYPE;
  v_e public.agenda_excecoes%ROWTYPE;
BEGIN
  SELECT * INTO v_h FROM public.horario_semana
   WHERE dow = EXTRACT(DOW FROM p_data)::smallint;
  SELECT * INTO v_e FROM public.agenda_excecoes WHERE data = p_data;

  -- "não abro nesse dia" encerra o assunto
  IF v_e.id IS NOT NULL AND v_e.fechado THEN RETURN; END IF;

  -- dia normalmente fechado e sem exceção que o abra
  IF NOT COALESCE(v_h.aberto, false) AND v_e.id IS NULL THEN RETURN; END IF;

  abre  := COALESCE(v_e.abre,  v_h.abre);
  fecha := COALESCE(v_e.fecha, v_h.fecha);

  -- exceção que só mexe em um dos lados de um dia fechado fica incompleta
  IF abre IS NULL OR fecha IS NULL OR fecha <= abre THEN RETURN; END IF;

  RETURN NEXT;
END $$;


-- ── bloqueios_do_dia: avulsos + recorrentes vigentes, já expandidos ──
CREATE OR REPLACE FUNCTION public.bloqueios_do_dia(p_data date)
RETURNS TABLE (
  id uuid, titulo text, hora_inicio time, hora_fim time,
  telefone text, recorrente boolean
)
LANGUAGE sql STABLE AS $$
  SELECT b.id, b.titulo, b.hora_inicio, b.hora_fim, b.telefone, false
    FROM public.bloqueios b
   WHERE b.data = p_data
  UNION ALL
  SELECT b.id, b.titulo, b.hora_inicio, b.hora_fim, b.telefone, true
    FROM public.bloqueios b
   WHERE b.dow = EXTRACT(DOW FROM p_data)::smallint
     AND (b.vigencia_inicio IS NULL OR p_data >= b.vigencia_inicio)
     AND (b.vigencia_fim    IS NULL OR p_data <= b.vigencia_fim)
     AND NOT EXISTS (
           SELECT 1 FROM public.bloqueios_excecoes x
            WHERE x.bloqueio_id = b.id AND x.data = p_data
         );
$$;


-- ── slots_do_dia: A FONTE ÚNICA DA VERDADE ──
-- O site chama isto para desenhar os horários. criar_agendamento()
-- valida contra as mesmas regras. Não existe caminho em que a tela
-- ofereça um horário que a gravação recusa.
CREATE OR REPLACE FUNCTION public.slots_do_dia(p_data date, p_servico text DEFAULT NULL)
RETURNS TABLE (hora time, livre boolean, motivo text)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_abre  time;
  v_fecha time;
  v_dur   int;
  v_cfg   public.agenda_config%ROWTYPE;
  v_agora timestamp;
BEGIN
  SELECT * INTO v_cfg FROM public.agenda_config WHERE id = 1;

  SELECT j.abre, j.fecha INTO v_abre, v_fecha FROM public.janela_do_dia(p_data) j;
  IF v_abre IS NULL THEN RETURN; END IF;   -- dia fechado: nenhum slot

  IF p_servico IS NULL THEN
    v_dur := v_cfg.slot_min;
  ELSE
    SELECT s.duracao_min INTO v_dur
      FROM public.servicos s WHERE s.nome = p_servico AND s.ativo;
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
             AND a.periodo && tsrange(g.inicio, g.fim, '[)')
        ) AS ocupado
    ) f
   ORDER BY g.h;
END $$;


-- ── resumo_do_mes: alimenta o calendário numa chamada só ──
-- Sem isto o site faria ~30 chamadas de slots_do_dia para desenhar um
-- mês. Devolve, por dia, se abre e quantos horários sobraram — o que
-- permite pintar "fechado", "lotado" e "tem vaga" com cores distintas.
CREATE OR REPLACE FUNCTION public.resumo_do_mes(
  p_ano int, p_mes int, p_servico text DEFAULT NULL
)
RETURNS TABLE (data date, aberto boolean, livres int, total int)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_inicio date := make_date(p_ano, p_mes, 1);
  v_fim    date := (make_date(p_ano, p_mes, 1) + interval '1 month' - interval '1 day')::date;
  d        date;
BEGIN
  FOR d IN SELECT gs::date FROM generate_series(v_inicio, v_fim, interval '1 day') gs LOOP
    SELECT count(*) FILTER (WHERE s.livre)::int, count(*)::int
      INTO livres, total
      FROM public.slots_do_dia(d, p_servico) s;

    data   := d;
    aberto := total > 0;   -- sem grade = dia fechado; grade cheia = aberto com livres = 0
    RETURN NEXT;
  END LOOP;
END $$;


-- ============================================================
-- PARTE 9 — Criação atômica de agendamento
-- ============================================================
-- Checagem e gravação na MESMA transação, com trava por data.
-- Substitui o SELECT-depois-INSERT de routes/agendamentos.js, que
-- deixava passar duplicata quando dois pedidos chegavam juntos.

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
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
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
  SELECT * INTO v_cfg FROM public.agenda_config WHERE id = 1;
  v_agora := now() AT TIME ZONE 'America/Sao_Paulo';

  -- Serializa tentativas concorrentes para a mesma data. Solto no fim
  -- da transação, automaticamente.
  PERFORM pg_advisory_xact_lock(hashtext(p_data::text));

  IF coalesce(btrim(p_nome), '') = '' THEN RAISE EXCEPTION 'NOME_OBRIGATORIO'; END IF;

  -- Cliente que quem atende bloqueou não agenda mais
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

  -- Limites que valem para o cliente, mas não para quem atende:
  -- ele precisa poder encaixar em cima da hora e remarcar o que quiser.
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

    -- Anti-trote: teto de agendamentos futuros em aberto por conta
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

  -- Comparação em espaço de timestamp, nunca time + interval:
  -- 23:30 + 60min daria a volta para 00:30 e passaria batido.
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

  INSERT INTO public.agendamentos
    (user_id, nome, telefone, servico, data, horario, duracao_min, origem, observacao)
  VALUES
    (p_user_id, btrim(p_nome), btrim(p_telefone), p_servico,
     p_data, p_horario, v_dur, p_origem, p_observacao)
  RETURNING * INTO v_novo;

  RETURN v_novo;

EXCEPTION
  -- Rede de segurança: se outra transação gravou primeiro, a constraint
  -- EXCLUDE dispara aqui e vira um erro que o Worker sabe traduzir.
  WHEN exclusion_violation THEN
    RAISE EXCEPTION 'SLOT_OCUPADO';
END $$;


-- ── remarcar_agendamento: mesma validação, para quem atende editar ──
CREATE OR REPLACE FUNCTION public.remarcar_agendamento(
  p_id      uuid,
  p_data    date,
  p_horario time,
  p_servico text
)
RETURNS public.agendamentos
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_dur    int;
  v_abre   time;
  v_fecha  time;
  v_inicio timestamp;
  v_fim    timestamp;
  v_novo   public.agendamentos;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_data::text));

  SELECT s.duracao_min INTO v_dur
    FROM public.servicos s WHERE s.nome = p_servico AND s.ativo;
  IF v_dur IS NULL THEN RAISE EXCEPTION 'SERVICO_INVALIDO'; END IF;

  v_inicio := p_data + p_horario;
  v_fim    := v_inicio + make_interval(mins => v_dur);

  SELECT j.abre, j.fecha INTO v_abre, v_fecha FROM public.janela_do_dia(p_data) j;
  IF v_abre IS NULL THEN RAISE EXCEPTION 'DIA_FECHADO'; END IF;
  IF v_inicio < (p_data + v_abre) OR v_fim > (p_data + v_fecha) THEN
    RAISE EXCEPTION 'FORA_DO_HORARIO';
  END IF;

  UPDATE public.agendamentos
     SET data = p_data, horario = p_horario,
         servico = p_servico, duracao_min = v_dur
   WHERE id = p_id
  RETURNING * INTO v_novo;

  IF v_novo.id IS NULL THEN RAISE EXCEPTION 'NAO_ENCONTRADO'; END IF;

  RETURN v_novo;

EXCEPTION
  WHEN exclusion_violation THEN
    RAISE EXCEPTION 'SLOT_OCUPADO';
END $$;


-- ── conflitos_do_bloqueio: avisa antes de criar reserva por cima ──
-- Usado pelo gerenciador para listar agendamentos que colidem com um
-- bloqueio recorrente que quem atende está prestes a criar.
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
   WHERE a.status <> 'cancelado'
     AND a.data >= (now() AT TIME ZONE 'America/Sao_Paulo')::date
     AND (p_data IS NULL OR a.data = p_data)
     AND (p_dow  IS NULL OR EXTRACT(DOW FROM a.data)::smallint = p_dow)
     AND (p_vigencia_inicio IS NULL OR a.data >= p_vigencia_inicio)
     AND (p_vigencia_fim    IS NULL OR a.data <= p_vigencia_fim)
     AND a.periodo && tsrange(a.data + p_hora_inicio, a.data + p_hora_fim, '[)')
   ORDER BY a.data, a.horario;
$$;


-- ── clientes_sumidos: quem não aparece há muito tempo ──
-- Alimenta a fila de recuperação no gerenciador. Considera sumido
-- quem tem atendimento passado antigo E nenhum horário marcado à
-- frente — quem já remarcou não deve ser cutucado.
CREATE OR REPLACE FUNCTION public.clientes_sumidos(p_dias int DEFAULT 30)
RETURNS TABLE (user_id uuid, nome text, telefone text, ultima_data date, dias_sem_vir int)
LANGUAGE sql STABLE AS $$
  WITH hoje AS (
    SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date AS d
  ),
  ultima AS (
    SELECT a.user_id, max(a.data) AS quando
      FROM public.agendamentos a, hoje
     WHERE a.user_id IS NOT NULL
       AND a.status <> 'cancelado'
       AND a.data <= hoje.d
     GROUP BY a.user_id
  )
  SELECT u.user_id, p.nome, p.telefone, u.quando, (hoje.d - u.quando)::int
    FROM ultima u
    JOIN public.profiles p ON p.id = u.user_id
   CROSS JOIN hoje
   WHERE (hoje.d - u.quando) >= p_dias
     AND p.papel = 'cliente'
     AND NOT p.bloqueado
     AND NOT EXISTS (
           SELECT 1 FROM public.agendamentos f
            WHERE f.user_id = u.user_id
              AND f.status = 'agendado'
              AND f.data > hoje.d
         )
   ORDER BY u.quando;
$$;


-- ============================================================
-- PARTE 10 — Row Level Security
-- ============================================================
-- O Worker usa service_role e ignora RLS. O navegador só fala com o
-- Supabase para login — nunca lê tabela direto. Então o padrão aqui é
-- negar tudo, como defesa em profundidade.

ALTER TABLE public.agenda_config      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.servicos           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.horario_semana     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agenda_excecoes    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bloqueios          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bloqueios_excecoes ENABLE ROW LEVEL SECURITY;
-- Sem nenhuma POLICY criada, anon e authenticated não leem nada.

-- As policies antigas de agendamentos permitiam ao cliente ler linhas
-- com user_id NULL e inserir direto. Some tudo: agendamento agora passa
-- obrigatoriamente pelo Worker.
DROP POLICY IF EXISTS "agendamentos_select_own" ON public.agendamentos;
DROP POLICY IF EXISTS "agendamentos_insert_own" ON public.agendamentos;
DROP POLICY IF EXISTS "agendamentos_update_own" ON public.agendamentos;
DROP POLICY IF EXISTS "agendamentos_delete_own" ON public.agendamentos;

-- profiles também fica sem policy. Uma versão anterior deste arquivo
-- criava profiles_select_own/profiles_update_own para o cliente cuidar
-- do próprio perfil, e o UPDATE tinha um erro grave:
--
--   WITH CHECK (... AND NOT bloqueado)
--
-- WITH CHECK valida a linha NOVA, então gravar bloqueado = false
-- SATISFAZIA a condição — cliente bloqueado se desbloqueava com um
-- PATCH direto usando a anon key, que é pública.
--
-- O navegador não precisa de acesso a tabela nenhuma: fala só com o
-- Worker, que usa service_role. Ver migration 007.
DROP POLICY IF EXISTS "profiles_select_own" ON public.profiles;
DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;


-- ============================================================
-- PARTE 11 — Limpeza do que saiu de escopo
-- ============================================================
-- Stripe e assinaturas foram removidos do produto. As tabelas ficam,
-- para não perder histórico, mas param de ser usadas.
-- Para apagar de vez, depois de conferir que não faz falta:
--
--   DROP TABLE IF EXISTS public.assinantes;
--   DROP TABLE IF EXISTS public.dias_bloqueados;   -- migrada na Parte 4
--
-- expo_push_token em profiles idem: o app está parado, a coluna fica.


-- ============================================================
-- DEPOIS DE RODAR — promova sua conta a profissional
-- ============================================================
-- 1. Cadastre-se pelo site com o email da Giovanna Lash
-- 2. Rode:
--
--   UPDATE public.profiles SET papel = 'profissional'
--    WHERE id = (SELECT id FROM auth.users WHERE email = 'SEU_EMAIL');
--
-- 3. Configure o WhatsApp que recebe os agendamentos:
--
--   UPDATE public.agenda_config SET whatsapp_profissional = '5531999999999';
-- ============================================================
