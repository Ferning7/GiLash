// ── Tradução dos erros que vêm das funções do banco ──
//
// criar_agendamento() e remarcar_agendamento() sinalizam falha com
// RAISE EXCEPTION 'CODIGO'. O PostgREST devolve esse código em
// error.message. Aqui ele vira mensagem em português e status HTTP.
//
// O texto é o que o cliente lê na tela — vale ser específico sobre o
// que fazer a seguir, não só sobre o que deu errado.

const MENSAGENS = {
  DIA_FECHADO:       [409, 'A Giovanna Lash não atende nesse dia.'],
  FORA_DO_HORARIO:   [409, 'Esse horário está fora do funcionamento do dia.'],
  HORARIO_BLOQUEADO: [409, 'Esse horário já está reservado. Escolha outro.'],
  SLOT_OCUPADO:      [409, 'Esse horário acabou de ser preenchido. Escolha outro.'],
  SERVICO_INVALIDO:  [400, 'Esse serviço não está disponível.'],
  NOME_OBRIGATORIO:  [400, 'Informe seu nome.'],
  LOGIN_OBRIGATORIO: [401, 'Faça login para agendar.'],
  LIMITE_ATINGIDO:   [409, 'Você já tem agendamentos em aberto. Cancele um para marcar outro.'],
  CLIENTE_BLOQUEADO: [403, 'Sua conta está impedida de agendar. Fale com a Giovanna Lash.'],
  MUITO_EM_CIMA:     [409, 'Esse horário está muito em cima. Escolha um mais adiante.'],
  MUITO_LONGE:       [409, 'Ainda não é possível agendar tão longe. Tente uma data mais próxima.'],
  NAO_ENCONTRADO:    [404, 'Agendamento não encontrado.'],
  // Migration 012
  HORARIO_INVALIDO:      [400, 'Escolha um dos horários da lista.'],
  AGENDAMENTO_CANCELADO: [409, 'Esse agendamento foi cancelado e não pode ser remarcado.'],
  STATUS_MUDOU:          [409, 'Esse agendamento já foi atualizado. Recarregue a agenda.'],
  FALTA_ANTES_DA_HORA:   [409, 'Só dá para marcar falta depois do horário.'],
  CONFLITOS:             [409, 'Essa mudança tira o horário de alguém. Confirme o cancelamento antes.'],
};

/**
 * Converte um erro do Supabase numa resposta { status, erro }.
 * Erro desconhecido vira 500 genérico — nunca vaza detalhe de banco
 * para o navegador.
 */
export function traduzirErro(error, contexto = 'processar a solicitação') {
  const codigo = (error?.message || '').trim();

  if (MENSAGENS[codigo]) {
    const [status, erro] = MENSAGENS[codigo];
    return { status, erro, codigo };
  }

  console.error(`[erro] ao ${contexto}:`, error?.message, error?.details ?? '');
  return { status: 500, erro: `Não foi possível ${contexto}. Tente novamente.`, codigo: 'DESCONHECIDO' };
}

/** Atalho: responde direto no contexto Hono. */
export function responderErro(c, error, contexto) {
  const { status, erro, codigo } = traduzirErro(error, contexto);
  return c.json({ erro, codigo }, status);
}
