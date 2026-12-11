-- ============================================================
-- Giovanna Lash — configuração inicial da agenda
-- Rodar no SQL Editor do Supabase DEPOIS das migrations (até a 014).
-- ============================================================
--
-- Tirado da lista que a Giovanna mandou em dez/2026. Depois daqui,
-- tudo isto se ajusta pelo gerenciador (Ajustes, Serviços, Agenda) —
-- este arquivo é o ponto de partida, não a fonte da verdade.
--
-- É seguro rodar mais de uma vez: atualiza em vez de duplicar.
-- ============================================================

BEGIN;

-- ── Serviços ─────────────────────────────────────────────────
-- Durações: cílios 4h, brow lamination 1h30, designs 1h.
-- A manutenção de cílios segue a regra de cílios (4h) até ela
-- dizer outra coisa.
INSERT INTO public.servicos (nome, preco_str, duracao_min, categoria, ordem, ativo) VALUES
  ('Volume Brasileiro',                'R$ 60', 240, 'principal', 1, true),
  ('Volume Egípcio',                   'R$ 60', 240, 'principal', 2, true),
  ('Volume Rímel',                     'R$ 60', 240, 'principal', 3, true),
  ('Manutenção de Cílios',             'R$ 50', 240, 'principal', 4, true),
  ('Brow Lamination',                  'R$ 70',  90, 'principal', 5, true),
  ('Manutenção Brow Lamination',       'R$ 70',  90, 'principal', 6, true),
  ('Design de Sobrancelhas com Henna', 'R$ 28',  60, 'principal', 7, true),
  ('Design de Sobrancelhas',           'R$ 20',  60, 'principal', 8, true)
ON CONFLICT (nome) DO UPDATE
  SET preco_str   = EXCLUDED.preco_str,
      duracao_min = EXCLUDED.duracao_min,
      categoria   = EXCLUDED.categoria,
      ordem       = EXCLUDED.ordem,
      ativo       = true;

-- ── Horário da semana ────────────────────────────────────────
-- Seg a sex 08:00–16:00. Sábado e domingo só de manhã: 08:00–12:00
-- (o horário exato do fim de semana ainda precisa ser confirmado).
INSERT INTO public.horario_semana (dow, aberto, abre, fecha) VALUES
  (0, true, '08:00', '12:00'),
  (1, true, '08:00', '16:00'),
  (2, true, '08:00', '16:00'),
  (3, true, '08:00', '16:00'),
  (4, true, '08:00', '16:00'),
  (5, true, '08:00', '16:00'),
  (6, true, '08:00', '12:00')
ON CONFLICT (dow) DO UPDATE
  SET aberto = EXCLUDED.aberto, abre = EXCLUDED.abre, fecha = EXCLUDED.fecha;

-- ── Almoço: 12:30–13:00, seg a sex ───────────────────────────
-- Bloqueio recorrente, como uma reserva fixa. Apaga o anterior com
-- o mesmo título para não duplicar ao rodar de novo.
DELETE FROM public.bloqueios WHERE titulo = 'Almoço' AND dow IS NOT NULL;
INSERT INTO public.bloqueios (titulo, hora_inicio, hora_fim, dow, vigencia_inicio)
SELECT 'Almoço', '12:30', '13:00', d, (now() AT TIME ZONE 'America/Sao_Paulo')::date
  FROM unnest(ARRAY[1, 2, 3, 4, 5]::smallint[]) AS d;

-- ── Regras e contato ─────────────────────────────────────────
UPDATE public.agenda_config SET
  slot_min              = 30,      -- horários de 30 em 30 min
  antecedencia_min      = 0,       -- sem antecedência mínima
  dias_futuros_max      = 365,     -- agenda aberta (1 ano à frente)
  max_ativos            = 2,       -- dá para marcar cílios + sobrancelha
  intervalo_min         = 30,      -- 30 min livres entre clientes
  whatsapp_profissional = '5531971329209',
  endereco              = 'Rua Jassol, 36 – Itaipu',
  instagram             = 'giovannatorreslash'
WHERE id = 1;

-- ── Folga programada: 12 a 21 de março de 2027 ───────────────
INSERT INTO public.agenda_excecoes (data, fechado, motivo)
SELECT gs::date, true, 'Folga'
  FROM generate_series('2027-03-12'::date, '2027-03-21'::date, interval '1 day') gs
ON CONFLICT (data) DO UPDATE SET fechado = true, abre = NULL, fecha = NULL, motivo = 'Folga';

COMMIT;
