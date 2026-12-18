import { alertar, alertarDepois } from './alerta.js';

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

// ── Banco fora do ar ──
//
// Quando o Supabase cai (manutenção, projeto pausado, rede), o erro
// não é culpa de quem está usando. A resposta vira 503 com o código
// FORA_DO_AR, e o site mostra o aviso com o WhatsApp da Giovanna em vez
// de um "tente novamente" que não vai funcionar.

const FORA_DO_AR = [503, 'O sistema está instável agora. Tente de novo em alguns minutos ou fale com a Giovanna pelo WhatsApp.'];

/** O erro é de conexão com o banco, e não de dado inválido? */
export function bancoForaDoAr(error) {
  if (!error) return false;
  const msg = `${error.name ?? ''} ${error.message ?? ''} ${error.details ?? ''}`;
  if (/SUPABASE_FORA|fetch failed|network|timeout|timed out|aborted|ECONN|socket|<!DOCTYPE|<html/i.test(msg)) return true;
  if (/^PGRST00[0-3]$/.test(error.code ?? '')) return true;          // PostgREST sem conexão com o Postgres
  if (error.name === 'AuthRetryableFetchError') return true;
  const status = Number(error.status ?? 0);
  return status >= 500 && status !== 501;
}

// Avisos para quem cuida do sistema: ver lib/alerta.js
export function avisarQueda(env, contexto, error) {
  return alertar(env, {
    tipo: 'banco-fora',
    titulo: 'Banco fora do ar',
    detalhe: `Ao ${contexto}: ${error?.message ?? error}\n\nStatus: https://status.supabase.com\nSe o projeto foi pausado, restaure no painel do Supabase. As clientes estão vendo o aviso com o WhatsApp da Giovanna.`,
  });
}

/**
 * Converte um erro do Supabase numa resposta { status, erro }.
 * Erro desconhecido vira 500 genérico — nunca vaza detalhe de banco
 * para o navegador.
 */
export { FORA_DO_AR };

// invalid_text_representation, datetime inválido/fora da faixa, número fora da faixa
const ENTRADA_INVALIDA = new Set(['22P02', '22007', '22008', '22003']);

export function traduzirErro(error, contexto = 'processar a solicitação') {
  const codigo = (error?.message || '').trim();

  if (MENSAGENS[codigo]) {
    const [status, erro] = MENSAGENS[codigo];
    return { status, erro, codigo };
  }

  // Texto que o Postgres não consegue converter (id que não é UUID, data
  // impossível, número fora da faixa) é erro de quem pediu, não do
  // sistema: 400 e sem alerta. Antes virava 500 e mandava alerta, então
  // qualquer um disparava alertas no Telegram com um id inventado.
  if (ENTRADA_INVALIDA.has(error?.code)) {
    return { status: 400, erro: 'Dados inválidos.', codigo: 'ENTRADA_INVALIDA' };
  }

  console.error(`[erro] ao ${contexto}:`, error?.message, error?.details ?? '');

  if (bancoForaDoAr(error)) {
    const [status, erro] = FORA_DO_AR;
    return { status, erro, codigo: 'FORA_DO_AR' };
  }

  return { status: 500, erro: `Não foi possível ${contexto}. Tente novamente.`, codigo: 'DESCONHECIDO' };
}

/** Atalho: responde direto no contexto Hono. */
export function responderErro(c, error, contexto) {
  const { status, erro, codigo } = traduzirErro(error, contexto);
  if (codigo === 'FORA_DO_AR') {
    try { c.executionCtx.waitUntil(avisarQueda(c.env, contexto, error)); } catch { /* fora do Worker (testes) */ }
  } else if (codigo === 'DESCONHECIDO') {
    alertarDepois(c, {
      tipo: `erro:${contexto}`,
      titulo: `Erro ao ${contexto}`,
      detalhe: `${c.req.method} ${c.req.path}\n${error?.code ?? ''} ${error?.message ?? error}\n${error?.details ?? ''}`,
    });
  }
  return c.json({ erro, codigo }, status);
}
