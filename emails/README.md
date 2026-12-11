# Emails do Supabase Auth

Os emails que o Supabase manda sozinho — confirmação de cadastro e
recuperação de senha — vêm com um texto padrão bem cru. Estes arquivos
substituem o HTML deles pela identidade da Giovanna Lash.

## Como aplicar

No painel do Supabase: **Authentication → Email Templates**.

| Aba do painel | Arquivo | Subject heading |
|---|---|---|
| **Confirm signup** | `confirmar-cadastro.html` | `Confirme seu email — Giovanna Lash` |
| **Reset Password** | `recuperar-senha.html` | `Redefinir sua senha — Giovanna Lash` |

Cole o conteúdo do arquivo no campo **Message body** e salve. Pode
colar com os comentários `<!-- ... -->` — eles não aparecem no email.

As outras abas (Magic Link, Invite, Change Email, Reauthentication) não
são usadas por este sistema.

## Antes de confiar no visual, um aviso sobre entrega

O SMTP padrão do Supabase é **só para desenvolvimento**: poucas
mensagens por hora, e o remetente é um domínio genérico que vai direto
para spam com frequência.

Para valer em produção, configure SMTP próprio em
**Project Settings → Auth → SMTP Settings**. A mesma conta Brevo que o
Worker usa para os avisos a quem atende serve aqui — um cadastro resolve
os dois.

Um email de confirmação que cai no spam é um cliente que não se
cadastra. Isso pesa mais que o desenho.

## Por que o HTML parece antiquado

Email não é página web:

- **Outlook** renderiza com o motor do Word — sem flexbox, sem grid
- **Gmail** remove a tag `<style>`, então `class` não funciona
- Vários clientes ignoram o `background` do `<body>`

Daí: tabelas para layout, `style` inline em cada tag, largura fixa, e
cor de fundo repetida em cada célula. O botão é uma tabela porque `<a>`
com `padding` perde a área clicável no Outlook.

Os dois trazem também o link em texto puro, para quem usa cliente que
bloqueia botão.

## Conferindo depois de mexer

Se editar os arquivos, vale checar o que costuma quebrar:

- tags balanceadas (uma `</td>` sobrando desmonta o layout inteiro)
- `{{ .ConfirmationURL }}` presente — sem ela o email não serve para nada
- nenhum `class=`, `<style>`, `flex` ou `grid`
- abaixo de 102 KB, senão o Gmail corta a mensagem

E teste de verdade: peça uma recuperação de senha para uma conta sua e
abra no celular, que é onde o cliente vai ler.
