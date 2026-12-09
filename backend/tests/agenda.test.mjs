// ════════════════════════════════════════════════════════════════════
// Testes da camada de agenda (migrations/003_agenda_v2.sql)
//
// Roda um Postgres de verdade em WASM (PGlite), aplica o baseline que
// espelha produção, aplica a migration e exercita as regras.
//
//   node backend/tests/agenda.test.mjs
//
// As datas são relativas a hoje — a suíte não envelhece.
// ════════════════════════════════════════════════════════════════════

import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'fs';

const sql = (arq) => readFileSync(new URL(`../migrations/${arq}`, import.meta.url), 'utf8');

const db = await PGlite.create();
await db.exec("SET TIME ZONE 'UTC';");
await db.exec(readFileSync(new URL('baseline.sql', import.meta.url), 'utf8'));

// Os dois, na ordem recomendada. O 000 é idempotente e, num banco que
// já existia, o que ele faz de útil é reparar as chaves estrangeiras.
await db.exec(sql('000_instalacao.sql'));
await db.exec(sql('003_agenda_v2.sql'));
await db.exec(sql('006_calendario_e_limite.sql'));
// Funções como estão em produção hoje: fechadas (011) e com as
// correções da revisão (012). Os 84 casos passam a valer para elas.
await db.exec(sql('011_fecha_funcoes.sql'));
await db.exec(sql('012_correcoes_revisao.sql'));

const CLIENTE1 = '11111111-1111-1111-1111-111111111111';
const CLIENTE2 = '22222222-2222-2222-2222-222222222222';

let pass = 0, fail = 0;
const q = async (sql, p) => (await db.query(sql, p)).rows;

function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${label}`); }
  else      { fail++; console.log(`  ✗ ${label}${extra ? '  → ' + extra : ''}`); }
}

async function criar({ user = CLIENTE1, nome = 'Teste', tel = '31900000000',
                       servico = 'Corte Masculino', data, hora, origem = 'site' }) {
  try {
    const r = await q('SELECT * FROM public.criar_agendamento($1,$2,$3,$4,$5,$6,$7)',  // audit:ignore — SELECT * de função que retorna TABLE, não de tabela
                      [user, nome, tel, servico, data, hora, origem]);
    return { row: r[0] };
  } catch (e) {
    return { erro: (e.message || '').replace(/^.*?:\s*/, '').trim() };
  }
}

const slots = (data, servico = null) =>
  q('SELECT hora::text, livre, motivo FROM public.slots_do_dia($1,$2)', [data, servico]);

const livres = async (data, servico = null) =>
  (await slots(data, servico)).filter(s => s.livre).map(s => s.hora.slice(0, 5));

const limparAgenda = () => db.exec(`
  UPDATE public.agendamentos SET status='cancelado';
  DELETE FROM public.bloqueios;
  DELETE FROM public.agenda_excecoes;`);

// ── Datas relativas: âncora na próxima terça pelo menos 3 dias à frente ──
const hoje = new Date(); hoje.setUTCHours(12, 0, 0, 0);
const iso  = d => d.toISOString().slice(0, 10);
const mais = (base, n) => { const d = new Date(base); d.setUTCDate(d.getUTCDate() + n); return d; };

let ancora = mais(hoje, 3);
while (ancora.getUTCDay() !== 2) ancora = mais(ancora, 1);   // 2 = terça

const TER  = iso(ancora);            // terça  — aberto 09-20
const QUA  = iso(mais(ancora, 1));   // quarta — aberto 09-20
const QUI  = iso(mais(ancora, 2));   // quinta — aberto 09-20
const SAB  = iso(mais(ancora, 4));   // sábado — aberto 09-16
const DOM  = iso(mais(ancora, 5));   // domingo — fechado
const SEG  = iso(mais(ancora, 6));   // segunda — fechado
const TER2 = iso(mais(ancora, 7));   // terça seguinte
const QUA2 = iso(mais(ancora, 8));   // quarta seguinte

// Além do teto de dias_futuros_max. Precisa cair num dia ABERTO, senão
// o teste de "profissional marca longe" recebe DIA_FECHADO em vez do erro
// que está testando — e passa ou falha conforme o dia em que roda.
let longe = mais(hoje, 200);
while (longe.getUTCDay() !== 2) longe = mais(longe, 1);
const LONGE = iso(longe);

{
  const d = await q(`SELECT EXTRACT(DOW FROM $1::date)::int a, EXTRACT(DOW FROM $2::date)::int b,
                            EXTRACT(DOW FROM $3::date)::int c, EXTRACT(DOW FROM $4::date)::int e`,
                    [TER, SAB, DOM, SEG]);
  const { a, b, c, e } = d[0];
  ok(a === 2 && b === 6 && c === 0 && e === 1,
     `âncoras de data corretas (${TER} é terça)`, `dow=${a},${b},${c},${e}`);
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 0. Migração por cima de dados que já existiam');
{
  // origem era texto livre ('cliente', 'whatsapp-bot'). A restrição nova
  // só aceita site/admin/app — sem normalizar, a migration aborta com
  // "check constraint is violated by some row".
  const origens = await q(`SELECT DISTINCT origem FROM public.agendamentos ORDER BY 1`);
  ok(origens.every(o => ['site', 'admin', 'app'].includes(o.origem)),
     'rótulos antigos de origem foram normalizados',
     origens.map(o => o.origem).join(', '));

  const antigos = await q(`SELECT nome, duracao_min, periodo::text FROM public.agendamentos
                            WHERE data < '2021-01-01' ORDER BY data`);
  ok(antigos.length === 3, 'as três linhas antigas continuam lá', String(antigos.length));
  ok(antigos.every(a => a.duracao_min > 0), 'todas ganharam duração');

  // 'Corte & Barba' dura 60min — o backfill precisa ler da tabela de
  // serviços, não chutar 30 para todo mundo
  const barba = antigos.find(a => a.nome === 'Matheus Fernandes');
  ok(barba?.duracao_min === 60, 'duração veio do serviço, não de um chute', String(barba?.duracao_min));

  // a view antiga não pode quebrar com a coluna gerada nova
  const view = await q(`SELECT count(*)::int n FROM public.horarios_ocupados`);
  ok(view[0].n >= 1, 'a view horarios_ocupados sobreviveu', String(view[0].n));

  // A chave estrangeira de profiles veio SEM cascade neste banco (criada
  // à mão no painel). Sem reparo, apagar um cliente falha.
  const fk = await q(`
    SELECT conrelid::regclass::text AS tabela, confdeltype
      FROM pg_constraint
     WHERE contype='f' AND confrelid='auth.users'::regclass
       AND conrelid IN ('public.profiles'::regclass,'public.agendamentos'::regclass)`);
  ok(fk.find(r => r.tabela.includes('profiles'))?.confdeltype === 'c',
     'chave de profiles reparada para ON DELETE CASCADE');
  ok(fk.find(r => r.tabela.includes('agendamentos'))?.confdeltype === 'n',
     'chave de agendamentos reparada para ON DELETE SET NULL');

  let erroApagar = null;
  try { await db.query(`DELETE FROM auth.users WHERE id=$1`, [CLIENTE2]); }
  catch (e) { erroApagar = e.message; }
  ok(erroApagar === null, 'apagar um cliente deixa de dar erro de chave', erroApagar?.slice(0, 80));

  // Recria para os testes seguintes. Só a conta: o gatilho instalado
  // pelo 000 cria o perfil sozinho a partir do metadata.
  await db.query(
    `INSERT INTO auth.users (id, email, raw_user_meta_data)
     VALUES ($1,'cliente2@teste.com','{"nome":"Cliente Dois","telefone":"31922222222"}'::jsonb)`,
    [CLIENTE2]);

  const recriado = await q(`SELECT nome FROM public.profiles WHERE id=$1`, [CLIENTE2]);
  ok(recriado[0]?.nome === 'Cliente Dois',
     'e cadastrar de novo recria o perfil pelo gatilho', recriado[0]?.nome);
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 1. Grade padrão da semana (o que hoje está cravado no código)');
{
  const ter = await livres(TER);
  ok(ter[0] === '09:00',     'terça abre 09:00', ter[0]);
  ok(ter.at(-1) === '19:30', 'terça último slot 19:30', ter.at(-1));

  const sab = await livres(SAB);
  ok(sab.at(-1) === '15:30', 'sábado último slot 15:30 (fecha 16h)', sab.at(-1));

  ok((await slots(DOM)).length === 0, 'domingo sem nenhum slot');
  ok((await slots(SEG)).length === 0, 'segunda sem nenhum slot');
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 2. A duração do serviço muda o que cabe');
{
  ok((await livres(SAB, 'Corte Masculino')).at(-1) === '15:30',
     'corte de 30min cabe até 15:30 no sábado');
  ok((await livres(SAB, 'Corte & Selagem')).at(-1) === '14:30',
     'selagem de 90min só até 14:30 no sábado');

  const r = await criar({ data: SAB, hora: '15:00', servico: 'Corte & Selagem' });
  ok(r.erro === 'FORA_DO_HORARIO', 'selagem às 15:00 no sábado é recusada', r.erro ?? 'passou!');
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 3. Agendamento duplicado é impossível');
{
  await limparAgenda();
  const a = await criar({ data: TER, hora: '10:00' });
  ok(!!a.row, 'primeiro agendamento às 10:00 entra', a.erro);

  const b = await criar({ user: CLIENTE2, data: TER, hora: '10:00' });
  ok(b.erro === 'SLOT_OCUPADO', 'segundo no mesmo horário é recusado', b.erro ?? 'passou!');

  // A trava de verdade: INSERT direto, driblando toda a lógica da aplicação
  let travou = false;
  try {
    await db.query(`INSERT INTO public.agendamentos (nome, servico, data, horario, duracao_min)
                    VALUES ('Bypass', 'Corte Masculino', $1, '10:00', 30)`, [TER]);
  } catch (e) { travou = /ag_sem_sobreposicao|conflicting key|exclusion/i.test(e.message); }
  ok(travou, 'INSERT direto no banco também é barrado pela constraint');

  ok(!(await livres(TER)).includes('10:00'), '10:00 sumiu da grade');
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 4. Sobreposição parcial (o furo antigo da duração)');
{
  await limparAgenda();
  const a = await criar({ data: QUA, hora: '14:00', servico: 'Corte & Barba' }); // 60min
  ok(!!a.row, 'Corte & Barba (60min) às 14:00 entra', a.erro);

  const b = await criar({ user: CLIENTE2, data: QUA, hora: '14:30' });
  ok(b.erro === 'SLOT_OCUPADO', '14:30 recusado — cai dentro dos 60min', b.erro ?? 'passou!');

  const c = await criar({ user: CLIENTE2, data: QUA, hora: '13:30' });
  ok(!!c.row, '13:30 aceito — termina exatamente quando o outro começa', c.erro);
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 5. Cancelar libera o horário');
{
  await limparAgenda();
  await criar({ data: TER, hora: '10:00' });
  await db.query(`UPDATE public.agendamentos SET status='cancelado'
                   WHERE data=$1 AND horario='10:00'`, [TER]);
  ok((await livres(TER)).includes('10:00'), '10:00 volta à grade após cancelamento');

  const r = await criar({ user: CLIENTE2, data: TER, hora: '10:00' });
  ok(!!r.row, 'outro cliente consegue pegar o horário liberado', r.erro);
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 6. Profissional fecha o dia');
{
  await limparAgenda();
  await db.query(`INSERT INTO public.agenda_excecoes (data, fechado, motivo)
                  VALUES ($1, true, 'Viagem')`, [TER2]);
  ok((await slots(TER2)).length === 0, 'dia fechado não oferece nenhum slot');

  const r = await criar({ data: TER2, hora: '10:00' });
  ok(r.erro === 'DIA_FECHADO', 'agendar em dia fechado é recusado', r.erro ?? 'passou!');
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 7. Profissional muda o horário de UM dia ("hoje saio mais cedo")');
{
  await db.query(`UPDATE public.agenda_excecoes
                     SET fechado=false, abre='11:00', fecha='17:00', motivo='Saio mais cedo'
                   WHERE data=$1`, [TER2]);
  const l = await livres(TER2);
  ok(l[0] === '11:00',     'passa a abrir 11:00', l[0]);
  ok(l.at(-1) === '16:30', 'último slot 16:30 (fecha 17h)', l.at(-1));

  const cedo = await criar({ data: TER2, hora: '09:30' });
  ok(cedo.erro === 'FORA_DO_HORARIO', '09:30 recusado — antes da abertura', cedo.erro ?? 'passou!');

  const tarde = await criar({ data: TER2, hora: '17:00' });
  ok(tarde.erro === 'FORA_DO_HORARIO', '17:00 recusado — depois do fechamento', tarde.erro ?? 'passou!');

  const meio = await criar({ data: TER2, hora: '11:30' });
  ok(!!meio.row, '11:30 aceito, dentro da janela nova', meio.erro);
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 8. Exceção que ABRE um dia normalmente fechado');
{
  await db.query(`INSERT INTO public.agenda_excecoes (data, fechado, abre, fecha, motivo)
                  VALUES ($1, false, '10:00', '14:00', 'Abertura especial')`, [DOM]);
  const l = await livres(DOM);
  ok(l[0] === '10:00',     'domingo abre por exceção', JSON.stringify(l.slice(0, 3)));
  ok(l.at(-1) === '13:30', 'e fecha às 14:00', l.at(-1));
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 9. Mensalista — reserva recorrente');
{
  await limparAgenda();
  // "Toda quarta 15:00-16:00 é do João", a partir desta semana, sem prazo
  const { rows: [b] } = await db.query(
    `INSERT INTO public.bloqueios (titulo, hora_inicio, hora_fim, dow, vigencia_inicio, telefone)
     VALUES ('João — mensalista', '15:00', '16:00', 3, $1, '31955555555') RETURNING id`, [QUA]);

  const l1 = await livres(QUA);
  ok(!l1.includes('15:00') && !l1.includes('15:30'), 'quarta 15:00 e 15:30 saem da grade');

  const s = (await slots(QUA)).find(x => x.hora.startsWith('15:00'));
  ok(s?.motivo === 'bloqueado', 'motivo do slot é "bloqueado"', s?.motivo);

  const r = await criar({ data: QUA, hora: '15:00' });
  ok(r.erro === 'HORARIO_BLOQUEADO', 'agendar no horário do mensalista é recusado', r.erro ?? 'passou!');

  ok(!(await livres(QUA2)).includes('15:00'),
     'repete na quarta seguinte, sem cadastrar de novo');

  // "o João não vem essa semana"
  await db.query(`INSERT INTO public.bloqueios_excecoes (bloqueio_id, data) VALUES ($1,$2)`,
                 [b.id, QUA2]);
  ok((await livres(QUA2)).includes('15:00'),
     'pular uma semana devolve o horário sem apagar a recorrência');
  ok(!(await livres(QUA)).includes('15:00'), 'e a semana anterior segue bloqueada');

  // vigência com prazo: encerrada antes da quarta seguinte
  await db.query(`UPDATE public.bloqueios SET vigencia_fim=$1 WHERE id=$2`, [QUA, b.id]);
  await db.query(`DELETE FROM public.bloqueios_excecoes WHERE bloqueio_id=$1`, [b.id]);
  ok((await livres(QUA2)).includes('15:00'), 'após o fim da vigência o horário volta a ser público');
  ok(!(await livres(QUA)).includes('15:00'), 'e dentro da vigência continua reservado');
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 10. Bloqueio avulso');
{
  await limparAgenda();
  await db.query(`INSERT INTO public.bloqueios (titulo, hora_inicio, hora_fim, data)
                  VALUES ('Médico', '09:00', '10:30', $1)`, [SAB]);
  const l = await livres(SAB);
  ok(!l.includes('09:00') && !l.includes('10:00'), 'sábado 09:00-10:30 bloqueado');
  ok(l.includes('10:30'), '10:30 segue livre — o bloqueio termina aí');
  ok((await livres(iso(mais(ancora, 11)))).includes('09:00'),
     'e não vaza para o sábado seguinte (bloqueio avulso não repete)');
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 11. Anti-trote');
{
  await limparAgenda();

  // O limite padrão é 1 (regra do negócio: mensalista é encaixe manual
  // de quem atende, não agenda pelo site). O teste segue valendo se o
  // profissional afrouxar o limite em Ajustes, por isso lê da config.
  const { max_ativos: teto } = (await q('SELECT max_ativos FROM public.agenda_config WHERE id=1'))[0];

  const aceitos = [];
  for (let i = 0; i < teto; i++) {
    const r = await criar({ user: CLIENTE2, data: QUI, hora: `${String(9 + i).padStart(2, '0')}:00` });
    if (r.row) aceitos.push(r.row);
  }
  ok(aceitos.length === teto, `os ${teto} agendamento(s) do teto entram`, String(aceitos.length));

  const excedente = await criar({ user: CLIENTE2, data: QUI, hora: `${String(9 + teto).padStart(2, '0')}:00` });
  ok(excedente.erro === 'LIMITE_ATINGIDO', 'o seguinte é barrado', excedente.erro ?? 'passou!');

  const anon = await criar({ user: null, data: QUI, hora: '12:00' });
  ok(anon.erro === 'LOGIN_OBRIGATORIO', 'agendamento sem login é recusado', anon.erro ?? 'passou!');

  await db.query(`UPDATE public.profiles SET bloqueado=true WHERE id=$1`, [CLIENTE1]);
  const bloq = await criar({ user: CLIENTE1, data: QUI, hora: '12:00' });
  ok(bloq.erro === 'CLIENTE_BLOQUEADO', 'cliente bloqueado não agenda', bloq.erro ?? 'passou!');
  await db.query(`UPDATE public.profiles SET bloqueado=false WHERE id=$1`, [CLIENTE1]);

  const passado = await criar({ data: iso(mais(hoje, -30)), hora: '10:00' });
  ok(passado.erro === 'MUITO_EM_CIMA', 'data no passado é recusada', passado.erro ?? 'passou!');

  const longe = await criar({ data: LONGE, hora: '10:00' });
  ok(longe.erro === 'MUITO_LONGE', 'data além do teto de 60 dias é recusada', longe.erro ?? 'passou!');

  const svc = await criar({ data: QUI, hora: '13:00', servico: 'Massagem' });
  ok(svc.erro === 'SERVICO_INVALIDO', 'serviço inexistente é recusado', svc.erro ?? 'passou!');

  // serviço desativado por quem atende some da grade e para de aceitar agendamento
  await db.query(`UPDATE public.servicos SET ativo=false WHERE nome='Tintura'`);
  const off = await criar({ data: QUI, hora: '13:00', servico: 'Tintura' });
  ok(off.erro === 'SERVICO_INVALIDO', 'serviço desativado é recusado', off.erro ?? 'passou!');
  await db.query(`UPDATE public.servicos SET ativo=true WHERE nome='Tintura'`);
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 12. Quem atende tem mais liberdade que o cliente');
{
  await limparAgenda();
  // Antecedência de 30 dias: QUI está a menos de 10 dias, então o
  // cliente é barrado e quem atende não. Isola exatamente o bypass.
  await db.query(`UPDATE public.agenda_config SET antecedencia_min = 43200`);

  const cli = await criar({ data: QUI, hora: '10:00' });
  ok(cli.erro === 'MUITO_EM_CIMA', 'cliente barrado pela antecedência mínima', cli.erro ?? 'passou!');

  const adm = await criar({ user: null, nome: 'Encaixe', data: QUI, hora: '10:00', origem: 'admin' });
  ok(!!adm.row, 'profissional encaixa no mesmo horário, sem conta vinculada', adm.erro);

  await db.query(`UPDATE public.agenda_config SET antecedencia_min = 60`);

  const longe = await criar({ user: null, nome: 'Reserva', data: LONGE, hora: '10:00', origem: 'admin' });
  ok(!!longe.row, 'profissional marca além do teto de 60 dias', longe.erro);

  const dup = await criar({ user: null, nome: 'Dup', data: QUI, hora: '10:00', origem: 'admin' });
  ok(dup.erro === 'SLOT_OCUPADO', 'nem quem atende consegue marcar dois no mesmo horário', dup.erro ?? 'passou!');

  const fechado = await criar({ user: null, nome: 'X', data: SEG, hora: '10:00', origem: 'admin' });
  ok(fechado.erro === 'DIA_FECHADO', 'profissional também é barrado em dia fechado', fechado.erro ?? 'passou!');
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 13. Remarcar valida igual a criar');
{
  await limparAgenda();
  const { row: ag } = await criar({ data: QUI, hora: '09:00' });
  await criar({ user: CLIENTE2, data: QUI, hora: '10:00' });

  let erro = null;
  try {
    await db.query(`SELECT public.remarcar_agendamento($1,$2,'10:00','Corte Masculino')`, [ag.id, QUI]);
  } catch (e) { erro = (e.message || '').replace(/^.*?:\s*/, '').trim(); }
  ok(erro === 'SLOT_OCUPADO', 'remarcar para horário ocupado é recusado', erro ?? 'passou!');

  const r = await q(`SELECT * FROM public.remarcar_agendamento($1,$2,'14:00','Corte & Barba')`,  // audit:ignore — SELECT * de função que retorna TABLE, não de tabela
                    [ag.id, QUI]);
  ok(r[0]?.duracao_min === 60, 'remarcar com outro serviço atualiza a duração', String(r[0]?.duracao_min));
  ok((await livres(QUI)).includes('09:00'), 'e o horário antigo volta para a grade');
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 14. Aviso de conflito antes de criar bloqueio recorrente');
{
  await limparAgenda();
  await criar({ data: QUA, hora: '15:00' });                          // quarta, dow=3
  await criar({ user: CLIENTE2, data: QUA, hora: '09:00' });          // fora da janela

  const c = await q(`SELECT * FROM public.conflitos_do_bloqueio('15:00','16:00',NULL,3::smallint,NULL,NULL)`);  // audit:ignore — SELECT * de função que retorna TABLE, não de tabela
  ok(c.length === 1, `lista o agendamento que a reserva recorrente atropelaria`, `achou ${c.length}`);
  ok(c[0]?.horario?.startsWith('15:'), 'e é justamente o das 15:00', c[0]?.horario);

  const vazio = await q(`SELECT * FROM public.conflitos_do_bloqueio('17:00','18:00',NULL,3::smallint,NULL,NULL)`);  // audit:ignore — SELECT * de função que retorna TABLE, não de tabela
  ok(vazio.length === 0, 'janela sem agendamento não reporta conflito');
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 15. Resumo do mês (calendário)');
{
  await limparAgenda();
  await db.query(`INSERT INTO public.agenda_excecoes (data, fechado, motivo)
                  VALUES ($1, true, 'Folga')`, [QUA]);

  const [ano, mes] = TER.split('-').map(Number);
  const r = await q('SELECT data::text, aberto, livres, total FROM public.resumo_do_mes($1,$2)', [ano, mes]);

  ok(r.length >= 28 && r.length <= 31, `devolve o mês inteiro numa chamada (${r.length} dias)`);

  const ter = r.find(x => x.data === TER);
  const dom = r.find(x => x.data === DOM);
  const qua = r.find(x => x.data === QUA);

  ok(ter?.aberto === true && ter.livres > 0, 'terça aparece aberta com vagas', JSON.stringify(ter));
  ok(dom?.aberto === false && dom.total === 0, 'domingo aparece fechado', JSON.stringify(dom));
  ok(qua?.aberto === false, 'dia com exceção "fechado" aparece fechado', JSON.stringify(qua));

  // dia aberto porém lotado precisa se distinguir de dia fechado
  await db.query(`DELETE FROM public.agenda_excecoes WHERE data=$1`, [QUA]);
  await db.query(`INSERT INTO public.bloqueios (titulo, hora_inicio, hora_fim, data)
                  VALUES ('Cheio', '09:00', '20:00', $1)`, [QUA]);
  const r2 = await q('SELECT data::text, aberto, livres, total, encerrado FROM public.resumo_do_mes($1,$2)', [ano, mes]);
  const lotado = r2.find(x => x.data === QUA);
  ok(lotado?.aberto === true && lotado.livres === 0,
     'dia aberto e lotado ≠ dia fechado', JSON.stringify(lotado));
  ok(lotado?.encerrado === false,
     'e lotado NÃO é encerrado — o calendário pinta de vermelho só esse caso',
     String(lotado?.encerrado));
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 15b. Dia que já acabou não é "lotado"');
{
  // O bug: abrindo o site às 21h de terça, a própria terça aparecia em
  // VERMELHO (lotado), como se estivesse disputada — quando ela apenas
  // tinha encerrado. Sem `encerrado`, um dia com total>0 e livres=0 era
  // indistinguível entre "encheu" e "passou da hora".
  //
  // Usa ONTEM aberto por exceção: todos os slots ficam no passado
  // independentemente da hora em que a suíte rodar.
  const ontem = iso(mais(hoje, -1));
  await db.query(`INSERT INTO public.agenda_excecoes (data, fechado, abre, fecha, motivo)
                  VALUES ($1, false, '09:00', '20:00', 'aberto no passado')
                  ON CONFLICT (data) DO UPDATE
                    SET fechado=false, abre='09:00', fecha='20:00'`, [ontem]);

  const slotsOntem = await slots(ontem);
  ok(slotsOntem.length > 0, 'ontem tem grade (foi aberto por exceção)', String(slotsOntem.length));
  ok(slotsOntem.every(s => s.motivo === 'passado'),
     'e todos os horários estão marcados como passados');

  const [ano, mes] = ontem.split('-').map(Number);
  const r = await q('SELECT data::text, aberto, livres, total, encerrado FROM public.resumo_do_mes($1,$2)', [ano, mes]);
  const d = r.find(x => x.data === ontem);

  ok(d?.encerrado === true, 'resumo_do_mes marca o dia como encerrado', JSON.stringify(d));
  ok(d?.livres === 0, 'sem horário livre, como esperado', String(d?.livres));
  ok(d?.aberto === true,
     'e segue "aberto" — quem decide a cor é `encerrado`, não `aberto`', String(d?.aberto));

  await db.query(`DELETE FROM public.agenda_excecoes WHERE data=$1`, [ontem]);
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 15c. Um agendamento em aberto por conta');
{
  const cfg = await q('SELECT max_ativos FROM public.agenda_config WHERE id=1');
  ok(cfg[0].max_ativos === 1, 'o limite padrão é 1', String(cfg[0].max_ativos));

  await limparAgenda();
  const a = await criar({ data: QUI, hora: '09:00' });
  ok(!!a.row, 'o primeiro agendamento entra', a.erro);

  const b = await criar({ data: QUI, hora: '11:00' });
  ok(b.erro === 'LIMITE_ATINGIDO', 'o segundo da mesma conta é recusado', b.erro ?? 'passou!');

  // cancelar libera a vez
  await db.query(`UPDATE public.agendamentos SET status='cancelado' WHERE id=$1`, [a.row.id]);
  const c = await criar({ data: QUI, hora: '11:00' });
  ok(!!c.row, 'cancelando, dá para marcar outro', c.erro);

  // quem atende não é afetado pelo limite — mensalista é encaixe manual
  const adm = await criar({ user: null, nome: 'Mensalista', data: QUI, hora: '13:00', origem: 'admin' });
  ok(!!adm.row, 'e quem atende segue encaixando quantos precisar', adm.erro);
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ 16. Nenhuma tabela é acessível pela chave pública');
{
  // Deny by default: sem policy, anon e authenticated não leem nem
  // escrevem nada. Todo acesso passa pelo Worker, que usa service_role.
  //
  // Havia policies em profiles para o cliente cuidar do próprio perfil,
  // e o UPDATE estava invertido: WITH CHECK (... AND NOT bloqueado)
  // valida a linha NOVA, então gravar bloqueado=false SATISFAZIA a
  // condição — cliente bloqueado se desbloqueava sozinho. Foram
  // removidas na 007; este teste impede que voltem.
  const pols = await q(`
    SELECT c.relname, count(*)::int AS n
      FROM pg_policy p
      JOIN pg_class c ON c.oid = p.polrelid
      JOIN pg_namespace ns ON ns.oid = c.relnamespace
     WHERE ns.nspname = 'public'
     GROUP BY c.relname`);

  ok(pols.length === 0, 'nenhuma tabela do schema public tem policy',
     pols.map(p => `${p.relname}:${p.n}`).join(', '));

  // Só as tabelas que 000 e 003 criam/gerenciam. Legado do baseline
  // (assinantes, dias_bloqueados) é o que a 004 fecha e remove — está
  // coberto em limpeza.test.mjs.
  const semRls = await q(`
    SELECT c.relname FROM pg_class c
      JOIN pg_namespace ns ON ns.oid = c.relnamespace
     WHERE ns.nspname='public' AND c.relkind='r' AND NOT c.relrowsecurity
       AND c.relname IN ('agendamentos','profiles','servicos','horario_semana',
                         'agenda_excecoes','bloqueios','bloqueios_excecoes','agenda_config')`);
  ok(semRls.length === 0, 'e as tabelas da agenda estão com RLS ligado',
     semRls.map(r => r.relname).join(', '));
}

console.log(`\n${'═'.repeat(52)}`);
console.log(fail === 0 ? `✅ ${pass} testes passaram` : `❌ ${pass} passaram, ${fail} FALHARAM`);
await db.close();
process.exit(fail === 0 ? 0 : 1);
