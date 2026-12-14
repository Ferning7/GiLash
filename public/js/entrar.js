// ── Login, cadastro e recuperação de senha ──

import { entrar, cadastrar, recuperarSenha, definirNovaSenha, token, sessao, config } from './auth.js';
import { toast, mascararTelefone } from './ui.js';

const $ = (id) => document.getElementById(id);

const PAINEIS = {
  login:     { painel: 'painelLogin',     titulo: 'Bem-vinda',     sub: 'Entre na sua conta para agendar seu horário.' },
  cadastro:  { painel: 'painelCadastro',  titulo: 'Criar conta',   sub: 'Leva menos de um minuto. Depois é só escolher o horário.' },
  recuperar: { painel: 'painelRecuperar', titulo: 'Recuperar senha', sub: 'Informe o email da sua conta.' },
  nova:      { painel: 'painelNovaSenha', titulo: 'Nova senha',    sub: 'Escolha uma senha para voltar a acessar sua conta.' },
};

const paraOndeVoltar = () => {
  const destino = new URLSearchParams(location.search).get('voltar');
  // só caminhos internos — nunca redireciona para fora do site
  return destino && /^\/[^/\\]/.test(destino) ? destino : null;
};

function mostrar(qual) {
  for (const [nome, p] of Object.entries(PAINEIS)) {
    $(p.painel).classList.toggle('oculto', nome !== qual);
  }
  $('tituloPagina').textContent = PAINEIS[qual].titulo;
  $('subPagina').textContent    = PAINEIS[qual].sub;
  $('rodapeLogin').classList.toggle('oculto', qual !== 'login');
  esconderAviso();
}

function avisar(texto, tipo = '') {
  const el = $('aviso');
  el.textContent = texto;
  el.className = `aviso ${tipo}`;
}
const esconderAviso = () => $('aviso').classList.add('oculto');

/** Desabilita o botão enquanto a requisição está em voo. */
async function comBotao(btn, rotuloOcupado, tarefa) {
  const original = [...btn.childNodes];   // guarda o rótulo com a seta
  btn.disabled = true;
  btn.textContent = rotuloOcupado;
  try { await tarefa(); }
  finally { btn.disabled = false; btn.replaceChildren(...original); }
}

function validar(campos) {
  let valido = true;
  for (const [id, ok] of Object.entries(campos)) {
    const entrada = $(id);
    const erro    = $(`erro${id.charAt(0).toUpperCase()}${id.slice(1)}`);
    entrada?.setAttribute('aria-invalid', String(!ok));
    erro?.classList.toggle('visivel', !ok);
    if (!ok) valido = false;
  }
  return valido;
}

const emailValido = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());

// ── Navegação entre painéis ──
document.addEventListener('click', (e) => {
  const ir = e.target.closest('[data-ir]')?.dataset.ir;
  if (ir) mostrar(ir);
});

// ── Máscara de telefone ──
$('cadTelefone').addEventListener('input', (e) => mascararTelefone(e.target));

// ── Entrar ──
$('formLogin').addEventListener('submit', async (e) => {
  e.preventDefault();
  esconderAviso();

  const email = $('loginEmail').value.trim();
  const senha = $('loginSenha').value;
  if (!email || !senha) return avisar('Preencha email e senha.');

  await comBotao($('btnEntrar'), 'Entrando…', async () => {
    try {
      await entrar(email, senha);
      await irParaOndeDeve();
    } catch (err) {
      avisar(err.message);
    }
  });
});

// ── Criar conta ──
$('formCadastro').addEventListener('submit', async (e) => {
  e.preventDefault();
  esconderAviso();

  const nome     = $('cadNome').value.trim();
  const telefone = $('cadTelefone').value.trim();
  const email    = $('cadEmail').value.trim();
  const senha    = $('cadSenha').value;

  const ok = validar({
    cadNome:     nome.length >= 2,
    cadTelefone: telefone.replace(/\D/g, '').length >= 10,
    cadEmail:    emailValido(email),
    cadSenha:    senha.length >= 6,
  });
  if (!ok) return;

  await comBotao($('btnCadastrar'), 'Criando…', async () => {
    try {
      const r = await cadastrar({ nome, telefone, email, senha });
      // Sem confirmação de email, o Supabase já devolve a sessão:
      // entra direto. Com confirmação ligada, cai no aviso abaixo.
      if (r?.access_token) {
        await entrar(email, senha);
        return irParaOndeDeve();
      }
      mostrar('login');
      avisar('Conta criada! Confirme o email que enviamos e depois entre por aqui.', 'aviso-ok');
      $('loginEmail').value = email;
    } catch (err) {
      avisar(err.message);
    }
  });
});

// ── Recuperar senha ──
$('formRecuperar').addEventListener('submit', async (e) => {
  e.preventDefault();
  esconderAviso();

  const email = $('recEmail').value.trim();
  if (!emailValido(email)) return avisar('Informe um email válido.');

  await comBotao($('btnRecuperar'), 'Enviando…', async () => {
    try {
      await recuperarSenha(email);
    } catch {
      // silêncio proposital: confirmar se um email existe ou não
      // entregaria a lista de clientes para quem estiver sondando
    }
    mostrar('login');
    avisar('Se existir conta com esse email, o link de recuperação já está a caminho.', 'aviso-ok');
  });
});

// ── Definir nova senha (veio do link do email) ──
$('formNovaSenha').addEventListener('submit', async (e) => {
  e.preventDefault();
  esconderAviso();

  const senha = $('novaSenha').value;
  if (!validar({ novaSenha: senha.length >= 6 })) return;

  await comBotao($('btnNovaSenha'), 'Salvando…', async () => {
    try {
      await definirNovaSenha(tokenRecuperacao, senha);
      mostrar('login');
      avisar('Senha alterada! Agora é só entrar.', 'aviso-ok');
    } catch (err) {
      avisar(err.message);
    }
  });
});

// ── Destino após entrar ──
async function irParaOndeDeve() {
  const destino = paraOndeVoltar();
  if (destino) { location.href = destino; return; }

  // profissional cai no gerenciador, cliente vai agendar
  try {
    const t = await token();
    const r = await fetch('/api/agendamentos/eu', { headers: { authorization: `Bearer ${t}` } });
    const eu = await r.json();
    location.href = eu.papel === 'profissional' ? '/gerenciador' : '/agendar';
  } catch {
    location.href = '/agendar';
  }
}

// ── Início ──
let tokenRecuperacao = null;

(function iniciar() {
  // O Supabase devolve o link de recuperação com os tokens no fragmento
  const frag = new URLSearchParams(location.hash.slice(1));

  if (frag.get('type') === 'recovery' && frag.get('access_token')) {
    tokenRecuperacao = frag.get('access_token');
    history.replaceState(null, '', location.pathname);  // tira o token da barra de endereço
    mostrar('nova');
    return;
  }

  if (frag.get('error_description')) {
    history.replaceState(null, '', location.pathname);
    mostrar('login');
    avisar('Esse link expirou. Peça um novo abaixo.');
    return;
  }

  const inicial = new URLSearchParams(location.search).get('modo');
  mostrar(inicial === 'cadastro' ? 'cadastro' : 'login');

  if (new URLSearchParams(location.search).get('conta') === 'excluida') {
    toast('Sua conta foi excluída.', 'sucesso');
    history.replaceState(null, '', '/entrar');
  }

  // Já logado: não faz sentido mostrar o formulário
  if (sessao()) irParaOndeDeve();

  // Link para a vitrine, que vive em outro domínio. Fica escondido
  // enquanto VITRINE_URL não estiver configurada.
  config().then(c => {
    montarRodapeAcesso(c);
    if (!c.vitrineUrl) return;
    document.querySelectorAll('[data-vitrine]').forEach(a => {
      a.href = c.vitrineUrl;
      a.rel = 'noopener';
      a.classList.remove('oculto');
    });
  }).catch(() => {});
})();

// ── Mostrar/esconder senha ──
document.querySelectorAll('[data-ver-senha]').forEach(btn => {
  btn.addEventListener('click', () => {
    const campo = btn.parentElement.querySelector('input');
    const mostrar = campo.type === 'password';
    campo.type = mostrar ? 'text' : 'password';
    btn.setAttribute('aria-label', mostrar ? 'Esconder senha' : 'Mostrar senha');
    btn.classList.toggle('ativo', mostrar);
  });
});

// ── Parte de baixo: WhatsApp, Instagram e endereço, vindos de Ajustes ──
function montarRodapeAcesso(c) {
  // Só a região: o endereço exato fica para quem tem conta.
  const { instagram, regiao } = c.contato ?? {};
  const zap = c.whatsappProfissional;
  const mostrar = (id, href) => { if (href) { $(id).href = href; $(id).classList.remove('oculto'); } };

  mostrar('redeZap', zap && `https://wa.me/${zap}`);
  mostrar('redeInsta', instagram && `https://instagram.com/${instagram}`);

  if (regiao) {
    const forte = document.createElement('strong');
    forte.textContent = 'Giovanna Lash · Cílios e sobrancelhas';
    $('acessoLocal').replaceChildren(forte, regiao);
  }
  if (zap || instagram || regiao) $('acessoRodape').classList.remove('oculto');
}
