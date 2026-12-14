// ── Sessão e autenticação ──
//
// Fala direto com a API REST do Supabase Auth, sem biblioteca. A
// superfície que o site usa é pequena (entrar, cadastrar, recuperar,
// renovar) e assim a página não carrega script de CDN nenhum — o que
// mantém a política de segurança de conteúdo fechada.
//
// A anon key é pública por design: quem protege os dados é o RLS, e
// aqui ela só serve para falar com o endpoint de autenticação.

const CHAVE = 'gilash_sessao';

let cfgCache = null;

/** Configurações do site (serviços, horários, chaves de auth). */
export async function config() {
  if (cfgCache) return cfgCache;
  try {
    const r = await fetch('/api/config');
    if (!r.ok) throw new Error('Não foi possível carregar as configurações.');
    cfgCache = await r.json();
    // Cópia no aparelho: se o sistema cair depois, ainda dá para mostrar
    // o WhatsApp da Giovanna no aviso de instabilidade.
    try {
      const { auth, ...semChave } = cfgCache;
      localStorage.setItem(CHAVE_CFG, JSON.stringify(semChave));
    } catch { /* armazenamento cheio ou bloqueado */ }
    return cfgCache;
  } catch (err) {
    const copia = configGuardada();
    if (copia) return copia;
    throw err;
  }
}

const CHAVE_CFG = 'gilash_config';

/** Última configuração que este aparelho recebeu (sem a parte de login). */
export function configGuardada() {
  try { return JSON.parse(localStorage.getItem(CHAVE_CFG)); } catch { return null; }
}

// ── Sessão no localStorage ──

export function sessao() {
  try { return JSON.parse(localStorage.getItem(CHAVE)); } catch { return null; }
}

export function limparSessao() {
  localStorage.removeItem(CHAVE);
}

function salvarSessao(s) {
  if (!s?.access_token) return;
  localStorage.setItem(CHAVE, JSON.stringify({
    access_token:  s.access_token,
    refresh_token: s.refresh_token,
    expires_at:    s.expires_at ?? Math.floor(Date.now() / 1000) + (s.expires_in ?? 3600),
  }));
}

// ── Chamadas ao Supabase Auth ──

async function chamar(caminho, corpo) {
  const c = await config();
  if (!c.auth?.url || !c.auth?.anonKey) {
    throw new Error('Login indisponível no momento. Tente mais tarde.');
  }

  const r = await fetch(`${c.auth.url}/auth/v1/${caminho}`, {
    method:  'POST',
    headers: { apikey: c.auth.anonKey, 'content-type': 'application/json' },
    body:    JSON.stringify(corpo),
  });

  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(traduzir(j, r.status));
  return j;
}

/** As mensagens do Supabase vêm em inglês — aqui viram português. */
function traduzir(j, status) {
  const msg = String(j?.error_description || j?.msg || j?.message || '').toLowerCase();

  if (msg.includes('invalid login'))        return 'Email ou senha incorretos.';
  if (msg.includes('email not confirmed'))  return 'Confirme seu email antes de entrar. Procure a mensagem que enviamos (veja também o spam).';
  if (msg.includes('already registered') ||
      msg.includes('already been registered')) return 'Esse email já tem cadastro. Tente entrar.';
  if (msg.includes('password') && msg.includes('6'))  return 'A senha precisa ter pelo menos 6 caracteres.';
  if (msg.includes('unable to validate email') ||
      msg.includes('invalid email'))        return 'Esse email não parece válido.';
  if (status === 429)                       return 'Muitas tentativas seguidas. Aguarde alguns minutos.';

  return j?.msg || j?.error_description || 'Não foi possível concluir. Tente novamente.';
}

export async function entrar(email, senha) {
  const s = await chamar('token?grant_type=password', { email: email.trim(), password: senha });
  salvarSessao(s);
  return s;
}

export async function cadastrar({ email, senha, nome, telefone }) {
  // `data` vira raw_user_meta_data, que o trigger handle_new_user lê
  // para criar a linha em profiles.
  return chamar('signup', {
    email: email.trim(),
    password: senha,
    data: { nome: nome.trim(), telefone: (telefone ?? '').trim() },
  });
}

export async function recuperarSenha(email) {
  // Sem redirectTo, o Supabase manda o link para a "Site URL" do
  // projeto — a raiz — e /entrar, que é a única tela capaz de tratar
  // a recuperação, nunca chega a rodar. Apontar explicitamente também
  // deixa o link certo mesmo se a Site URL mudar depois.
  //
  // Este endereço precisa estar em Authentication → URL Configuration →
  // Redirect URLs, senão o Supabase ignora e volta para a Site URL.
  // Na API REST o destino vai na query string (`redirect_to`), não no
  // corpo — `options.redirectTo` é da biblioteca JS, que não usamos.
  const destino = encodeURIComponent(`${location.origin}/entrar`);
  return chamar(`recover?redirect_to=${destino}`, { email: email.trim() });
}

export async function definirNovaSenha(accessToken, senha) {
  const c = await config();
  const r = await fetch(`${c.auth.url}/auth/v1/user`, {
    method:  'PUT',
    headers: {
      apikey:          c.auth.anonKey,
      authorization:   `Bearer ${accessToken}`,
      'content-type':  'application/json',
    },
    body: JSON.stringify({ password: senha }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(traduzir(j, r.status));
  return j;
}

/**
 * Token válido para chamar a API, renovando se estiver perto de expirar.
 * Devolve null quando não há sessão utilizável.
 */
export async function token() {
  const s = sessao();
  if (!s?.access_token) return null;

  const agora = Math.floor(Date.now() / 1000);
  if (s.expires_at - 60 > agora) return s.access_token;

  try {
    const novo = await chamar('token?grant_type=refresh_token', { refresh_token: s.refresh_token });
    salvarSessao(novo);
    return novo.access_token;
  } catch {
    limparSessao();
    return null;
  }
}

export function sair() {
  limparSessao();
  location.href = '/';
}

/**
 * Protege uma página. Sem sessão válida, manda para o login guardando
 * para onde a pessoa queria ir.
 */
export async function exigirLogin({ profissional = false } = {}) {
  const t = await token();
  if (!t) {
    location.href = `/entrar?voltar=${encodeURIComponent(location.pathname)}`;
    return null;
  }

  let r;
  try {
    r = await fetch('/api/agendamentos/eu', { headers: { authorization: `Bearer ${t}` } });
  } catch { r = null; }

  // Sistema fora do ar: a sessão continua valendo. Sair dela mandaria a
  // pessoa para a tela de entrar, e o login também não funcionaria.
  if (!r || r.status === 503) {
    const { avisoInstavel } = await import('./ui.js');
    avisoInstavel();
    return null;
  }

  if (!r.ok) {
    limparSessao();
    location.href = `/entrar?voltar=${encodeURIComponent(location.pathname)}`;
    return null;
  }

  const eu = await r.json();
  if (profissional && eu.papel !== 'profissional') {
    location.href = '/';
    return null;
  }
  return eu;
}
