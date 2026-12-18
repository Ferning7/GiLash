import { db } from './db.js';
import { bancoForaDoAr, avisarQueda, FORA_DO_AR } from './erros.js';
import { alertarDepois } from './alerta.js';

const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;

/** Falha de conexão no meio da checagem do login. */
class ForaDoAr extends Error {}

/**
 * Lê o JWT do Supabase no header e devolve o usuário + perfil,
 * ou null. Não bloqueia.
 *
 * Substitui os dois middlewares antigos (optionalAuthUser/requireAuthUser)
 * e o authAdmin de senha compartilhada: o papel agora vem do banco.
 */
export async function usuarioAtual(c) {
  const token = c.req.header('authorization')?.replace(/^Bearer\s+/i, '')?.trim();
  if (!token) return null;
  // Só segue para o Supabase o que tem cara de JWT. Lixo com espaço ou
  // aspas quebrava o fetch antes de sair daqui, e isso parecia queda do
  // banco: respondia 503 e mandava alerta falso de "sistema fora".
  if (token.length > 4096 || !JWT.test(token)) {
    // "null"/"undefined" é sessão vazia do próprio site, não ataque
    if (!/^(null|undefined)$/i.test(token)) suspeita(c, 'token-lixo', 'Token em formato inválido');
    return null;
  }

  const sb = db(c.env);
  const { data, error } = await sb.auth.getUser(token);
  // Sem conexão com o Supabase o token não foi recusado, só não deu para
  // conferir. Tratar como "sem login" mandaria todo mundo para a tela de
  // entrar em loop, achando que a senha expirou.
  if (error && bancoForaDoAr(error)) throw new ForaDoAr(error.message);
  if (error || !data?.user) {
    // Sessão vencida ou conta excluída é rotina. Assinatura que não
    // confere é token montado à mão: alguém tentando se passar por outro.
    const m = error?.message ?? '';
    if (/signature|malformed|unable to parse/i.test(m) && !/expired/i.test(m)) {
      suspeita(c, 'token-forjado', 'Token com assinatura falsa', m);
    }
    return null;
  }

  const { data: perfil, error: erroPerfil } = await sb
    .from('profiles')
    .select('id, nome, telefone, papel, bloqueado')
    .eq('id', data.user.id)
    .maybeSingle();
  if (erroPerfil && bancoForaDoAr(erroPerfil)) throw new ForaDoAr(erroPerfil.message);

  return {
    id:        data.user.id,
    email:     data.user.email,
    nome:      perfil?.nome ?? '',
    telefone:  perfil?.telefone ?? '',
    papel:     perfil?.papel ?? 'cliente',
    bloqueado: perfil?.bloqueado ?? false,
  };
}

/**
 * Exige qualquer usuário logado.
 *
 * Cliente bloqueado NÃO é barrado aqui de propósito: ele precisa
 * continuar vendo e cancelando os horários que já tem — travá-lo na
 * porta o prenderia num agendamento que não consegue desmarcar.
 * Quem recusa a criação de novos é criar_agendamento(), no banco.
 */
/** usuarioAtual(), mas responde 503 se o banco estiver fora. */
async function conferir(c) {
  try {
    return { u: await usuarioAtual(c) };
  } catch (err) {
    if (!(err instanceof ForaDoAr)) throw err;
    try { c.executionCtx.waitUntil(avisarQueda(c.env, 'conferir o login', err)); } catch { /* testes */ }
    const [status, erro] = FORA_DO_AR;
    return { resposta: c.json({ erro, codigo: 'FORA_DO_AR' }, status) };
  }
}

export async function exigeLogin(c, next) {
  const { u, resposta } = await conferir(c);
  if (resposta) return resposta;
  if (!u) return c.json({ erro: 'Faça login para continuar.' }, 401);
  c.set('usuario', u);
  await next();
}

/**
 * Exige papel de profissional.
 *
 * Sem sessão válida (token ausente ou vencido) devolve 401, como o resto
 * da API: é o que faz o site mandar de volta para o login. Antes vinha
 * 404 também nesse caso, e a Giovanna, com o gerenciador aberto há
 * horas, via "Rota não encontrada." em todo botão sem saber que a
 * sessão tinha acabado.
 *
 * Logado mas sem papel de profissional continua 404, não 403: o cliente
 * que sonda a URL do gerenciador não descobre que ela existe.
 */
export async function exigeProfissional(c, next) {
  const { u, resposta } = await conferir(c);
  if (resposta) return resposta;
  if (!u) return c.json({ erro: 'Faça login para continuar.' }, 401);
  if (u.papel !== 'profissional') {
    suspeita(c, 'gerenciador', 'Cliente tentou abrir o gerenciador', `Conta: ${u.nome || '(sem nome)'} <${u.email}>`);
    return c.json({ erro: 'Rota não encontrada.' }, 404);
  }
  c.set('usuario', u);
  await next();
}

/**
 * Tentativa estranha: avisa no Telegram de quem cuida do sistema, com
 * rota, IP e país. No máximo um aviso por hora de cada tipo, para que
 * um robô insistente não vire enxurrada (o log da Cloudflare guarda
 * todas). Tentativas de senha errada não passam por aqui: o login é
 * feito direto no Supabase, que já limita tentativas por IP.
 */
export function suspeita(c, tipo, titulo, extra = '') {
  const ip = c.req.header('cf-connecting-ip') ?? '?';
  const pais = c.req.raw?.cf?.country ?? '?';
  const agente = (c.req.header('user-agent') ?? '?').slice(0, 120);
  const detalhe = [`${c.req.method} ${c.req.path}`, `IP ${ip} (${pais})`, agente, extra].filter(Boolean).join('\n');
  console.warn(`[suspeita] ${titulo} | ${detalhe.replaceAll('\n', ' | ')}`);
  alertarDepois(c, { tipo: `suspeita:${tipo}`, titulo: `🚨 ${titulo}`, detalhe });
}
