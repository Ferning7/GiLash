// ════════════════════════════════════════════════════════════════════
// Testa resumo_mensal() — os números do gerenciador.
//
//   node backend/tests/resumo.test.mjs
//
// Número errado num painel é pior que número nenhum: quem atende decide
// horário e preço olhando para ele. Por isso cada contagem é conferida
// contra um cenário montado à mão, com o resultado esperado calculado
// fora da função.
// ════════════════════════════════════════════════════════════════════

import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'fs';

const sql = (arq) => readFileSync(new URL(`../migrations/${arq}`, import.meta.url), 'utf8');

let pass = 0, fail = 0;
const ok = (c, l, e = '') => { c ? (pass++, console.log(`  ✓ ${l}`)) : (fail++, console.log(`  ✗ ${l}${e ? '  → ' + e : ''}`)); };

const db = await PGlite.create();
await db.exec("SET TIME ZONE 'UTC';");
await db.exec(`
  CREATE SCHEMA IF NOT EXISTS auth;
  CREATE TABLE auth.users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE,
                           raw_user_meta_data jsonb DEFAULT '{}'::jsonb);
  CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;`);

await db.exec(sql('000_instalacao.sql'));
await db.exec(sql('003_agenda_v2.sql'));
await db.exec(sql('006_calendario_e_limite.sql'));
await db.exec(sql('009_resumo_mensal.sql'));
await db.exec(sql('011_fecha_funcoes.sql'));
await db.exec(sql('012_correcoes_revisao.sql'));

const q = async (s, p) => (await db.query(s, p)).rows;

// ── Cenário: setembro/2031 ──
// Preços de referência (semeados pela 003):
//   Corte Masculino R$45 · Barba R$30 · Corte & Barba R$70
//   Selagem "A partir de R$ 60"  ← não somável
const U1 = '11111111-1111-1111-1111-111111111111';
const U2 = '22222222-2222-2222-2222-222222222222';

await db.query(`INSERT INTO auth.users (id,email) VALUES ($1,'u1@t.com'),($2,'u2@t.com')`, [U1, U2]);

const ins = (nome, tel, servico, data, hora, status, user_id = null) =>
  db.query(`INSERT INTO public.agendamentos
              (nome, telefone, servico, data, horario, duracao_min, status, user_id, origem)
            VALUES ($1,$2,$3,$4,$5,30,$6,$7,'site')`,
           [nome, tel, servico, data, hora, status, user_id]);

// U1: cliente antigo — veio em agosto e voltou em setembro
await ins('Cliente Um', '31911111111', 'Corte Masculino', '2031-08-10', '10:00', 'concluido', U1);
await ins('Cliente Um', '31911111111', 'Corte Masculino', '2031-09-02', '10:00', 'concluido', U1);

// U2: estreia em setembro
await ins('Cliente Dois', '31922222222', 'Corte & Barba', '2031-09-03', '14:00', 'concluido', U2);

// Encaixe manual, sem conta — estreia em setembro
await ins('Zé da Esquina', '31933333333', 'Barba', '2031-09-04', '10:00', 'concluido');

// Preço a combinar
await ins('Cliente Dois', '31922222222', 'Selagem', '2031-09-05', '09:00', 'concluido', U2);

// Ainda por vir e um cancelado
await ins('Cliente Um', '31911111111', 'Corte Masculino', '2031-09-28', '10:00', 'agendado', U1);
await ins('Fantasma', '31944444444', 'Corte Masculino', '2031-09-10', '11:00', 'cancelado');

const [r] = await q('SELECT * FROM public.resumo_mensal(2031, 9)');  // audit:ignore — SELECT * de função que retorna TABLE, não de tabela

console.log('▶ Contagens');
ok(r.atendidos === 4, 'atendidos = 4', String(r.atendidos));
ok(r.agendados === 1, 'agendados = 1', String(r.agendados));
ok(r.cancelados === 1, 'cancelados = 1', String(r.cancelados));

console.log('\n▶ Clientes');
// Um, Dois e Zé — o cancelado (Fantasma) não conta como cliente do mês
ok(r.clientes === 3, 'clientes distintos = 3 (cancelado não conta)', String(r.clientes));
// Dois e Zé estreiam em setembro; Um já vinha desde agosto
ok(r.novos === 2, 'novos = 2 (quem veio antes não é novo)', String(r.novos));

console.log('\n▶ Encaixe manual entra na conta');
{
  // Zé não tem user_id: se a função só olhasse user_id, sumiria da
  // contagem e quem atende veria menos clientes do que atendeu.
  const semConta = await q(`SELECT count(*)::int n FROM public.agendamentos
                             WHERE data BETWEEN '2031-09-01' AND '2031-09-30' AND user_id IS NULL
                               AND status <> 'cancelado'`);
  ok(semConta[0].n === 1 && r.clientes === 3,
     'cliente sem conta é contado pelo telefone', `sem conta: ${semConta[0].n}`);
}

console.log('\n▶ Serviço e horário mais frequentes');
ok(r.servico_top === 'Corte Masculino', 'serviço top = Corte Masculino', r.servico_top);
ok(r.servico_top_n === 2, 'com 2 ocorrências', String(r.servico_top_n));
ok(r.hora_top === '10:00', 'faixa mais movimentada = 10:00', r.hora_top);

console.log('\n▶ Faturamento (só preço fixo)');
// 45 (Corte) + 70 (Corte & Barba) + 30 (Barba) = 145; Selagem fica fora
ok(Number(r.faturamento) === 145,
   'soma apenas os de preço fixo: 45+70+30 = 145', String(r.faturamento));
ok(r.sem_preco === 1, 'e conta 1 atendimento "a combinar" à parte', String(r.sem_preco));
ok(!String(r.faturamento).includes('60'),
   'o "A partir de R$ 60" NÃO entrou na soma');

console.log('\n▶ Preço escrito do jeito brasileiro (F10)');
{
  // Quem atende edita o preço em Ajustes como escreveria num cartaz.
  // Antes, tirar tudo que não fosse dígito fazia "R$ 45,00" valer 4500.
  await db.query(`UPDATE public.servicos SET preco_str = 'R$ 45,00' WHERE nome = 'Corte Masculino'`);
  await db.query(`UPDATE public.servicos SET preco_str = 'R$ 30,00' WHERE nome = 'Barba'`);
  const [r2] = await q('SELECT * FROM public.resumo_mensal(2031, 9)');  // audit:ignore — SELECT * de função que retorna TABLE, não de tabela
  ok(Number(r2.faturamento) === 145, '"R$ 45,00" e "R$ 30,00" somam 145 (antes davam 7570)', String(r2.faturamento));
  await db.query(`UPDATE public.servicos SET preco_str = 'R$ 45' WHERE nome = 'Corte Masculino'`);
  await db.query(`UPDATE public.servicos SET preco_str = 'R$ 30' WHERE nome = 'Barba'`);
}

console.log('\n▶ Já passou e ninguém deu baixa (F26)');
{
  // Agendamento de um mês encerrado que segue "agendado" porque o
  // profissional não marcou nem atendido nem falta. Antes ele aparecia como
  // "Ainda por vir" num mês que já acabou.
  await ins('Esquecido', '31955555555', 'Corte Masculino', '2020-03-10', '10:00', 'agendado');
  const [m] = await q('SELECT * FROM public.resumo_mensal(2020, 3)');  // audit:ignore — SELECT * de função que retorna TABLE, não de tabela
  ok(m.agendados === 0, 'não conta como "por vir"', String(m.agendados));
  ok(m.sem_baixa === 1, 'conta como "sem baixa"', String(m.sem_baixa));
  ok(r.sem_baixa === 0, 'e setembro/2031, todo no futuro, não tem nenhum', String(r.sem_baixa));
}

console.log('\n▶ Mês sem movimento');
{
  const [vazio] = await q('SELECT * FROM public.resumo_mensal(2031, 1)');  // audit:ignore — SELECT * de função que retorna TABLE, não de tabela
  ok(vazio.atendidos === 0 && vazio.clientes === 0, 'zera sem quebrar');
  ok(Number(vazio.faturamento) === 0, 'faturamento zero, não nulo', String(vazio.faturamento));
  ok(vazio.servico_top === null, 'sem serviço top', String(vazio.servico_top));
}

console.log('\n▶ Não vaza para o mês vizinho');
{
  const [ago] = await q('SELECT * FROM public.resumo_mensal(2031, 8)');  // audit:ignore — SELECT * de função que retorna TABLE, não de tabela
  ok(ago.atendidos === 1, 'agosto conta só o seu (1)', String(ago.atendidos));
  ok(ago.novos === 1, 'e ali o Cliente Um era novo', String(ago.novos));
}

console.log(`\n${'═'.repeat(54)}`);
console.log(fail === 0 ? `✅ ${pass} testes passaram` : `❌ ${pass} passaram, ${fail} FALHARAM`);
await db.close();
process.exit(fail === 0 ? 0 : 1);
