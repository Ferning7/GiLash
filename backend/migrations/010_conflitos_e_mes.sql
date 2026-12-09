-- ============================================================
-- Migration 010 — Conflitos ao fechar o dia + visão do mês
-- Executar no SQL Editor do Supabase Dashboard
-- ============================================================
--
-- O BURACO QUE ESTA MIGRATION FECHA
--
-- Criar uma reserva fixa por cima de alguém já avisava, via
-- conflitos_do_bloqueio(). Fechar o dia inteiro — o caso mais
-- destrutivo dos dois — não avisava nada: o dia sumia do calendário
-- do cliente e os agendamentos daquele dia continuavam `agendado`.
-- A pessoa via "confirmado" na conta dela e batia numa porta fechada.
--
-- conflitos_das_datas() responde "quem eu quebro se aplicar isso",
-- para o gerenciador perguntar antes de gravar.
--
-- Vale para os DOIS modos de alteração:
--   fechar o dia      → todo mundo daquele dia
--   encurtar o dia    → só quem fica fora da janela nova
-- O segundo é o "saio mais cedo hoje", que silenciosamente deixava
-- o cliente das 18h marcado num dia que agora acaba às 17h.
-- ============================================================

-- ── conflitos_das_datas ──────────────────────────────────────
-- p_abre/p_fecha nulos = dia fechado, então tudo conflita.
-- Com janela, conflita quem começa antes de abrir ou termina depois
-- de fechar.
--
-- A comparação é em espaço de TIMESTAMP (data + hora), nunca
-- `time + interval`: um atendimento das 23:40 com 30min daria a volta
-- na meia-noite e passaria batido como se coubesse no dia.

DROP FUNCTION IF EXISTS public.conflitos_das_datas(date[], time, time);

CREATE OR REPLACE FUNCTION public.conflitos_das_datas(
  p_datas date[],
  p_abre  time DEFAULT NULL,
  p_fecha time DEFAULT NULL
)
RETURNS TABLE (
  id       uuid,
  data     date,
  horario  time,
  nome     text,
  telefone text,
  servico  text,
  user_id  uuid
)
LANGUAGE sql STABLE AS $$
  SELECT a.id, a.data, a.horario, a.nome, a.telefone, a.servico, a.user_id
    FROM public.agendamentos a
   WHERE a.status = 'agendado'
     AND a.data = ANY (p_datas)
     -- Passado não é conflito: não adianta avisar quem já veio ontem.
     AND (a.data + a.horario) >= (now() AT TIME ZONE 'America/Sao_Paulo')
     AND (
           -- dia fechado: ninguém escapa
           p_abre IS NULL OR p_fecha IS NULL
           -- janela nova: fora dela, de um lado ou do outro
           OR lower(a.periodo) <  (a.data + p_abre)
           OR upper(a.periodo) >  (a.data + p_fecha)
         )
   ORDER BY a.data, a.horario;
$$;


-- ── mes_do_profissional: o mês inteiro numa chamada ──────────────
-- resumo_do_mes() existe, mas responde a pergunta do CLIENTE
-- ("dá para agendar nesse dia?"). Quem atende precisa de outra:
-- "como está cada dia do meu mês?" — quantos marcados, quantos
-- atendidos, o que fechei e por quê.

DROP FUNCTION IF EXISTS public.mes_do_profissional(int, int);

CREATE OR REPLACE FUNCTION public.mes_do_profissional(p_ano int, p_mes int)
RETURNS TABLE (
  data       date,
  aberto     boolean,
  agendados  int,
  atendidos  int,
  livres     int,
  reservas   int,
  alterado   boolean,   -- exceção de horário (não de fechamento)
  motivo     text
)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_inicio date := make_date(p_ano, p_mes, 1);
  v_fim    date := (make_date(p_ano, p_mes, 1) + interval '1 month' - interval '1 day')::date;
  d        date;
  v_exc    public.agenda_excecoes%ROWTYPE;
  v_total  int;
BEGIN
  FOR d IN SELECT gs::date FROM generate_series(v_inicio, v_fim, interval '1 day') gs LOOP
    SELECT count(*) FILTER (WHERE s.livre)::int, count(*)::int
      INTO livres, v_total
      FROM public.slots_do_dia(d, NULL) s;

    SELECT count(*) FILTER (WHERE a.status = 'agendado')::int,
           count(*) FILTER (WHERE a.status = 'concluido')::int
      INTO agendados, atendidos
      FROM public.agendamentos a
     WHERE a.data = d AND a.status <> 'cancelado';

    SELECT count(*)::int INTO reservas
      FROM public.bloqueios_do_dia(d);

    SELECT * INTO v_exc FROM public.agenda_excecoes e WHERE e.data = d;

    data     := d;
    aberto   := v_total > 0;
    alterado := v_exc.data IS NOT NULL AND NOT v_exc.fechado;
    motivo   := v_exc.motivo;

    RETURN NEXT;
  END LOOP;
END $$;


DO $$
BEGIN
  RAISE NOTICE 'conflitos_das_datas() e mes_do_profissional() criadas.';
END $$;
