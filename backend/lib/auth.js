import { db } from './db.js';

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
  if (error || !data?.user) return null;

  const { data: perfil } = await sb
    .from('profiles')
    .select('id, nome, telefone, papel, bloqueado')
    .eq('id', data.user.id)
    .maybeSingle();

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
export async function exigeLogin(c, next) {
  const u = await usuarioAtual(c);
  if (!u) return c.json({ erro: 'Faça login para continuar.' }, 401);
  c.set('usuario', u);
  await next();
}

/**
 * Exige papel de profissional.
 *
 * Devolve 404 em vez de 403 para quem não é profissional: quem sonda a
 * URL do gerenciador não descobre que ela existe.
 */
export async function exigeProfissional(c, next) {
  const u = await usuarioAtual(c);
  if (!u || u.papel !== 'profissional') {
    return c.json({ erro: 'Rota não encontrada.' }, 404);
  }
  c.set('usuario', u);
  await next();
}
