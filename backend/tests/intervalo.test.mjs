// ════════════════════════════════════════════════════════════════════
// Testa a migration 014 — intervalo entre clientes.
//
//   node backend/tests/intervalo.test.mjs
//
// Com intervalo_min = 30 e um atendimento das 10:00 às 11:00, o
// cliente não pode marcar nada que termine depois das 09:30 nem que
// comece antes das 11:30. Quem atende (origem 'admin') continua podendo
// encaixar encostado. Com intervalo_min = 0, tudo volta a ser como antes.
// ════════════════════════════════════════════════════════════════════

import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'fs';

const sql = (arq) => readFileSync(new URL(`../migrations/${arq}`, import.meta.url), 'utf8');

let pass = 0, fail = 0;
const ok = (c, l, e = '') => { c ? (pass++, console.log(`  ✓ ${l}`)) : (fail++, console.log(`  ✗ ${l}${e ? '  → ' + e : ''}`)); };

const db = await PGlite.create();
await db.exec("SET TIME ZONE 'UTC';");
await db.exec(readFileSync(new URL('baseline.sql', import.meta.url), 'utf8'));
for (const m of ['000_instalacao.sql', '003_agenda_v2.sql', '004_limpeza_e_rls.sql',
                 '005_policies.sql', '006_calendario_e_limite.sql', '007_corrige_policy_perfil.sql',
                 '008_contato.sql', '009_resumo_mensal.sql', '010_conflitos_e_mes.sql',
                 '011_fecha_funcoes.sql', '012_correcoes_revisao.sql', '013_vocabulario_gilash.sql',
                 '014_intervalo_entre_clientes.sql']) {
  await db.exec(sql(m));
}

const q = async (s, p) => (await db.query(s, p)).rows;
const erro = async (s, p) => { try { await db.query(s, p); return null; } catch (e) { return e.message; } };

const CLIENTE1 = '11111111-1111-1111-1111-111111111111';
const CLIENTE2 = '22222222-2222-2222-2222-222222222222';
const CRIAR = `SELECT id FROM public.criar_agendamento($1, $2, $3, $4, $5::date, $6::time, $7)`;

// Próxima terça a partir de hoje+3 (aberta 09:00–20:00 no padrão da 003)
const [{ d: TER }] = await q(`
  SELECT gs::date::text d FROM generate_series(
    (now() AT TIME ZONE 'America/Sao_Paulo')::date + 3,
    (now() AT TIME ZONE 'America/Sao_Paulo')::date + 9, interval '1 day') gs
   WHERE EXTRACT(DOW FROM gs) = 2 LIMIT 1`);

await db.exec(`
  INSERT INTO public.servicos (nome, preco_str, duracao_min, categoria, ordem)
  VALUES ('Teste 60', 'R$ 10', 60, 'principal', 99) ON CONFLICT (nome) DO NOTHING;
  UPDATE public.agenda_config SET intervalo_min = 30, max_ativos = 5, slot_min = 30 WHERE id = 1;`);

// Atendimento já marcado das 10:00 às 11:00
await q(CRIAR, [null, 'Já Marcado', '31900000000', 'Teste 60', TER, '10:00', 'admin']);

const livres = async () =>
  (await q(`SELECT hora::text h FROM public.slots_do_dia($1::date, 'Teste 60') WHERE livre`, [TER]))
    .map(r => r.h.slice(0, 5));

console.log('▶ Grade com 30 min de folga');
{
  const l = await livres();
  ok(!l.includes('09:00'),
     '09:00 some: terminaria às 10:00, encostado', l.slice(0, 6).join(','));
  ok(!l.includes('09:30') && !l.includes('10:30') && !l.includes('11:00'),
     '09:30, 10:30 e 11:00 somem (sobrepõem ou encostam)', l.slice(0, 6).join(','));
  ok(l.includes('11:30'), '11:30 aparece: começa 30 min depois do fim', l.slice(0, 6).join(','));
}

console.log('\n▶ Gravação pelo site segue a mesma regra');
{
  const e = await erro(CRIAR, [CLIENTE1, 'Cliente', '31911111111', 'Teste 60', TER, '11:00', 'site']);
  ok(/SLOT_OCUPADO/.test(e ?? ''), 'cliente às 11:00 é recusado', e ?? 'PASSOU');
  const e2 = await erro(CRIAR, [CLIENTE1, 'Cliente', '31911111111', 'Teste 60', TER, '11:30', 'site']);
  ok(e2 === null, 'cliente às 11:30 entra', e2 ?? '');
}

console.log('\n▶ Quem atende encaixa encostado');
{
  const e = await erro(CRIAR, [null, 'Encaixe', '31922222222', 'Teste 60', TER, '09:00', 'admin']);
  ok(e === null, 'encaixe às 09:00 (termina 10:00) passa', e ?? '');
}

console.log('\n▶ Sem folga, volta ao comportamento antigo');
{
  await db.exec(`UPDATE public.agenda_config SET intervalo_min = 0 WHERE id = 1`);
  const e = await erro(CRIAR, [CLIENTE2, 'Outro', '31933333333', 'Teste 60', TER, '12:30', 'site']);
  ok(e === null, 'com 0 min, 12:30 encostado no das 11:30 entra', e ?? '');
}

console.log('\n▶ Limites da coluna');
{
  ok(/check/i.test(await erro(`UPDATE public.agenda_config SET intervalo_min = 500 WHERE id = 1`) ?? ''),
     'intervalo acima de 120 min é recusado');
  let e14 = null; try { await db.exec(sql('014_intervalo_entre_clientes.sql')); } catch (x) { e14 = x.message; }
  ok(e14 === null, 'rodar a 014 de novo é inofensivo', e14 ?? '');
}

console.log(`\n${pass} passaram, ${fail} falharam`);
await db.close();
process.exit(fail === 0 ? 0 : 1);
