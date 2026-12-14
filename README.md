# Giovanna Lash — Sistema de Agenda

Sistema de agendamento da Giovanna Lash, em **Cloudflare Workers** com
**Supabase** como banco.

O foco é um só: **a agenda**. Quem atende controla horário de funcionamento,
fecha dias, muda o horário de uma data específica e reserva horários fixos
de mensalistas. O cliente só agenda logado.

---

## Como está montado

```
gilash-agenda
  páginas em public/  ── asset (não gasta cota)
  /api/*              ── Worker (Hono)
     │
     ▼
  Supabase (Postgres)
    └─ slots_do_dia()  ← a regra de horário mora aqui
  Cron 08:00 BRT → email da agenda de amanhã (Brevo)
```

**A regra de horário existe em um lugar só.** A função Postgres
`slots_do_dia(data, servico)` decide quais horários existem e quais estão
livres. O endpoint que desenha a tela e a função que grava o agendamento
chamam a mesma função — a tela não tem como oferecer um horário que a
gravação recusa.

**Agendamento duplicado é impossível.** Não por validação de código, mas
por constraint no banco:

```sql
EXCLUDE USING gist (periodo WITH &&) WHERE (status <> 'cancelado')
```

Dois pedidos no mesmo milissegundo: o Postgres rejeita o segundo, sempre.

---

## Colocar no ar

### 1. Supabase

Crie um projeto em [supabase.com](https://supabase.com) (plano gratuito serve).
No **SQL Editor**, cole e rode nesta ordem:

| # | Arquivo | O que faz |
|---|---|---|
| 1 | `000_instalacao.sql` | perfis, agendamentos e o gatilho que cria o perfil no cadastro |
| 2 | `003_agenda_v2.sql` | a agenda inteira: serviços, horários, exceções, reservas fixas e as regras |
| 3 | `004_limpeza_e_rls.sql` | liga o RLS em todas as tabelas e remove o que saiu de escopo |
| 4 | `005_policies.sql` | remove todas as policies — o navegador não lê tabela nenhuma |
| 5 | `006_calendario_e_limite.sql` | calendário distingue dia encerrado de lotado; limite de 1 horário em aberto |
| 6 | `007_corrige_policy_perfil.sql` | fecha a policy que deixava cliente bloqueado se desbloquear |
| 7 | `008_contato.sql` | endereço e Instagram do rodapé |
| 8 | `009_resumo_mensal.sql` | números do mês no gerenciador |
| 9 | `010_conflitos_e_mes.sql` | aviso ao fechar dia com gente marcada; calendário do mês |
| 10 | `011_fecha_funcoes.sql` | **segurança:** só o Worker executa as funções do banco |
| 11 | `012_correcoes_revisao.sql` | correções da revisão de outubro/2026 |
| 12 | `013_vocabulario_gilash.sql` | troca os nomes da época da barbearia (`papel = 'profissional'`); em banco novo não muda nada |

Todos ficam em `backend/migrations/`. Pular um número quebra o seguinte:
o gerenciador chama funções que só existem a partir da `009` e da `010`,
e sem a `011` qualquer pessoa com a chave pública consegue criar
agendamentos direto no banco, sem login.

> **Banco que já tinha a versão antiga do sistema:** se a tabela
> `agendamentos` já existir (Table Editor mostra ela), comece pela `003` —
> ela detecta a `dias_bloqueados` antiga e migra os bloqueios sozinha.
> Rodar a `000` num banco que já tem as tabelas é inofensivo: tudo nela é
> `IF NOT EXISTS` / `OR REPLACE`. Na dúvida, rode desde a `000`.
>
> O `000` também **cria perfil para contas que já existem em `auth.users`**.
> Isso importa ao restaurar um projeto pausado: o Auth volta com os
> usuários, mas o schema `public` pode voltar vazio — e sem perfil não dá
> nem para promover alguém a profissional.
>
> `001_user_accounts.sql` fica só como registro histórico: ele faz `ALTER`
> em tabelas que só existiam no projeto antigo, e não roda em banco novo.

> Em **Authentication → Providers → Email**, deixe *Confirm email* ligado.
> Em **URL Configuration**, aponte *Site URL* para o endereço do site e
> adicione `https://SEU-SITE/entrar` em *Redirect URLs* — é para onde o
> link de recuperação de senha volta.

Anote em **Project Settings → API**: `Project URL`, `anon key` e `service_role key`.

### 2. Segredos do Worker

```bash
npx wrangler secret put SUPABASE_URL
```

Repita para cada um:

| Segredo | De onde vem |
|---|---|
| `SUPABASE_URL` | Project Settings → API |
| `SUPABASE_ANON_KEY` | idem (pública, usada no login) |
| `SUPABASE_SERVICE_KEY` | idem (**secreta** — nunca no frontend) |
| `BREVO_API_KEY` | [brevo.com](https://brevo.com) → SMTP & API (300 emails/dia grátis) |
| `PROFISSIONAL_EMAIL` | email que recebe os avisos |
| `TELEGRAM_TOKEN` | opcional: robô de alertas, criado no @BotFather |
| `TELEGRAM_CHAT_ID` | opcional: chat que recebe os alertas (`node scripts/telegram-chat-id.mjs` descobre) |
| `TELEGRAM_CHAT_ID_GIOVANNA` | opcional: chat da Giovanna, recebe novo agendamento, cancelamento e a agenda do dia |
| `ALERTA_EMAIL` | opcional: email que recebe os alertas de erro |

`SITE_URL` (endereço da agenda) e `VITRINE_URL` (endereço de uma landing, se houver — vazio esconde o link) não são
segredos — ficam em `[vars]` no `wrangler.toml`. Ajuste os dois ao publicar.

### 3. Publicar

```bash
npm install
npm run deploy
```

### 4. Virar profissional

Cadastre-se pelo site com o email da Giovanna Lash, confirme o email, e rode no
SQL Editor:

```sql
UPDATE public.profiles SET papel = 'profissional'
 WHERE id = (SELECT id FROM auth.users WHERE email = 'SEU_EMAIL');
```

Depois entre em `/gerenciador` → **Ajustes** e preencha o WhatsApp da
Giovanna Lash. Sem ele, o botão de confirmação do cliente não aparece.

---

## Rodar localmente

Crie um `.dev.vars` na raiz (já ignorado pelo git) com as mesmas chaves
da tabela acima, e:

```bash
npm run dev
```

Sobe a agenda em `http://localhost:8787` — páginas e API juntas, como em
produção.

Para testar o cron sem esperar as 8h:

```bash
npm run cron:test
```

### Ambiente de teste isolado

`DB_SCHEMA=test` faz o Worker usar um schema separado, sem tocar nos dados
reais. Gere a variante da migration com:

```bash
npm run gen:test
```

> Isto substituiu o antigo `TABLE_PREFIX`, que não funciona mais: o nome da
> tabela agora aparece dentro de funções SQL, onde prefixo em string não
> alcança.

---

## Testes

```bash
npm test
```

Sobe um Postgres 18 real em WebAssembly (PGlite) e exercita **os dois
caminhos de instalação**, porque é fácil consertar um e quebrar o outro:

- `instalacao.test.mjs` — banco vazio: `000` → `003`, cadastro criando
  perfil, agenda funcionando na hora, e rodar de novo sem duplicar nada
- `agenda.test.mjs` — banco que já estava em uso: grade da semana,
  exceções de dia, reservas de mensalista, limites anti-trote e a trava
  de duplicidade

Roda offline, em segundos, sem tocar no Supabase. Rode sempre que mexer
em qualquer arquivo de `backend/migrations/`.

---

## Estrutura

```
wrangler.toml         Worker da AGENDA: script, assets e cron

backend/
  index.js            rotas + handler do cron
  cron.js             rotina diária (email da agenda de amanhã)
  lib/                db, auth, erros, email (Brevo), whatsapp, datas
  routes/
    publico.js        /api/config, /api/agenda/*   (sem login)
    agendamentos.js   /api/agendamentos/*          (cliente logado)
    gerenciador.js    /api/gerenciador/*           (papel = profissional)
  migrations/         SQL — 003 é a agenda inteira
  tests/              suíte com PGlite

public/               páginas da agenda
  entrar.html         login, cadastro, recuperação
  agendar.html        fluxo de agendamento
  minha-conta.html    histórico do cliente
  gerenciador.html    painel da Giovanna Lash
  _headers            CSP fechado (nada externo)

```

---

## WhatsApp

O envio é **assistido**: o sistema monta a mensagem e um link `wa.me`,
e a pessoa toca para enviar. Custo zero e sem cadastro na Meta.

- **Cliente**, ao confirmar: botão que manda a confirmação para quem atende
- **Giovanna Lash**, na aba WhatsApp: fila de lembretes de amanhã e fila de
  clientes sem aparecer há mais de 30 dias, cada um com a mensagem pronta

Automatizar o envio exige a Cloud API oficial da Meta, que cobra por mensagem
e pede um número dedicado. Todo o envio passa por `backend/lib/whatsapp.js` —
trocar significa mexer só nesse arquivo.

---

## Fora de escopo

- **Stripe e assinaturas**: removidos.
