import { createClient } from '@supabase/supabase-js';

/**
 * Cliente Supabase com service_role — ignora RLS.
 *
 * O schema vem do ambiente: "public" em produção, "test" no ambiente
 * isolado. Substitui o antigo TABLE_PREFIX, que não sobreviveria à
 * migration 003: o nome da tabela agora aparece dentro de funções SQL,
 * onde prefixo em string não alcança.
 *
 * Criar o cliente por requisição é barato e é o padrão em Workers —
 * não existe estado global seguro entre requisições.
 */
export function db(env) {
  return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    db: { schema: env.DB_SCHEMA || 'public' },
    global: { fetch: fetchResiliente },
  });
}

// ── Falhas passageiras do Supabase ──
//
// Um soluço de rede ou um 502/503 de poucos segundos não deveria virar
// erro na tela da cliente. Leituras (GET/HEAD) são repetidas até duas
// vezes. Gravações (POST/PATCH/DELETE, e toda chamada de função) NÃO:
// repetir um "criar agendamento" que talvez tenha sido gravado poderia
// marcar o mesmo horário duas vezes.
//
// Toda chamada tem prazo de 10 s. Sem prazo, um banco travado prende a
// requisição até o Worker desistir, e a cliente fica olhando o
// carregando sem saber o que houve.

const PRAZO_MS = 10_000;
const ESPERAS  = [300, 900];
const PASSAGEIRO = new Set([502, 503, 504]);

async function fetchResiliente(url, opcoes = {}) {
  const metodo = (opcoes.method || 'GET').toUpperCase();
  const podeRepetir = metodo === 'GET' || metodo === 'HEAD';
  const tentativas = podeRepetir ? ESPERAS.length + 1 : 1;

  let ultimoErro;
  for (let i = 0; i < tentativas; i++) {
    if (i > 0) await new Promise(r => setTimeout(r, ESPERAS[i - 1]));
    try {
      const res = await fetch(url, { ...opcoes, signal: opcoes.signal ?? AbortSignal.timeout(PRAZO_MS) });
      if (podeRepetir && PASSAGEIRO.has(res.status) && i < tentativas - 1) continue;
      return res.status >= 502 ? respostaForaDoAr(res.status) : res;
    } catch (err) {
      ultimoErro = err;
    }
  }
  throw ultimoErro;
}

// O supabase-js não repassa o status HTTP no objeto de erro: um 503 de
// corpo vazio chegaria como { message: "" }, igual a um erro qualquer.
// Respostas 502+ (gateway, projeto pausado, Cloudflare na frente do
// Supabase) viram um erro com marca própria, que erros.js reconhece.
function respostaForaDoAr(status) {
  return new Response(JSON.stringify({
    code: 'SUPABASE_FORA',
    message: `SUPABASE_FORA: o Supabase respondeu ${status}`,
    msg: `SUPABASE_FORA: o Supabase respondeu ${status}`,
  }), { status, headers: { 'content-type': 'application/json' } });
}
