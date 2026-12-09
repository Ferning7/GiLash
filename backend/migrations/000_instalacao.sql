-- ============================================================
-- Migration 000 — Instalação do zero
-- Executar no SQL Editor do Supabase Dashboard
-- ============================================================
--
-- Use este arquivo em um projeto Supabase NOVO, antes do 003.
--
-- Ele cria as duas tabelas que o sistema precisa como base. No projeto
-- antigo elas tinham sido criadas na mão pelo painel e nunca viraram
-- migration — por isso o 001_user_accounts.sql, que só faz ALTER em
-- cima delas, não roda sozinho num projeto vazio.
--
-- ORDEM EM PROJETO NOVO:   000  →  003
-- ORDEM EM PROJETO ANTIGO: 003   (as tabelas e o 001 já foram aplicados)
--
-- Rodar este arquivo em um banco que já tem as tabelas é inofensivo:
-- tudo aqui é IF NOT EXISTS / OR REPLACE.
-- ============================================================


-- ── 1. Perfis ────────────────────────────────────────────────
-- Espelha auth.users, que é gerenciado pelo Supabase Auth e não pode
-- receber colunas nossas. É aqui que ficam nome, telefone e o papel.

CREATE TABLE IF NOT EXISTS public.profiles (
  id         uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  nome       text NOT NULL,
  telefone   text,
  created_at timestamptz NOT NULL DEFAULT now()
);


-- ── 1b. Reparo: apagar a conta tem que apagar o perfil junto ─
-- CREATE TABLE IF NOT EXISTS acima não corrige uma tabela que já
-- existe. Em bancos onde profiles foi criada na mão pelo painel, a
-- chave estrangeira costuma vir SEM ON DELETE CASCADE — e aí apagar
-- um cliente pelo Supabase falha com "violates foreign key
-- constraint", porque o perfil segura a conta.

DO $$
DECLARE
  v_constraint text;
BEGIN
  SELECT conname INTO v_constraint
    FROM pg_constraint
   WHERE conrelid  = 'public.profiles'::regclass
     AND contype   = 'f'
     AND confrelid = 'auth.users'::regclass
     AND confdeltype <> 'c';        -- 'c' = CASCADE

  IF v_constraint IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.profiles DROP CONSTRAINT %I', v_constraint);
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_id_fkey
      FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;
    RAISE NOTICE 'profiles: chave estrangeira recriada com ON DELETE CASCADE.';
  END IF;
END $$;


-- ── 2. Criação automática do perfil no cadastro ──────────────
-- Quando alguém se cadastra pelo site, o Supabase grava em auth.users.
-- Este gatilho copia nome e telefone (que o site manda em `data`) para
-- profiles, para não existir usuário sem perfil.

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.profiles (id, nome, telefone)
  VALUES (
    NEW.id,
    COALESCE(NULLIF(btrim(NEW.raw_user_meta_data->>'nome'), ''), 'Cliente'),
    NEW.raw_user_meta_data->>'telefone'
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();


-- ── 2b. Perfil de quem já estava cadastrado ──────────────────
-- O gatilho acima só dispara em cadastro NOVO. Contas que já existiam
-- em auth.users — por exemplo depois de restaurar um projeto pausado,
-- em que o Auth volta mas o schema public não — ficariam sem perfil.
-- E sem perfil não dá nem para promover alguém a profissional.

INSERT INTO public.profiles (id, nome, telefone)
SELECT
  u.id,
  COALESCE(
    NULLIF(btrim(u.raw_user_meta_data->>'nome'), ''),
    NULLIF(split_part(COALESCE(u.email, ''), '@', 1), ''),
    'Cliente'
  ),
  NULLIF(btrim(COALESCE(u.raw_user_meta_data->>'telefone', '')), '')
FROM auth.users u
ON CONFLICT (id) DO NOTHING;


-- ── 3. Agendamentos ──────────────────────────────────────────
-- Forma base. A migration 003 acrescenta duracao_min, o intervalo
-- calculado e a trava que impede horário duplicado.
--
-- user_id é nullable de propósito: agendamento que quem atende encaixa
-- manualmente (cliente que ligou) não tem conta vinculada.

CREATE TABLE IF NOT EXISTS public.agendamentos (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome       text NOT NULL,
  telefone   text,
  servico    text NOT NULL,
  data       date NOT NULL,
  horario    time NOT NULL,
  status     text NOT NULL DEFAULT 'agendado'
             CHECK (status IN ('agendado', 'concluido', 'cancelado')),
  user_id    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agendamentos_user_id ON public.agendamentos(user_id);
CREATE INDEX IF NOT EXISTS idx_agendamentos_data    ON public.agendamentos(data);

-- Mesmo reparo aqui, com regra diferente: apagar a conta do cliente
-- NÃO deve apagar o histórico de quem atende. O agendamento fica, só
-- perde o vínculo com a conta — o nome continua na linha.
DO $$
DECLARE
  v_constraint text;
BEGIN
  SELECT conname INTO v_constraint
    FROM pg_constraint
   WHERE conrelid  = 'public.agendamentos'::regclass
     AND contype   = 'f'
     AND confrelid = 'auth.users'::regclass
     AND confdeltype <> 'n';        -- 'n' = SET NULL

  IF v_constraint IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.agendamentos DROP CONSTRAINT %I', v_constraint);
    ALTER TABLE public.agendamentos
      ADD CONSTRAINT agendamentos_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;
    RAISE NOTICE 'agendamentos: chave estrangeira recriada com ON DELETE SET NULL.';
  END IF;
END $$;


-- ── 4. Row Level Security ────────────────────────────────────
-- O Worker usa a service_role e ignora RLS. O navegador nunca lê estas
-- tabelas direto — só fala com o Supabase para login. Então o padrão é
-- negar, e a 003 abre a exceção mínima para o perfil próprio.

ALTER TABLE public.profiles     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agendamentos ENABLE ROW LEVEL SECURITY;


-- ============================================================
-- PRÓXIMO PASSO
-- ============================================================
-- Rode agora o 003_agenda_v2.sql, que traz a agenda inteira:
-- serviços, horário da semana, exceções de dia, reservas de
-- mensalista e a trava contra agendamento duplicado.
-- ============================================================
