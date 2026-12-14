import { db } from './db.js';
import { bancoForaDoAr, avisarQueda, FORA_DO_AR } from './erros.js';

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

  const sb = db(c.env);
  const { data, error } = await sb.auth.getUser(token);
  // Sem conexão com o Supabase o token não foi recusado, só não deu para
  // conferir. Tratar como "sem login" mandaria todo mundo para a tela de
  // entrar em loop, achando que a senha expirou.
  if (error && bancoForaDoAr(error)) throw new ForaDoAr(error.message);
  if (error || !data?.user) return null;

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
    return c.json({ erro: 'Rota não encontrada.' }, 404);
  }
  c.set('usuario', u);
  await next();
}
