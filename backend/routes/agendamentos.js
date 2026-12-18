import { Hono } from 'hono';
import { db } from '../lib/db.js';
import { exigeLogin, suspeita } from '../lib/auth.js';
import { responderErro } from '../lib/erros.js';
import { enviarEmail, emailNovoAgendamento, emailCancelamento } from '../lib/email.js';
import { avisarGiovanna } from '../lib/alerta.js';
import { linkWhatsApp, textoConfirmacao, textoClienteCancelou,
         textoClienteVaiRemarcar } from '../lib/whatsapp.js';
import { hojeBrasilia } from '../lib/dates.js';

const app = new Hono();
app.use('*', exigeLogin);

const DATA_ISO = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Valida a FAIXA, não só o formato. `\d{2}:\d{2}` aceitava "99:99", que
// passava por aqui e só estourava no Postgres — devolvendo 500 onde o
// certo é 400. Encontrado pelo teste de segurança.
const HORA     = /^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$/;

// ── POST /api/agendamentos ──
// Toda a validação mora em criar_agendamento(), no banco, junto da
// gravação e da mesma trava que a protege. Aqui só traduzimos.
app.post('/', async (c) => {
  const u = c.get('usuario');
  const { servico, data, horario } = await c.req.json().catch(() => ({}));

  if (!DATA_ISO.test(data ?? ''))  return c.json({ erro: 'Data inválida.' }, 400);
  if (!HORA.test(horario ?? ''))   return c.json({ erro: 'Horário inválido.' }, 400);
  if (!servico?.trim())            return c.json({ erro: 'Escolha um serviço.' }, 400);

  // Nome e telefone vêm SEMPRE do perfil — nome enviado no corpo é
  // ignorado de propósito. Com o limite de um horário por conta, aceitar
  // nome livre seria brecha, e quem atende não poderia confiar que o
  // nome na agenda corresponde a quem cadastrou.
  //
  // Encaixe em nome de outra pessoa é de quem atende, em
  // POST /api/gerenciador/agendamentos.
  if (!u.nome?.trim()) {
    return c.json({ erro: 'Seu perfil está sem nome. Atualize seus dados e tente de novo.' }, 400);
  }

  const sb = db(c.env);
  const { data: criado, error } = await sb.rpc('criar_agendamento', {
    p_user_id: u.id,
    p_nome:    u.nome.trim(),
    p_telefone: (u.telefone ?? '').trim(),
    p_servico: servico.trim(),
    p_data:    data,
    p_horario: horario,
    p_origem:  'site',
  });

  if (error) return responderErro(c, error, 'criar o agendamento');

  const ag = Array.isArray(criado) ? criado[0] : criado;

  // Email para a Giovanna Lash — não bloqueia a resposta ao cliente.
  const msg = emailNovoAgendamento(ag);
  c.executionCtx.waitUntil(avisarGiovanna(c.env, msg));

  // Link para o cliente registrar o agendamento na conversa do WhatsApp
  const { data: cfg } = await sb.from('agenda_config')
    .select('whatsapp_profissional').eq('id', 1).maybeSingle();

  return c.json({
    agendamento: ag,
    whatsapp: cfg?.whatsapp_profissional
      ? linkWhatsApp(cfg.whatsapp_profissional, textoConfirmacao(ag))
      : null,
  }, 201);
});

// ── GET /api/agendamentos/meus ──
app.get('/meus', async (c) => {
  const u = c.get('usuario');

  const { data, error } = await db(c.env)
    .from('agendamentos')
    .select('id, servico, data, horario, duracao_min, status, sinal_confirmado, created_at')
    .eq('user_id', u.id)
    .order('data', { ascending: false })
    .order('horario', { ascending: false })
    .limit(100);

  if (error) return responderErro(c, error, 'carregar seus agendamentos');

  const hoje = hojeBrasilia();
  const futuros  = (data ?? []).filter(a => a.data >= hoje && a.status === 'agendado');
  const passados = (data ?? []).filter(a => !(a.data >= hoje && a.status === 'agendado'));

  // Futuros em ordem cronológica; histórico do mais recente para trás.
  futuros.reverse();

  return c.json({ futuros, passados });
});

// ── POST /api/agendamentos/:id/cancelar ──
// Aceita { remarcar: true } para o caso em que a pessoa desmarca já
// indo escolher outro horário — muda só o texto que vai pra quem atende.
app.post('/:id/cancelar', async (c) => {
  const u  = c.get('usuario');
  const id = c.req.param('id');
  if (!UUID.test(id)) {
    suspeita(c, 'id-invalido', 'Pedido com código de agendamento inventado', `Conta: ${u.email}`);
    return c.json({ erro: 'Agendamento não encontrado.' }, 404);
  }
  const { remarcar } = await c.req.json().catch(() => ({}));
  const sb = db(c.env);

  // A cláusula user_id garante que ninguém cancela o horário de outro
  const { data: ag, error: buscaErro } = await sb
    .from('agendamentos')
    .select('id, nome, telefone, servico, data, horario, status')
    .eq('id', id)
    .eq('user_id', u.id)
    .maybeSingle();

  if (buscaErro) return responderErro(c, buscaErro, 'buscar o agendamento');
  if (!ag) {
    // O site só oferece cancelar os horários da própria cliente: um id
    // que não é dela veio de alguém mexendo na requisição.
    suspeita(c, 'cancelar-alheio', 'Tentativa de cancelar horário de outra pessoa', `Conta: ${u.email}`);
    return c.json({ erro: 'Agendamento não encontrado.' }, 404);
  }

  if (ag.status === 'cancelado') return c.json({ erro: 'Esse agendamento já foi cancelado.' }, 409);
  if (ag.data < hojeBrasilia())  return c.json({ erro: 'Não dá para cancelar um horário que já passou.' }, 409);

  const { error } = await sb.from('agendamentos')
    .update({ status: 'cancelado' })
    .eq('id', id)
    .eq('user_id', u.id);

  if (error) return responderErro(c, error, 'cancelar o agendamento');

  c.executionCtx.waitUntil(avisarGiovanna(c.env, emailCancelamento(ag, 'cliente')));

  // Quem atende precisa saber que o horário abriu. O email depende da
  // Brevo estar configurada; o link de WhatsApp funciona sempre, e é
  // o cliente quem aperta enviar.
  const { data: cfg } = await sb.from('agenda_config')
    .select('whatsapp_profissional').eq('id', 1).maybeSingle();

  const texto = remarcar ? textoClienteVaiRemarcar(ag) : textoClienteCancelou(ag);

  return c.json({
    mensagem: 'Agendamento cancelado.',
    whatsapp: cfg?.whatsapp_profissional ? linkWhatsApp(cfg.whatsapp_profissional, texto) : null,
  });
});

// ── GET /api/agendamentos/contato ──
// Endereço exato e link do mapa. Só sai para quem vai ser atendida:
// conta não bloqueada e com horário marcado de hoje em diante. Como o
// cadastro é aberto, exigir só login deixaria o endereço a um cadastro
// de distância de qualquer pessoa. Os demais recebem nulo e o rodapé
// mostra a região.
app.get('/contato', async (c) => {
  const u = c.get('usuario');
  const sb = db(c.env);

  if (u.papel !== 'profissional') {
    if (u.bloqueado) return c.json({ endereco: null, mapsUrl: null });

    const { count, error: e } = await sb.from('agendamentos')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', u.id)
      .eq('status', 'agendado')
      .gte('data', hojeBrasilia());
    if (e) return responderErro(c, e, 'carregar o endereço');
    if (!count) return c.json({ endereco: null, mapsUrl: null });
  }

  const { data, error } = await sb.from('agenda_config')
    .select('endereco, maps_url').eq('id', 1).maybeSingle();
  if (error) return responderErro(c, error, 'carregar o endereço');

  // Pix do sinal (migration 016) em consulta separada: sem a coluna,
  // o endereço continua saindo.
  const { data: pix } = await sb.from('agenda_config')
    .select('pix_chave, sinal_valor').eq('id', 1).maybeSingle();

  return c.json({
    endereco: data?.endereco ?? null,
    mapsUrl:  data?.maps_url ?? null,
    pixChave:   pix?.pix_chave ?? null,
    sinalValor: pix?.sinal_valor != null ? Number(pix.sinal_valor) : null,
  });
});

// ── GET /api/agendamentos/eu ──
// Quem sou eu e para onde devo ir — usado pelo site logo após o login.
app.get('/eu', (c) => {
  const u = c.get('usuario');
  return c.json({
    id: u.id, nome: u.nome, email: u.email,
    telefone: u.telefone, papel: u.papel, bloqueado: u.bloqueado,
  });
});

// ── PUT /api/agendamentos/eu ──
// O cliente corrige o próprio nome e telefone.
//
// Precisa passar por aqui: as policies de UPDATE em `profiles` foram
// removidas na migration 007, porque com elas um cliente bloqueado
// conseguia se desbloquear sozinho por PATCH direto no PostgREST.
// Deixar o Worker escrever é o que permite limitar a edição a estes
// dois campos — `papel`, `bloqueado` e `faltas` ficam fora de alcance.
//
// Sem isso, um dígito errado no cadastro acompanhava a pessoa para
// sempre, e era justamente por esse número que quem atende ligaria.
app.put('/eu', async (c) => {
  const u = c.get('usuario');
  const { nome, telefone } = await c.req.json().catch(() => ({}));

  const campos = {};

  if (nome !== undefined) {
    const limpo = String(nome).trim().replace(/\s+/g, ' ');
    if (limpo.length < 2)   return c.json({ erro: 'Informe seu nome.' }, 400);
    if (limpo.length > 80)  return c.json({ erro: 'Nome longo demais.' }, 400);
    campos.nome = limpo;
  }

  if (telefone !== undefined) {
    const digitos = String(telefone).replace(/\D/g, '');
    if (digitos && (digitos.length < 10 || digitos.length > 13)) {
      return c.json({ erro: 'Telefone inválido. Use DDD + número.' }, 400);
    }
    campos.telefone = digitos || null;
  }

  if (!Object.keys(campos).length) {
    return c.json({ erro: 'Nada para alterar.' }, 400);
  }

  const sb = db(c.env);
  const { error } = await sb.from('profiles').update(campos).eq('id', u.id);
  if (error) return responderErro(c, error, 'salvar seus dados');

  // Agendamentos futuros carregam uma cópia do nome e do telefone —
  // é o que quem atende lê na agenda do dia. Sem atualizar também aqui,
  // a correção não chegaria onde ela importa.
  const { error: errAg } = await sb.from('agendamentos')
    .update(campos)
    .eq('user_id', u.id)
    .eq('status', 'agendado')
    .gte('data', hojeBrasilia());

  if (errAg) return responderErro(c, errAg, 'atualizar seus agendamentos');

  return c.json({ mensagem: 'Dados atualizados.', nome: campos.nome ?? u.nome,
                  telefone: campos.telefone ?? u.telefone });
});


// ── DELETE /api/agendamentos/eu ──
// A cliente exclui a própria conta (LGPD, art. 18). Faz o que a Política
// de Privacidade promete:
//   - a conta some: o login (auth.users) e, em cascata, o perfil com
//     nome, WhatsApp, faltas e bloqueio;
//   - os agendamentos ficam, sem o vínculo com a conta (user_id vira
//     null pela chave estrangeira), porque o registro de atendimento é
//     guardado por até 5 anos para eventuais reclamações (CDC).
//
// Com horário marcado pela frente, não exclui: cancelar ali junto
// mexeria com sinal já pago e com a agenda da Giovanna sem ela saber.
// A cliente cancela primeiro, pelo caminho normal, e depois exclui.
app.delete('/eu', async (c) => {
  const u = c.get('usuario');
  if (u.papel === 'profissional') {
    return c.json({ erro: 'A conta de quem atende não pode ser excluída por aqui.' }, 403);
  }

  const sb = db(c.env);
  const { count, error: errConta } = await sb.from('agendamentos')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', u.id)
    .eq('status', 'agendado')
    .gte('data', hojeBrasilia());

  if (errConta) return responderErro(c, errConta, 'conferir seus horários');
  if (count > 0) {
    return c.json({
      erro: 'Você ainda tem horário marcado. Cancele o horário antes de excluir a conta.',
      codigo: 'TEM_HORARIO',
    }, 409);
  }

  const { error } = await sb.auth.admin.deleteUser(u.id);
  if (error) return responderErro(c, error, 'excluir sua conta');

  // A ficha mora no WhatsApp da Giovanna, fora do site: só ela pode apagar.
  c.executionCtx.waitUntil(avisarGiovanna(c.env, {
    telegram: `🗑️ <b>Uma cliente excluiu a conta</b>\n\n${escaparTg(u.nome || u.email)}\n\n`
      + 'Se a ficha dela ainda estiver no seu WhatsApp, pode apagar (a Política de Privacidade promete isso).',
  }, { link: false }));

  return c.json({ mensagem: 'Conta excluída.' });
});

const escaparTg = (s) => String(s ?? '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export default app;
