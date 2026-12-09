// Gera a variante da migration para o schema `test`.
//
// O TABLE_PREFIX antigo não sobrevive à migration 003: o nome da tabela
// passa a aparecer dentro de funções SQL, onde prefixo em string não
// alcança. Isolamento agora é por schema — e a variante de teste é
// simplesmente a mesma migration com `public.` trocado por `test.`.
//
//   node scripts/gerar-schema-teste.mjs
//   → backend/migrations/003_agenda_v2.test.sql
//
// Rode o arquivo gerado no SQL Editor e suba o Worker com DB_SCHEMA=test.

import { readFileSync, writeFileSync } from 'fs';

const ORIGEM  = new URL('../backend/migrations/003_agenda_v2.sql', import.meta.url);
const DESTINO = new URL('../backend/migrations/003_agenda_v2.test.sql', import.meta.url);

const sql = readFileSync(ORIGEM, 'utf8')
  // auth.users e auth.uid() continuam no schema do Supabase
  .replaceAll('public.', 'test.')
  .replace(/^/, 'CREATE SCHEMA IF NOT EXISTS test;\n\n');

writeFileSync(DESTINO, sql);
console.log('✓ backend/migrations/003_agenda_v2.test.sql gerado');
console.log('  Atenção: as tabelas base (agendamentos, profiles) precisam existir em test.');
console.log('  Copie-as antes com: CREATE TABLE test.agendamentos (LIKE public.agendamentos INCLUDING ALL);');
