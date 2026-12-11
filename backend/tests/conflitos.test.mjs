// ════════════════════════════════════════════════════════════════════
// Testa conflitos_das_datas() e mes_do_profissional() — migration 010.
//
//   node backend/tests/conflitos.test.mjs
//
// conflitos_das_datas é o que separa "fechei o dia" de "fechei o dia
// e três pessoas vão bater na porta". Se ela deixar alguém de fora,
// o erro só aparece com um cliente parado na calçada — por isso cada
// borda tem teste próprio.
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
  CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$ SELECT NULL::uuid $fn$;`);

for (const m of ['000_instalacao.sql', '003_agenda_v2.sql', '006_calendario_e_limite.sql',
                 '008_contato.sql', '010_conflitos_e_mes.sql', '011_fecha_funcoes.sql',
                 '012_correcoes_revisao.sql']) {
  await db.exec(sql(m));
}

const q = async (s, p) => (await db.query(s, p)).rows;
const iso = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

// Uma data futura garantida e que a Giovanna Lash abre (terça).
const [{ alvo }] = await q(`
  SELECT (SELECT gs::date FROM generate_series(
            (now() AT TIME ZONE 'America/Sao_Paulo')::date + 7,
            (now() AT TIME ZONE 'America/Sao_Paulo')::date + 20, interval '1 day') gs
           WHERE EXTRACT(DOW FROM gs) = 2 LIMIT 1) AS alvo`);
const ALVO = iso(alvo);

const ins = (hora, status = 'agendado', dur = 30, data = ALVO) =>
  db.query(`INSERT INTO public.agendamentos (nome,telefone,servico,data,horario,duracao_min,status,origem)
            VALUES ('Fulano','31911111111','Corte Masculino',$1,$2,$3,$4,'site')`,
           [data, hora, dur, status]);

await ins('10:00');
await ins('14:00');
await ins('18:00');
await ins('11:00', 'cancelado');      // cancelado não é conflito
await ins('12:00', 'concluido');      // já atendido, também não

console.log('▶ Fechar o dia inteiro');
{
  const r = await q('SELECT * FROM public.conflitos_das_datas($1)', [[ALVO]]);  // audit:ignore — função que retorna TABLE
  ok(r.length === 3, 'lista os 3 agendados', `veio ${r.length}`);
  ok(!r.some(x => String(x.horario).startsWith('11')), 'cancelado fica de fora');
  ok(!r.some(x => String(x.horario).startsWith('12')), 'concluído fica de fora');
  ok(String(r[0].horario) < String(r[1].horario), 'vem em ordem de horário');
  ok(r[0].telefone === '31911111111', 'traz o telefone para o WhatsApp');
}

console.log('\n▶ Encurtar o dia (sai às 17h)');
{
  const r = await q('SELECT * FROM public.conflitos_das_datas($1, $2, $3)',  // audit:ignore — função que retorna TABLE, não tabela
                    [[ALVO], '09:00', '17:00']);
  ok(r.length === 1, 'só quem fica fora da janela nova', `veio ${r.length}`);
  ok(String(r[0]?.horario).startsWith('18'), 'e é o das 18h', String(r[0]?.horario));
}

console.log('\n▶ Abrir mais tarde (entro às 12h)');
{
  const r = await q('SELECT * FROM public.conflitos_das_datas($1, $2, $3)',  // audit:ignore — função que retorna TABLE, não tabela
                    [[ALVO], '12:00', '20:00']);
  ok(r.length === 1 && String(r[0].horario).startsWith('10'), 'pega quem começa antes de abrir',
     r.map(x => x.horario).join(','));
}

console.log('\n▶ A borda: atendimento que TERMINA exatamente no fechamento');
{
  // 16:30 + 30min = 17:00. Cabe — o fim do range é exclusivo.
  await ins('16:30');
  const r = await q('SELECT * FROM public.conflitos_das_datas($1, $2, $3)',  // audit:ignore — função que retorna TABLE, não tabela
                    [[ALVO], '09:00', '17:00']);
  ok(!r.some(x => String(x.horario).startsWith('16:30')),
     '16:30+30min cabe num dia que fecha 17:00', r.map(x => x.horario).join(','));

  // 16:45 + 30min = 17:15. Estoura. Vai em outra data: no mesmo dia ele
  // sobreporia o das 16:30 e o banco recusaria o INSERT — a constraint
  // de sobreposição não deixa montar esse cenário lado a lado.
  const [{ d }] = await q(`SELECT ($1::date + 14)::text d`, [ALVO]);
  await ins('16:45', 'agendado', 30, d);
  const r2 = await q('SELECT * FROM public.conflitos_das_datas($1, $2, $3)',  // audit:ignore — função que retorna TABLE, não tabela
                     [[d], '09:00', '17:00']);
  ok(r2.some(x => String(x.horario).startsWith('16:45')),
     'mas 16:45+30min estoura e é acusado');
}

console.log('\n▶ Passado não conta');
{
  const [{ d }] = await q(`SELECT ((now() AT TIME ZONE 'America/Sao_Paulo')::date - 1)::text d`);
  await ins('10:00', 'agendado', 30, d);
  const r = await q('SELECT * FROM public.conflitos_das_datas($1)', [[d]]);  // audit:ignore — função que retorna TABLE, não tabela
  ok(r.length === 0, 'não adianta avisar quem já era', `veio ${r.length}`);
}

console.log('\n▶ Quem já está na maca também conta (F28)');
{
  // Começou há 10 minutos, termina daqui a 20. Antes o filtro olhava o
  // INÍCIO: fechar o dia agora deixava essa pessoa fora do aviso.
  await db.query(`
    INSERT INTO public.agendamentos (nome,telefone,servico,data,horario,duracao_min,status,origem)
    SELECT 'Na Maca','31977777777','Corte Masculino',
           ((now() AT TIME ZONE 'America/Sao_Paulo') - interval '10 minutes')::date,
           ((now() AT TIME ZONE 'America/Sao_Paulo') - interval '10 minutes')::time,
           30, 'agendado', 'site'`);
  const [{ d }] = await q(`SELECT ((now() AT TIME ZONE 'America/Sao_Paulo') - interval '10 minutes')::date::text d`);
  const r = await q('SELECT * FROM public.conflitos_das_datas($1)', [[d]]);  // audit:ignore — função que retorna TABLE
  ok(r.some(x => x.nome === 'Na Maca'), 'atendimento em andamento entra na lista', r.map(x => x.nome).join(','));
  await db.query(`DELETE FROM public.agendamentos WHERE nome = 'Na Maca'`);
}

console.log('\n▶ Várias datas de uma vez (o "repetir até")');
{
  const [{ d }] = await q(`SELECT ($1::date + 7)::text d`, [ALVO]);
  await ins('09:00', 'agendado', 30, d);
  const r = await q('SELECT * FROM public.conflitos_das_datas($1)', [[ALVO, d]]);  // audit:ignore — função que retorna TABLE, não tabela
  ok(r.length === 5, 'soma as duas datas', `veio ${r.length}`);
  ok(iso(r[0].data) === ALVO, 'ordenado por data', iso(r[0].data));
}

console.log('\n▶ Nenhum conflito');
{
  const [{ d }] = await q(`SELECT ($1::date + 60)::text d`, [ALVO]);
  const r = await q('SELECT * FROM public.conflitos_das_datas($1)', [[d]]);  // audit:ignore — função que retorna TABLE, não tabela
  ok(r.length === 0, 'dia sem ninguém devolve lista vazia');
}

console.log('\n▶ mes_do_profissional');
{
  const ano = +ALVO.slice(0, 4), mes = +ALVO.slice(5, 7);
  const r = await q('SELECT * FROM public.mes_do_profissional($1,$2)', [ano, mes]);  // audit:ignore — função que retorna TABLE
  ok(r.length >= 28 && r.length <= 31, 'devolve o mês inteiro', `${r.length} dias`);

  const dia = r.find(x => iso(x.data) === ALVO);
  ok(dia !== undefined, 'inclui o dia alvo');
  ok(dia?.agendados === 4, 'conta os agendados do dia', String(dia?.agendados));
  ok(dia?.atendidos === 1, 'e os atendidos à parte', String(dia?.atendidos));
  ok(dia?.aberto === true, 'terça está aberta');

  // Segunda é fechada no horário padrão semeado pela 003
  const seg = r.find(x => new Date(`${iso(x.data)}T12:00:00Z`).getUTCDay() === 1);
  ok(seg && seg.aberto === false, 'segunda aparece como fechada');
  ok(r.every(x => typeof x.livres === 'number'), 'toda linha traz livres');
}

console.log('\n▶ mes_do_profissional marca dia alterado');
{
  const ano = +ALVO.slice(0, 4), mes = +ALVO.slice(5, 7);
  await db.query(`INSERT INTO public.agenda_excecoes (data, fechado, abre, fecha, motivo)
                  VALUES ($1, false, '11:00', '16:00', 'Médico')`, [ALVO]);
  const r = await q('SELECT * FROM public.mes_do_profissional($1,$2)', [ano, mes]);  // audit:ignore
  const dia = r.find(x => iso(x.data) === ALVO);
  ok(dia?.alterado === true, 'sinaliza horário alterado');
  ok(dia?.motivo === 'Médico', 'e mostra o motivo', String(dia?.motivo));

  await db.query(`UPDATE public.agenda_excecoes SET fechado = true WHERE data = $1`, [ALVO]);
  const r2 = await q('SELECT * FROM public.mes_do_profissional($1,$2)', [ano, mes]);  // audit:ignore
  const dia2 = r2.find(x => iso(x.data) === ALVO);
  ok(dia2?.aberto === false, 'dia fechado deixa de estar aberto');
  ok(dia2?.alterado === false, 'fechado não é "alterado" — é fechado');
}

console.log(`\n${'═'.repeat(54)}`);
console.log(fail === 0 ? `✅ ${pass} testes passaram` : `❌ ${pass} passaram, ${fail} FALHARAM`);
await db.close();
process.exit(fail === 0 ? 0 : 1);
