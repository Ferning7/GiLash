-- Espelha o estado REAL de produção antes da migration 003, conferido
-- no banco em 25/08/2026: colunas observacao/origem já presentes, com
-- `origem` guardando o rótulo antigo 'cliente', e a view
-- horarios_ocupados pendurada na tabela.
--
-- (O caminho em que essas colunas ainda não existem é coberto por
-- instalacao.test.mjs, onde o 000 cria a tabela sem elas.)

CREATE SCHEMA IF NOT EXISTS auth;

-- Stub do auth.users do Supabase. raw_user_meta_data guarda o que o
-- site manda no cadastro (nome, telefone) e é de onde o gatilho e o
-- backfill de perfis leem — sem ela, o 000 falha aqui.
CREATE TABLE auth.users (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email              text UNIQUE,
  raw_user_meta_data jsonb DEFAULT '{}'::jsonb
);

-- Stub do auth.uid() do Supabase
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;

-- SEM ON DELETE CASCADE, de propósito: é assim que a tabela está no
-- banco real, porque foi criada na mão pelo painel do Supabase e não
-- pela migration. O efeito prático é que apagar um cliente falha com
-- "violates foreign key constraint" — o 000 precisa reparar isso.
CREATE TABLE public.profiles (
  id              uuid PRIMARY KEY REFERENCES auth.users(id),
  nome            text NOT NULL,
  telefone        text,
  expo_push_token text,
  created_at      timestamptz DEFAULT now()
);

CREATE TABLE public.agendamentos (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome       text NOT NULL,
  telefone   text,
  servico    text NOT NULL,
  data       date NOT NULL,
  horario    time NOT NULL,
  status     text NOT NULL DEFAULT 'agendado'
             CHECK (status IN ('agendado', 'concluido', 'cancelado')),
  user_id    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  observacao text,
  origem     text,          -- texto livre; o sistema antigo gravava 'cliente'
  created_at timestamptz DEFAULT now()
);

-- View que o sistema antigo usava para expor horários ocupados sem
-- vazar dados pessoais. Precisa sobreviver à migration, que acrescenta
-- coluna gerada na tabela embaixo dela.
CREATE VIEW public.horarios_ocupados AS
  SELECT data, horario FROM public.agendamentos WHERE status <> 'cancelado';

CREATE TABLE public.dias_bloqueados (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  data       date NOT NULL UNIQUE,
  motivo     text,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE public.assinantes (
  id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  telefone text UNIQUE NOT NULL,
  nome     text,
  user_id  uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

-- Estado real de RLS conferido no banco em 25/08/2026:
--
--   profiles      → RLS LIGADO  (com a anon key devolve vazio)
--   agendamentos  → RLS DESLIGADO ⚠️  (devolvia as linhas de verdade)
--
-- O 001_user_accounts.sql previa policies em agendamentos, mas elas
-- nunca chegaram a existir neste banco. Como a anon key é pública,
-- nome e telefone de cliente ficavam legíveis por qualquer visitante.
-- Reproduzir isso aqui é o que permite testar o conserto da 004.
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "profiles_select_own" ON public.profiles FOR SELECT USING (id = auth.uid());
CREATE POLICY "profiles_update_own" ON public.profiles FOR UPDATE USING (id = auth.uid());
-- agendamentos fica deliberadamente SEM RLS e SEM policy

-- ── Dados pré-existentes, como num banco em uso ──
INSERT INTO auth.users (id, email) VALUES
  ('11111111-1111-1111-1111-111111111111', 'cliente1@teste.com'),
  ('22222222-2222-2222-2222-222222222222', 'cliente2@teste.com'),
  ('33333333-3333-3333-3333-333333333333', 'profissional@teste.com');

INSERT INTO public.profiles (id, nome, telefone) VALUES
  ('11111111-1111-1111-1111-111111111111', 'Cliente Um',  '31911111111'),
  ('22222222-2222-2222-2222-222222222222', 'Cliente Dois', '31922222222'),
  ('33333333-3333-3333-3333-333333333333', 'Profissional',     '31933333333');

-- Agendamentos como os que existem de verdade: origem 'cliente' (rótulo
-- que a restrição nova não aceita) e um deles anônimo, sem user_id.
INSERT INTO public.agendamentos (nome, telefone, servico, data, horario, user_id, origem) VALUES
  ('Cliente Antigo',   '31900000000', 'Corte Masculino', '2020-01-15', '10:00', NULL, 'cliente'),
  ('Matheus Fernandes','31999999999', 'Corte & Barba',   '2020-01-16', '12:30',
   '11111111-1111-1111-1111-111111111111', 'cliente'),
  -- valor esquisito qualquer: a normalização não pode depender de
  -- conhecer a lista de rótulos antigos
  ('Origem Estranha',  '31988888888', 'Barba',           '2020-01-17', '09:00', NULL, 'whatsapp-bot');

-- Dia bloqueado que precisa migrar para agenda_excecoes
INSERT INTO public.dias_bloqueados (data, motivo) VALUES
  ('2026-12-25', 'Natal');
