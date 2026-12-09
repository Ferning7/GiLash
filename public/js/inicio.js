// Porta de entrada da agenda.
//
// O servidor nunca vê o #fragmento da URL — ele não é enviado na
// requisição. Então links do Supabase (recuperação de senha,
// confirmação de email) só podem ser encaminhados aqui, no navegador.

const frag = new URLSearchParams(location.hash.slice(1));

// Qualquer coisa que o Supabase devolva no fragmento pertence a /entrar,
// que é a única tela que sabe tratar recuperação e erro de link.
const ehDoAuth = frag.has('access_token') || frag.has('error_description')
              || frag.has('error') || frag.has('type');

// replace() e não href: a raiz não deve ficar no histórico, senão o
// botão "voltar" traz a pessoa para cá e ela roda em círculo.
location.replace(ehDoAuth ? `/entrar${location.hash}` : '/agendar');
