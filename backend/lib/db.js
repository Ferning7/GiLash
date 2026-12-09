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
  });
}
