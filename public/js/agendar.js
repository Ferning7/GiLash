// ── Fluxo de agendamento ──
//
// Diferença central em relação à versão anterior: esta página NÃO
// calcula horário. Nem abertura, nem fechamento, nem duração, nem
// sobreposição. Ela pinta o que /api/agenda/* devolve. Toda a regra
// vive em slots_do_dia(), no banco — a mesma função que valida a
// gravação, então a tela não tem como oferecer o que a API recusa.

import { config, exigirLogin, sair } from './auth.js';
import { confirmar as perguntar } from './ui.js';
import { api, toast, hojeISO, somarDias, dataLonga, dataCurta,
         MESES_LONGOS, html, pintar, montarRodape } from './ui.js';

const $ = (id) => document.getElementById(id);

const estado = {
  eu: null,
  cfg: null,
  servico: null,          // { nome, preco_str, duracao_min }: um serviço ou a soma dos escolhidos
  escolhidos: [],         // serviços escolhidos, na ordem (até MAX_SERVICOS)
  data: null,             // 'YYYY-MM-DD'
  horario: null,          // 'HH:MM'
  mesVisivel: null,       // { ano, mes }
  diasDoMes: new Map(),   // 'YYYY-MM-DD' → { aberto, livres, total }
};

// ════════════════════════════════════════════════════════════
// 1. SERVIÇOS
// ════════════════════════════════════════════════════════════

/** 240 → "4h", 90 → "1h30", 45 → "45 min" */
function duracaoLegivel(min) {
  const h = Math.floor(min / 60), m = min % 60;
  if (!h) return `${m} min`;
  return m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`;
}

// Até 3 serviços no mesmo horário (ex.: cílios + sobrancelha). Viram um
// agendamento só, com os nomes unidos por " + " e a duração somada; o
// banco (duracao_servicos, migration 017) confere a mesma regra.
const MAX_SERVICOS = 3;
const SEPARADOR = ' + ';

const precoNumero = (p) => {
  const m = String(p ?? '').match(/^\s*R\$\s*([\d.]+(?:,\d{1,2})?)\s*$/);
  return m ? Number(m[1].replace(/\./g, '').replace(',', '.')) : null;
};
const reais = (v) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 0 });

/** Junta serviços num só: nome com " + ", duração e preço somados. */
function combinar(lista) {
  if (!lista.length) return null;
  if (lista.length === 1) return lista[0];
  const precos = lista.map(s => precoNumero(s.preco_str));
  return {
    nome:        lista.map(s => s.nome).join(SEPARADOR),
    duracao_min: lista.reduce((t, s) => t + s.duracao_min, 0),
    preco_str:   precos.every(v => v !== null)
      ? reais(precos.reduce((t, v) => t + v, 0))
      : lista.map(s => s.preco_str).join(SEPARADOR),
  };
}

/** Cartão "Seu horário" de quem já tem agendamento em aberto. */
function pintarBilhete(a) {
  const d = new Date(`${a.data}T12:00:00`);
  const partes = String(a.servico).split(SEPARADOR)
    .map(n => estado.cfg.servicos?.find(s => s.nome === n));
  const serv = partes.every(Boolean) ? combinar(partes) : null;
  $('bilheteServico').textContent = a.servico;
  $('bilheteDia').textContent     = String(d.getDate()).padStart(2, '0');
  $('bilheteMes').textContent     = d.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '');
  const semana = d.toLocaleDateString('pt-BR', { weekday: 'long' });
  $('bilheteSemana').textContent  = semana[0].toUpperCase() + semana.slice(1);
  $('bilheteHora').textContent    = String(a.horario).slice(0, 5);
  $('bilheteExtra').textContent   = [
    a.duracao_min && duracaoLegivel(a.duracao_min),
    serv?.preco_str,
  ].filter(Boolean).join(' · ');
}

function pintarServicos() {
  const wrap = $('listaServicos');
  const lista = estado.cfg.servicos ?? [];

  if (!lista.length) {
    pintar(wrap, html`<div class="vazio"><span>✨</span>Nenhum serviço disponível no momento.</div>`);
    return;
  }

  const botao = (s) => html`
    <button class="servico" type="button" role="button" aria-pressed="false"
            data-servico="${s.nome}">
      <span>
        <span class="servico-nome">${s.nome}</span>
        <span class="servico-dur">${duracaoLegivel(s.duracao_min)}</span>
      </span>
      <span class="servico-preco">${s.preco_str}</span>
    </button>`;

  const principais     = lista.filter(s => s.categoria === 'principal');
  const complementares = lista.filter(s => s.categoria !== 'principal');

  pintar(wrap, html`
    ${principais.map(botao)}
    ${complementares.length > 0 && html`
      <div class="painel-titulo" style="margin:1rem 0 .3rem;">Complementares</div>
      ${complementares.map(botao)}`}`);
}

async function escolherServico(nome) {
  const s = estado.cfg.servicos.find(x => x.nome === nome);
  if (!s) return;
  const atual = estado.escolhidos;

  if (atual.some(x => x.nome === nome)) {
    // Tocar de novo num escolhido tira ele da lista
    estado.escolhidos = atual.filter(x => x.nome !== nome);
  } else if (!atual.length) {
    estado.escolhidos = [s];
  } else {
    if (atual.length >= MAX_SERVICOS) {
      toast(`Dá para juntar até ${MAX_SERVICOS} serviços no mesmo horário.`, 'erro');
      return;
    }
    // Confirma o segundo (e o terceiro): pode ter sido um toque sem querer
    const junto = combinar([...atual, s]);
    const ok = await perguntar({
      titulo: atual.length === 1 ? 'Fazer os dois no mesmo horário?' : 'Juntar mais este serviço?',
      texto:  `${junto.nome}. Total: ${duracaoLegivel(junto.duracao_min)} · ${junto.preco_str}. `
            + `Se queria trocar de serviço, cancele e toque no que está marcado para desmarcar.`,
      confirmar: atual.length === 1 ? 'Fazer os dois' : 'Juntar',
    });
    if (!ok) return;
    estado.escolhidos = [...atual, s];
  }

  estado.servico = combinar(estado.escolhidos);
  estado.data = null;
  estado.horario = null;

  const nomes = new Set(estado.escolhidos.map(x => x.nome));
  document.querySelectorAll('[data-servico]').forEach(el => {
    el.setAttribute('aria-pressed', String(nomes.has(el.dataset.servico)));
  });

  if (!estado.servico) {
    $('painelData').classList.add('oculto');
    $('painelHorario').classList.add('oculto');
    $('passo2').classList.remove('feito');
    $('passo3').classList.remove('feito');
    atualizarResumo();
    return;
  }

  $('painelData').classList.remove('oculto');
  $('painelHorario').classList.add('oculto');
  $('passo2').classList.add('feito');
  $('passo3').classList.remove('feito');

  const hoje = hojeISO();
  estado.mesVisivel = { ano: +hoje.slice(0, 4), mes: +hoje.slice(5, 7) };

  atualizarResumo();
  carregarMes();
  $('painelData').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ════════════════════════════════════════════════════════════
// 2. CALENDÁRIO
// ════════════════════════════════════════════════════════════

async function carregarMes() {
  const { ano, mes } = estado.mesVisivel;
  $('calMes').textContent = `${MESES_LONGOS[mes - 1]} ${ano}`;
  pintar($('calGrade'), html`<div class="carregando" style="grid-column:1/-1">Carregando</div>`);

  try {
    const { dias } = await api(
      `/agenda/mes?ano=${ano}&mes=${mes}&servico=${encodeURIComponent(estado.servico.nome)}`);

    estado.diasDoMes = new Map(dias.map(d => [d.data, d]));
    pintarCalendario();
  } catch (err) {
    pintar($('calGrade'), html`<div class="vazio" style="grid-column:1/-1">${err.message}</div>`);
  }
}

function pintarCalendario() {
  const { ano, mes } = estado.mesVisivel;
  const grade = $('calGrade');

  const primeiro   = new Date(ano, mes - 1, 1).getDay();
  const totalDias  = new Date(ano, mes, 0).getDate();
  const hoje       = hojeISO();
  const ultimoDia  = somarDias(hoje, estado.cfg.diasFuturosMax ?? 60);

  // `partes` e não `html`: esse era o nome da variável aqui, e agora
  // colidiria com a função de template importada.
  const partes = [
    ...['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].map(d => html`<div class="cal-dow">${d}</div>`),
    ...Array.from({ length: primeiro }, () => html`<div class="cal-dia vazio"></div>`),
  ];

  for (let dia = 1; dia <= totalDias; dia++) {
    const iso  = `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
    const info = estado.diasDoMes.get(iso);

    const longeDemis = iso > ultimoDia;
    const aberto     = info?.aberto === true;
    const temVaga    = aberto && (info?.livres ?? 0) > 0;

    // "encerrado" = a grade do dia existe, mas já passou inteira.
    // Para quem está agendando isso é igual a dia fechado — pintar de
    // vermelho ("lotado") fazia parecer disputadíssimo às 21h de terça.
    // Data anterior a hoje conta como encerrada pelo mesmo motivo.
    const encerrado = iso < hoje || info?.encerrado === true;

    const indisponivel = encerrado || longeDemis || !temVaga;
    const classes = ['cal-dia'];
    if (aberto && !temVaga && !encerrado) classes.push('lotado');

    partes.push(html`
      <button class="${classes.join(' ')}" type="button" data-dia="${iso}"
              aria-pressed="${String(estado.data === iso)}"
              ${indisponivel ? 'disabled' : ''}
              aria-label="${dia} de ${MESES_LONGOS[mes - 1]}">
        ${dia}
        ${aberto && !encerrado && html`<span class="ponto"></span>`}
      </button>`);
  }

  pintar(grade, html`${partes}`);
}

function podeVoltarMes() {
  const hoje = hojeISO();
  const { ano, mes } = estado.mesVisivel;
  return `${ano}-${String(mes).padStart(2, '0')}` > hoje.slice(0, 7);
}

function mudarMes(delta) {
  const d = new Date(estado.mesVisivel.ano, estado.mesVisivel.mes - 1 + delta, 1);
  estado.mesVisivel = { ano: d.getFullYear(), mes: d.getMonth() + 1 };
  $('mesAnterior').disabled = !podeVoltarMes();
  carregarMes();
}

// ════════════════════════════════════════════════════════════
// 3. HORÁRIOS
// ════════════════════════════════════════════════════════════

async function escolherData(iso) {
  estado.data = iso;
  estado.horario = null;

  document.querySelectorAll('[data-dia]').forEach(el => {
    el.setAttribute('aria-pressed', String(el.dataset.dia === iso));
  });

  $('painelHorario').classList.remove('oculto');
  $('rotuloDia').textContent = dataLonga(iso);
  pintar($('listaSlots'), html`<div class="carregando" style="grid-column:1/-1">Carregando horários</div>`);
  $('passo3').classList.add('feito');

  atualizarResumo();
  $('painelHorario').scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  try {
    const r = await api(
      `/agenda/dia?data=${iso}&servico=${encodeURIComponent(estado.servico.nome)}`);
    pintarSlots(r);
  } catch (err) {
    pintar($('listaSlots'), html`<div class="vazio" style="grid-column:1/-1">${err.message}</div>`);
  }
}

function pintarSlots({ slots, aberto }) {
  const wrap = $('listaSlots');

  if (!aberto) {
    pintar(wrap, html`<div class="vazio" style="grid-column:1/-1"><span>🚪</span>Sem atendimento nesse dia.</div>`);
    return;
  }

  const livres = slots.filter(s => s.livre);
  if (!livres.length) {
    pintar(wrap, html`<div class="vazio" style="grid-column:1/-1"><span>😕</span>Todos os horários desse dia já foram preenchidos.</div>`);
    return;
  }

  pintar(wrap, html`${slots.map(s => html`
    <button class="slot" type="button" data-hora="${s.hora}"
            aria-pressed="false" ${s.livre ? '' : 'disabled'}
            title="${s.livre ? 'Disponível' : rotuloMotivo(s.motivo)}">
      ${s.hora}
    </button>`)}`);
}

const rotuloMotivo = (m) => ({
  ocupado:   'Já reservado',
  bloqueado: 'Reservado pela Giovanna Lash',
  passado:   'Horário já passou',
}[m] ?? 'Indisponível');

function escolherHorario(hora) {
  estado.horario = hora;

  document.querySelectorAll('[data-hora]').forEach(el => {
    el.setAttribute('aria-pressed', String(el.dataset.hora === hora));
  });

  $('painelConfirmar').classList.remove('oculto');
  atualizarResumo();
  $('painelConfirmar').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ════════════════════════════════════════════════════════════
// 4. CONFIRMAÇÃO
// ════════════════════════════════════════════════════════════

function atualizarResumo() {
  const def = (id, valor) => {
    const el = $(id);
    el.textContent = valor ?? '—';
    el.classList.toggle('vazio-val', !valor);
  };

  def('resServico', estado.servico?.nome);
  def('resData',    estado.data ? dataCurta(estado.data) : null);
  def('resHorario', estado.horario);
  $('resPreco').textContent = estado.servico?.preco_str ?? '—';

  // Só deixa voltar para etapa que já está visível — não faz sentido
  // pular para "horário" antes de escolher o dia.
  document.querySelectorAll('[data-voltar]').forEach(b => {
    b.disabled = $(b.dataset.voltar)?.classList.contains('oculto') ?? true;
  });

  $('btnConfirmar').disabled = !(estado.servico && estado.data && estado.horario);
}

async function confirmar() {
  const btn = $('btnConfirmar');
  const aviso = $('avisoConfirmar');
  aviso.classList.add('oculto');

  btn.disabled = true;
  const rotulo = [...btn.childNodes];   // guarda o texto com a seta
  btn.textContent = 'Confirmando…';

  try {
    // Nome e telefone vêm do perfil, no servidor. O cliente não escolhe
    // em nome de quem agenda: com o limite de um horário por conta, nome
    // livre viraria brecha e quem atende não poderia confiar no cadastro.
    const r = await api('/agendamentos', {
      corpo: {
        servico: estado.servico.nome,
        data:    estado.data,
        horario: estado.horario,
      },
    });
    mostrarSucesso(r);
  } catch (err) {
    aviso.textContent = err.message;
    aviso.className = 'aviso mt';

    // Se o horário foi tomado enquanto a pessoa decidia, recarrega a
    // grade em vez de deixá-la tentando de novo no mesmo lugar.
    if (err.codigo === 'SLOT_OCUPADO' || err.codigo === 'HORARIO_BLOQUEADO') {
      estado.horario = null;
      atualizarResumo();
      escolherData(estado.data);
    }
  } finally {
    btn.disabled = false;
    btn.replaceChildren(...rotulo);
    atualizarResumo();
  }
}

function mostrarSucesso({ agendamento }) {
  $('fluxo').classList.add('oculto');
  $('sucesso').classList.remove('oculto');

  $('sucessoDetalhe').textContent =
    `${estado.servico.nome} · ${dataLonga(estado.data)} às ${estado.horario}`;

  if (agendamento?.id) $('btnFicha').href = `/ficha?id=${encodeURIComponent(agendamento.id)}`;

  // Com o horário marcado, o rodapé já pode mostrar o endereço exato
  montarRodape(estado.cfg);

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ════════════════════════════════════════════════════════════
// EVENTOS
// ════════════════════════════════════════════════════════════

document.addEventListener('click', (e) => {
  const servico = e.target.closest('[data-servico]');
  if (servico) return escolherServico(servico.dataset.servico);

  const dia = e.target.closest('[data-dia]:not([disabled])');
  if (dia) return escolherData(dia.dataset.dia);

  const hora = e.target.closest('[data-hora]:not([disabled])');
  if (hora) return escolherHorario(hora.dataset.hora);

  // Linha do resumo: volta para a etapa correspondente
  const voltar = e.target.closest('[data-voltar]:not([disabled])');
  if (voltar) {
    $(voltar.dataset.voltar)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
});

$('mesAnterior').addEventListener('click', () => mudarMes(-1));
$('mesSeguinte').addEventListener('click', () => mudarMes(1));
$('btnConfirmar').addEventListener('click', confirmar);
$('btnSair').addEventListener('click', sair);

// ════════════════════════════════════════════════════════════
// INÍCIO
// ════════════════════════════════════════════════════════════

(async function iniciar() {
  estado.eu = await exigirLogin();
  if (!estado.eu) return;                 // exigirLogin já redirecionou

  if (estado.eu.papel === 'profissional') { location.href = '/gerenciador'; return; }

  try {
    estado.cfg = await config();
  } catch {
    toast('Não foi possível carregar os serviços. Recarregue a página.', 'erro');
    return;
  }

  // Quem já está no limite não entra no fluxo. O servidor recusaria de
  // qualquer forma (LIMITE_ATINGIDO), mas só na confirmação — depois de
  // escolher serviço, dia e hora.
  try {
    const { futuros } = await api('/agendamentos/meus');
    if (futuros.length >= (estado.cfg.maxAtivos ?? 1)) {
      const a = futuros[0];
      pintarBilhete(a);
      $('fluxo').classList.add('oculto');
      $('jaTemHorario').classList.remove('oculto');
      return;
    }
  } catch {
    // Falha aqui não deve impedir de agendar: o servidor tem a palavra
    // final de qualquer jeito.
  }

  const primeiro = estado.eu.nome?.trim().split(/\s+/)[0];
  $('saudacao').textContent = primeiro
    ? `Oi, ${primeiro}! Escolha o serviço para começar.`
    : 'Escolha o serviço para começar.';

  $('mesAnterior').disabled = true;
  montarRodape(estado.cfg);
  pintarServicos();
  atualizarResumo();
})();
