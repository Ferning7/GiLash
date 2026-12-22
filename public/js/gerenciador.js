// ── Gerenciador da Giovanna Lash ──
//
// Cinco destinos, na barra de baixo: Agenda (dia, semana, mês),
// Clientes, Mensagens, Resumo e Ajustes — onde moram as reservas
// fixas dos mensalistas e as regras de funcionamento.

import { exigirLogin, sair, config } from './auth.js';
import { api, toast, confirmar, hojeISO, somarDias, dataCurta, dataLonga,
         diaDaSemana, hhmm, mascararTelefone, DIAS_LONGOS,
         html, pintar } from './ui.js';

const $  = (id) => document.getElementById(id);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const estado = {
  eu: null,
  cfg: null,
  aba: 'agenda',
  vista: 'dia',          // dia | semana | mes, dentro de Agenda
  dia: hojeISO(),
  semana: null,
  mes: null,             // { ano, mes } do calendário
  dadosDia: null,
  servicos: [],
  editandoAg: null,
  mesResumo: null,       // { ano, mes } da aba Resumo
  enviados: new Set(),   // itens de fila já tocados nesta sessão
  verAtendidos: false,   // grupo "Atendidos" da agenda do dia, aberto ou fechado
};

// ════════════════════════════════════════════════════════════
// NAVEGAÇÃO
// ════════════════════════════════════════════════════════════
//
// Dois níveis, de propósito:
//
//   destino  — Agenda, Clientes, Mensagens, Resumo, Ajustes.
//              Cinco, todos visíveis o tempo todo.
//   vista    — Dia, Semana, Mês. Só existe dentro de Agenda,
//              porque é o mesmo assunto de perto ou de longe.
//
// Antes eram sete abas no mesmo nível, numa tira que rolava para
// fora da tela do celular.

const CARREGADORES = {
  agenda:   () => abrirVista(estado.vista),
  clientes: carregarClientes,
  whatsapp: carregarFilas,
  resumo:   carregarResumo,
  ajustes:  carregarAjustes,
};

const VISTAS = {
  dia:    carregarDia,
  semana: carregarSemana,
  mes:    carregarMes,
};

function abrirAba(nome) {
  estado.aba = nome;
  $$('.nav-item').forEach(b => {
    const ativa = b.dataset.aba === nome;
    b.classList.toggle('ativa', ativa);
    b.setAttribute('aria-selected', String(ativa));
  });
  $$('[data-painel]').forEach(p => p.classList.toggle('oculto', p.dataset.painel !== nome));
  CARREGADORES[nome]?.();
}

function abrirVista(nome) {
  estado.vista = nome;
  $$('.segmento').forEach(b => b.classList.toggle('ativo', b.dataset.vista === nome));
  $$('[data-painel="agenda"] > [data-vista]')
    .forEach(p => p.classList.toggle('oculto', p.dataset.vista !== nome));
  VISTAS[nome]?.();
}

/** Abre um dia específico, venha o clique da semana ou do mês. */
function irParaDia(data) {
  estado.dia = data;

  // A vista muda ANTES de abrirAba: ela recarrega estado.vista, e vindo
  // do mês isso pediria o mês de novo só para trocar para o dia logo
  // depois — duas viagens ao servidor onde uma basta.
  estado.vista = 'dia';
  abrirAba('agenda');
}

// ════════════════════════════════════════════════════════════
// HOJE
// ════════════════════════════════════════════════════════════

async function carregarDia() {
  $('dataPicker').value = estado.dia;
  $('tituloAgendaDia').textContent = dataLonga(estado.dia);
  pintar($('agendaDia'), html`<div class="carregando">Carregando</div>`);

  try {
    estado.dadosDia = await api(`/gerenciador/dia?data=${estado.dia}`);
    pintarResumoDia();
    pintarLinhaTempo();
  } catch (err) {
    pintar($('agendaDia'), html`<div class="vazio">${err.message}</div>`);
  }
}

function pintarResumoDia() {
  const { aberto, slots, agendamentos, bloqueios, excecao } = estado.dadosDia;
  const livres = slots.filter(s => s.livre).length;

  const pilulas = [];

  if (!aberto) {
    pilulas.push(html`<span class="pilula fechado">Fechado${
      excecao?.motivo && html` · ${excecao.motivo}`}</span>`);
  } else {
    const abre  = slots[0]?.hora;
    const fecha = slots.at(-1)?.hora;
    pilulas.push(html`<span class="pilula">Das <strong>${abre}</strong> às <strong>${fecha}</strong></span>`);
    pilulas.push(html`<span class="pilula"><strong>${agendamentos.length}</strong> agendado(s)</span>`);
    pilulas.push(html`<span class="pilula"><strong>${livres}</strong> livre(s)</span>`);
    if (excecao && !excecao.fechado) {
      pilulas.push(html`<span class="pilula alterado">Horário alterado</span>`);
    }
  }
  if (bloqueios.length) {
    pilulas.push(html`<span class="pilula"><strong>${bloqueios.length}</strong> reserva(s) fixa(s)</span>`);
  }

  // `${pilulas}` e não `pilulas.join('')`: join devolveria string comum,
  // que o template de fora escaparia — o escape duplo. Array de html``
  // é tratado nativamente.
  pintar($('resumoDia'), html`${pilulas}`);
}

function pintarLinhaTempo() {
  const { aberto, slots, agendamentos, bloqueios } = estado.dadosDia;
  const wrap = $('agendaDia');

  if (!aberto && !agendamentos.length) {
    pintar(wrap, html`<div class="vazio"><span>🚪</span>Dia fechado. Ninguém consegue agendar.</div>`);
    return;
  }

  // Agendamentos, reservas e vagas numa única lista cronológica.
  // Slots ocupados já vêm com livre=false, então não duplicam.
  const entradas = [
    ...agendamentos.map(a => ({ hora: hhmm(a.horario), tipo: 'agendamento', dado: a })),
    ...bloqueios.map(b   => ({ hora: b.hora_inicio,    tipo: 'reserva',     dado: b })),
    ...slots.filter(s => s.livre).map(s => ({ hora: s.hora, tipo: 'livre', dado: s })),
  ].sort((a, b) => a.hora.localeCompare(b.hora));

  if (!entradas.length) {
    pintar(wrap, html`<div class="vazio"><span>📋</span>Nada nesse dia.</div>`);
    return;
  }

  const agora = new Date();
  const ehHoje = estado.dia === hojeISO();
  const horaAgora = `${String(agora.getHours()).padStart(2, '0')}:${String(agora.getMinutes()).padStart(2, '0')}`;

  const diaPassado = estado.dia < hojeISO();

  const faixa = (e) => {
    // Um dia inteiro atrás já passou, hora por hora. Sem o primeiro
    // termo, olhar ontem mostrava tudo como se ainda estivesse por vir.
    const passada = diaPassado || (ehHoje && e.hora < horaAgora);

    if (e.tipo === 'agendamento') {
      const a = e.dado;
      const atendido = a.status === 'concluido';
      // Marcado pelo site e ainda sem a ficha e o Pix conferidos
      const semSinal = !atendido && a.sinal_confirmado === false;

      const zap = a.telefone && html`<button class="icone-btn" data-zap="${a.telefone}"
                   data-zap-nome="${a.nome}" title="WhatsApp" aria-label="WhatsApp">💬</button>`;
      const editar = html`<button class="icone-btn" data-editar="${a.id}"
                   title="Editar" aria-label="Editar">✎</button>`;

      // "Não veio" só aparece depois da hora passar: antes dela a
      // pergunta não faz sentido, e um botão a menos é um botão a
      // menos disputando o polegar num celular.
      //
      // Sem ele o contador de faltas na ficha do cliente nunca saía
      // de zero — o backend sabia registrar, a tela não tinha por
      // onde mandar. Número que existe e nunca muda mente por
      // construção, e é justamente esse histórico que dá base para
      // bloquear alguém.
      const falta = passada && html`<button class="acao-btn acao-perigo" data-falta="${a.id}">🚫 Não veio</button>`;

      const cancelar = html`<button class="icone-btn perigo" data-cancelar="${a.id}"
                   title="Cancelar horário" aria-label="Cancelar horário">✕</button>`;

      // Os botões seguem a ordem do atendimento. À esquerda, os ícones
      // (WhatsApp, editar, cancelar). À direita, um passo de cada vez:
      // primeiro o sinal (amarelo); só depois dele aparece "Atendido"
      // (verde); atendido, sobra só "Desfazer". Todo botão da direita
      // pede confirmação antes de mudar o agendamento.
      const fluxo = atendido
        ? html`<button class="acao-btn" data-reabrir="${a.id}">↺ Desfazer</button>`
        : semSinal
          ? html`<button class="acao-btn acao-sinal" data-sinal="${a.id}">$ Confirmar sinal</button>`
          : html`${falta}<button class="acao-btn acao-ok" data-concluir="${a.id}">✓ Atendido</button>`;

      const acoes = html`
        <div class="acoes-contato">${zap}${!atendido && editar}${!atendido && cancelar}</div>
        <div class="acoes-fluxo">${fluxo}</div>`;

      return html`
        <div class="faixa ${atendido ? 'atendida' : ''} ${passada && !atendido ? 'passada' : ''}">
          <div class="faixa-hora">${e.hora}</div>
          <div class="faixa-corpo">
            <div class="faixa-titulo">
              <span class="faixa-nome">${a.nome}</span>
              ${atendido && html`<span class="selo selo-concluido">Atendido</span>`}
              ${semSinal && html`<span class="selo selo-pendente">Aguardando sinal</span>`}
            </div>
            <div class="faixa-sub">
              ${a.servico} · ${a.duracao_min}min${a.telefone && html` · ${a.telefone}`}
              ${a.observacao && html`<br>${a.observacao}`}
            </div>
          </div>
          <div class="faixa-acoes">${acoes}</div>
        </div>`;
    }

    if (e.tipo === 'reserva') {
      const b = e.dado;
      return html`
        <div class="faixa reservada ${passada ? 'passada' : ''}">
          <div class="faixa-hora">${e.hora}</div>
          <div class="faixa-corpo">
            <div class="faixa-titulo">${b.titulo}</div>
            <div class="faixa-sub">
              até ${b.hora_fim} · ${b.recorrente ? 'toda semana' : 'só hoje'}
            </div>
          </div>
          <div class="faixa-acoes">
            ${b.telefone && html`<button class="icone-btn" data-zap="${b.telefone}"
                  data-zap-nome="${b.titulo}" title="WhatsApp">💬</button>`}
            ${b.recorrente
              ? html`<button class="icone-btn perigo" data-pular="${b.id}"
                     title="Liberar só nesta data">↷</button>`
              : html`<button class="icone-btn perigo" data-apagar-bloqueio="${b.id}"
                     title="Remover">✕</button>`}
          </div>
        </div>`;
    }

    return html`
      <div class="faixa livre ${passada ? 'passada' : ''}" data-encaixar="${e.hora}">
        <div class="faixa-hora">${e.hora}</div>
        <div class="faixa-corpo"><div class="faixa-titulo">livre · toque para encaixar</div></div>
      </div>`;
  };

  // Quem já foi atendido sai da lista e vai para um grupo embaixo, que
  // abre com um toque: em cima fica só o que ainda pede atenção.
  const jaAtendido = (e) => e.tipo === 'agendamento' && e.dado.status === 'concluido';
  const atendidos  = entradas.filter(jaAtendido);
  const pendentes  = entradas.filter(e => !jaAtendido(e));

  pintar(wrap, html`
    ${pendentes.length > 0
      ? html`<div class="linha-tempo">${pendentes.map(faixa)}</div>`
      : html`<div class="vazio">Todos os atendimentos deste dia foram concluídos.</div>`}
    ${atendidos.length > 0 && html`
      <details class="atendidos" ${estado.verAtendidos ? 'open' : ''}>
        <summary>Atendidos <span class="atendidos-qtd">${atendidos.length}</span></summary>
        <div class="linha-tempo">${atendidos.map(faixa)}</div>
      </details>`}`);

  // A lista é refeita a cada ação; sem guardar, o grupo fecharia sozinho
  const grupo = wrap.querySelector('.atendidos');
  grupo?.addEventListener('toggle', () => { estado.verAtendidos = grupo.open; });
}

function mudarDia(delta) {
  estado.dia = somarDias(estado.dia, delta);
  carregarDia();
}

// ════════════════════════════════════════════════════════════
// SEMANA
// ════════════════════════════════════════════════════════════

async function carregarSemana() {
  if (!estado.semana) estado.semana = inicioDaSemana(hojeISO());

  const fim = somarDias(estado.semana, 6);
  $('rotuloSemana').textContent = `${dataCurta(estado.semana)} — ${dataCurta(fim)}`;
  pintar($('gradeSemana'), html`<div class="carregando">Carregando</div>`);

  try {
    const { dias } = await api(`/gerenciador/semana?inicio=${estado.semana}`);
    pintarSemana(dias);
  } catch (err) {
    pintar($('gradeSemana'), html`<div class="vazio">${err.message}</div>`);
  }
}

/** Segunda-feira da semana da data informada. */
function inicioDaSemana(iso) {
  const dow = diaDaSemana(iso);
  return somarDias(iso, dow === 0 ? -6 : 1 - dow);
}

function pintarSemana(dias) {
  pintar($('gradeSemana'), html`<div class="semana">${dias.map(d => {
    const livres = d.slots.filter(s => s.livre).length;

    const itens = [
      ...d.agendamentos.map(a => html`<span class="mini">${hhmm(a.horario)} ${a.nome.split(/\s+/)[0]}</span>`),
      ...d.bloqueios.map(b => html`<span class="mini reservada">${b.hora_inicio} ${b.titulo.split(/\s|—/)[0]}</span>`),
    ];

    return html`
      <div class="dia-card ${d.aberto ? '' : 'fechado'}">
        <div class="dia-card-topo" data-ir-dia="${d.data}">
          <span class="dia-card-nome">${DIAS_LONGOS[diaDaSemana(d.data)]}</span>
          <span style="color:var(--texto-apagado);font-size:.78rem;">${d.data.slice(8)}/${d.data.slice(5, 7)}</span>
          <span class="dia-card-info">
            ${d.aberto ? `${d.agendamentos.length} agendado(s) · ${livres} livre(s)` : 'Fechado'}
          </span>
        </div>
        ${itens.length > 0 && html`<div class="dia-card-corpo"><div class="mini-lista">${itens}</div></div>`}
      </div>`;
  })}</div>`);
}

// ════════════════════════════════════════════════════════════
// MÊS
// ════════════════════════════════════════════════════════════
//
// A pergunta que nem o dia nem a semana respondem: "como está meu
// mês?". Onde o movimento se junta, onde tem buraco, o que eu já
// fechei. Cada quadrado leva ao dia.

const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
               'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

const CAB_SEMANA = ['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'];

async function carregarMes() {
  if (!estado.mes) {
    const h = hojeISO();
    estado.mes = { ano: +h.slice(0, 4), mes: +h.slice(5, 7) };
  }
  const { ano, mes } = estado.mes;
  $('rotuloMes').textContent = `${MESES[mes - 1]} ${ano}`;
  $('mesTotal').textContent = '';
  pintar($('gradeMes'), html`<div class="carregando">Carregando</div>`);

  try {
    const { dias } = await api(`/gerenciador/mes?ano=${ano}&mes=${mes}`);
    pintarMes(dias);
  } catch (err) {
    pintar($('gradeMes'), html`<div class="vazio">${err.message}</div>`);
  }
}

function pintarMes(dias) {
  const hoje = hojeISO();

  const marcados  = dias.reduce((s, d) => s + d.agendados, 0);
  const atendidos = dias.reduce((s, d) => s + d.atendidos, 0);
  const fechados  = dias.filter(d => !d.aberto).length;

  pintar($('mesTotal'), html`
    <strong>${atendidos}</strong> atendido(s) ·
    <strong>${marcados}</strong> por vir ·
    ${fechados} dia(s) sem abrir`);

  // Casas vazias até o primeiro dia cair no lugar certo da semana.
  // A grade começa na segunda, como a vida do studio.
  const dowPrimeiro = diaDaSemana(dias[0].data);
  const vazias = (dowPrimeiro === 0 ? 6 : dowPrimeiro - 1);

  pintar($('gradeMes'), html`
    <div class="mes-grade">
      ${CAB_SEMANA.map(d => html`<div class="mes-cab">${d}</div>`)}
      ${Array.from({ length: vazias }, () => html`<div class="mes-dia vazio"></div>`)}
      ${dias.map(d => {
        const total   = d.agendados + d.atendidos;
        const classes = [
          'mes-dia',
          !d.aberto           ? 'fechado'  : '',
          total > 0           ? 'tem'      : '',
          d.alterado          ? 'alterado' : '',
          d.data === hoje     ? 'hoje'     : '',
          d.data < hoje       ? 'passado'  : '',
        ].filter(Boolean).join(' ');

        // Uma marca só por quadrado: com 31 deles, duas informações
        // viram ruído e nenhuma se lê de relance.
        const marca = total > 0 ? `${total}`
                    : !d.aberto ? '—'
                    : d.reservas > 0 ? '·'
                    : '';

        const titulo = !d.aberto
          ? `Fechado${d.motivo ? ` — ${d.motivo}` : ''}`
          : `${total} agendamento(s) · ${d.livres} livre(s)`;

        return html`
          <button type="button" class="${classes}" data-ir-dia="${d.data}" title="${titulo}">
            <span class="mes-num">${+d.data.slice(8)}</span>
            ${marca && html`<span class="mes-marca">${marca}</span>`}
          </button>`;
      })}
    </div>`);
}

function mudarMes(delta) {
  const d = new Date(estado.mes.ano, estado.mes.mes - 1 + delta, 1);
  estado.mes = { ano: d.getFullYear(), mes: d.getMonth() + 1 };
  carregarMes();
}

// ════════════════════════════════════════════════════════════
// MODAL: AGENDAMENTO
// ════════════════════════════════════════════════════════════

function abrirModalAg({ id = null, hora = null } = {}) {
  estado.editandoAg = id;

  const ag = id ? estado.dadosDia?.agendamentos.find(a => a.id === id) : null;

  // Horário com mais de um serviço ("A + B", migration 017) não está na
  // lista: entra como opção própria, senão o select cairia no primeiro
  // serviço e salvar trocaria o atendimento sem ninguém perceber.
  const combo = ag && !estado.servicos.some(s => s.nome === ag.servico);
  pintar($('agServico'), html`
    ${combo && html`<option value="${ag.servico}">${ag.servico} · ${ag.duracao_min}min</option>`}
    ${estado.servicos.map(s =>
      html`<option value="${s.nome}">${s.nome} · ${s.duracao_min}min</option>`)}`);

  $('modalAgTitulo').textContent = ag ? 'Editar agendamento' : 'Encaixar cliente';
  $('agNome').value     = ag?.nome ?? '';
  $('agTelefone').value = ag?.telefone ?? '';
  $('agData').value     = ag?.data ?? estado.dia;
  $('agHorario').value  = ag ? hhmm(ag.horario) : (hora ?? '');
  $('agObs').value      = ag?.observacao ?? '';
  if (ag) $('agServico').value = ag.servico;

  $('avisoAg').classList.add('oculto');
  abrir('modalAg');
}

async function salvarAg(e) {
  e.preventDefault();
  const aviso = $('avisoAg');
  aviso.classList.add('oculto');

  const corpo = {
    nome:       $('agNome').value.trim(),
    telefone:   $('agTelefone').value.trim(),
    servico:    $('agServico').value,
    data:       $('agData').value,
    horario:    $('agHorario').value,
    observacao: $('agObs').value.trim(),
  };

  if (!corpo.nome) { aviso.textContent = 'Informe o nome.'; aviso.className = 'aviso'; return; }

  const btn = $('btnSalvarAg');
  btn.disabled = true;

  try {
    if (estado.editandoAg) {
      await api(`/gerenciador/agendamentos/${estado.editandoAg}`, { metodo: 'PUT', corpo });
    } else {
      await api('/gerenciador/agendamentos', { corpo });
    }
    fechar('modalAg');
    toast('Agendamento salvo.', 'sucesso');
    estado.dia = corpo.data;
    carregarDia();
  } catch (err) {
    aviso.textContent = err.message;
    aviso.className = 'aviso';
  } finally {
    btn.disabled = false;
  }
}

// ════════════════════════════════════════════════════════════
// MODAL: EDITAR O DIA
// ════════════════════════════════════════════════════════════

function abrirModalDia() {
  const exc = estado.dadosDia?.excecao;

  $('modalDiaSub').textContent = dataLonga(estado.dia);
  $('diaMotivo').value = exc?.motivo ?? '';
  $('diaAte').value = '';
  $('diaAte').min = estado.dia;

  const modo = exc && !exc.fechado ? 'horario' : 'fechar';
  $$('input[name="modoDia"]').forEach(r => { r.checked = r.value === modo; });
  $('camposHorarioDia').classList.toggle('oculto', modo !== 'horario');

  const slots = estado.dadosDia?.slots ?? [];
  $('diaAbre').value  = exc?.abre?.slice(0, 5)  ?? slots[0]?.hora   ?? '09:00';
  $('diaFecha').value = exc?.fecha?.slice(0, 5) ?? '20:00';

  $('btnRestaurarDia').classList.toggle('oculto', !exc);
  $('avisoDia').classList.add('oculto');
  abrir('modalDia');
}

async function salvarDia(e) {
  e.preventDefault();
  const aviso = $('avisoDia');
  aviso.classList.add('oculto');

  const modo   = $$('input[name="modoDia"]').find(r => r.checked)?.value;
  const ate    = $('diaAte').value;
  const motivo = $('diaMotivo').value.trim() || null;

  // "Repetir até" vira a lista de datas do período
  const datas = [];
  let cursor = estado.dia;
  const limite = ate && ate > estado.dia ? ate : estado.dia;
  while (cursor <= limite && datas.length < 366) {
    datas.push(cursor);
    cursor = somarDias(cursor, 1);
  }

  const corpo = modo === 'fechar'
    ? { datas, fechado: true, motivo }
    : { datas, fechado: false, abre: $('diaAbre').value, fecha: $('diaFecha').value, motivo };

  if (modo === 'horario' && corpo.abre >= corpo.fecha) {
    aviso.textContent = 'O fechamento precisa ser depois da abertura.';
    aviso.className = 'aviso';
    return;
  }

  const btn = $('btnSalvarDia');
  btn.disabled = true;

  try {
    // Fechar o dia não desmarca ninguém sozinho. Sem esta pergunta, o
    // dia sumia do calendário do cliente e os agendamentos daquele dia
    // continuavam "agendado": a pessoa via confirmado na conta dela e
    // batia numa porta fechada, sem quem atende sequer saber que ela viria.
    const { conflitos } = await api('/gerenciador/excecoes/conflitos', { corpo });

    if (conflitos.length) {
      const lista = conflitos.slice(0, 6)
        .map(c => `${dataCurta(c.data)} ${hhmm(c.horario)} — ${c.nome}`).join('\n');
      const resto = conflitos.length > 6 ? `\n…e mais ${conflitos.length - 6}.` : '';
      const um = conflitos.length === 1;

      // O botão NÃO pode conter "cancelar": ao lado dele existe um
      // "Cancelar" que significa desistir. Duas palavras iguais com
      // sentidos opostos, num diálogo que desmarca gente de verdade.
      const oQue = datas.length > 1 ? 'os dias' : 'o dia';
      const rotulo = modo === 'fechar'
        ? `Fechar ${oQue} e avisar`
        : `Mudar ${oQue} e avisar`;

      const ok = await confirmar({
        titulo: um ? '1 pessoa perde o horário'
                   : `${conflitos.length} pessoas perdem o horário`,
        texto:  `${lista}${resto}\n\n`
              + `${um ? 'Esse horário será cancelado e eu monto a mensagem de aviso'
                      : 'Esses horários serão cancelados e eu monto as mensagens de aviso'} `
              + `para você mandar em seguida.`,
        confirmar: rotulo,
        perigo: true,
      });
      if (!ok) { btn.disabled = false; return; }

      corpo.cancelar = true;
    }

    const r = await api('/gerenciador/excecoes', { metodo: 'PUT', corpo });
    fechar('modalDia');
    toast(datas.length > 1 ? `${datas.length} dias atualizados.` : 'Dia atualizado.', 'sucesso');

    if (r.avisos?.length) abrirModalAvisos(r.avisos);
    carregarDia();
  } catch (err) {
    aviso.textContent = err.message;
    aviso.className = 'aviso';
  } finally {
    btn.disabled = false;
  }
}

// ── Fila de avisos ──
// Cancelar sem avisar é o mesmo problema com outra roupa. As mensagens
// já vêm escritas; quem atende só toca em enviar, uma por uma.

function abrirModalAvisos(avisos) {
  const semZap = avisos.filter(a => !a.whatsapp).length;

  pintar($('listaAvisos'), html`
    <div class="avisos">
      ${avisos.map(a => html`
        <div class="aviso-linha">
          <div class="corpo">
            <div>${a.nome}</div>
            <div class="quando">${dataCurta(a.data)} às ${hhmm(a.horario)} · ${a.servico}</div>
          </div>
          ${a.whatsapp
            ? html`<a class="btn btn-zap btn-p" href="${a.whatsapp}" target="_blank"
                      rel="noopener" data-avisado>Avisar</a>`
            : html`<span class="quando">sem telefone</span>`}
        </div>`)}
    </div>
    ${semZap > 0 && html`<p class="dica">
      ${semZap === 1 ? '1 pessoa não tem' : `${semZap} pessoas não têm`} telefone cadastrado.
      ${semZap === 1 ? 'Essa você' : 'Essas você'} precisa avisar por fora.
    </p>`}`);

  abrir('modalAvisos');
}

// ════════════════════════════════════════════════════════════
// RESERVAS FIXAS
// ════════════════════════════════════════════════════════════

async function carregarReservas() {
  $('blqDe').min = hojeISO();
  if (!$('blqDe').value) $('blqDe').value = hojeISO();
  if (!$('blqData').value) $('blqData').value = estado.dia;

  try {
    const [{ bloqueios, pulos }, { excecoes }] = await Promise.all([
      api('/gerenciador/bloqueios'),
      api('/gerenciador/excecoes'),
    ]);
    pintarBloqueios(bloqueios, pulos);
    pintarExcecoes(excecoes);
  } catch (err) {
    toast(err.message, 'erro');
  }
}

function pintarBloqueios(bloqueios, pulos) {
  const wrap = $('listaBloqueios');

  if (!bloqueios.length) {
    pintar(wrap, html`<div class="vazio"><span>🔒</span>Nenhuma reserva fixa ainda.</div>`);
    return;
  }

  const porBloqueio = new Map();
  for (const p of pulos) {
    porBloqueio.set(p.bloqueio_id, [...(porBloqueio.get(p.bloqueio_id) ?? []), p.data]);
  }

  pintar(wrap, html`${bloqueios.map(b => {
    const quando = b.dow !== null
      ? `Toda ${DIAS_LONGOS[b.dow].toLowerCase()}`
      : dataCurta(b.data);

    const vigencia = b.dow !== null
      ? `${b.vigencia_inicio ? `desde ${dataCurta(b.vigencia_inicio)}` : ''}`
        + `${b.vigencia_fim ? ` até ${dataCurta(b.vigencia_fim)}` : ''}`
      : '';

    const saltos = porBloqueio.get(b.id) ?? [];

    return html`
      <div class="item bloqueio">
        <div class="item-hora" style="width:88px;font-size:.8rem;">
          ${hhmm(b.hora_inicio)}<br><span style="color:var(--texto-apagado)">${hhmm(b.hora_fim)}</span>
        </div>
        <div class="item-corpo">
          <div class="item-titulo">${b.titulo}</div>
          <div class="item-sub">${quando}${vigencia ? ` · ${vigencia}` : ''}</div>
          ${saltos.length > 0 && html`<div class="item-sub" style="color:var(--destaque)">
            liberado em ${saltos.map(dataCurta).join(', ')}</div>`}
        </div>
        <div class="item-acoes">
          ${b.telefone && html`<button class="icone-btn" data-zap="${b.telefone}"
                data-zap-nome="${b.titulo}" title="WhatsApp">💬</button>`}
          <button class="icone-btn perigo" data-apagar-bloqueio="${b.id}" title="Remover">✕</button>
        </div>
      </div>`;
  })}`);
}

function pintarExcecoes(excecoes) {
  const wrap = $('listaExcecoes');
  $('btnLimparExcecoes').classList.toggle('oculto', !excecoes.length);

  if (!excecoes.length) {
    pintar(wrap, html`<div class="vazio"><span>🗓</span>Nenhum dia fora do padrão.</div>`);
    return;
  }

  pintar(wrap, html`${excecoes.map(e => html`
    <div class="item">
      <div class="item-corpo">
        <div class="item-titulo">${dataCurta(e.data)}</div>
        <div class="item-sub">
          ${e.fechado ? 'Fechado' : `Aberto ${hhmm(e.abre)} — ${hhmm(e.fecha)}`}
          ${e.motivo && html` · ${e.motivo}`}
        </div>
      </div>
      <div class="item-acoes">
        <button class="icone-btn perigo" data-apagar-excecao="${e.data}"
                title="Voltar ao padrão">✕</button>
      </div>
    </div>`)}`);
}

async function salvarBloqueio(e) {
  e.preventDefault();

  const recorrente = $$('input[name="tipoBlq"]').find(r => r.checked)?.value === 'recorrente';

  const corpo = {
    titulo:      $('blqTitulo').value.trim(),
    hora_inicio: $('blqInicio').value,
    hora_fim:    $('blqFim').value,
    telefone:    $('blqTelefone').value.trim() || null,
    ...(recorrente
      ? { dow: Number($('blqDow').value),
          vigencia_inicio: $('blqDe').value || hojeISO(),
          vigencia_fim:    $('blqAte').value || null }
      : { data: $('blqData').value }),
  };

  if (!corpo.titulo)                        return toast('Dê um nome à reserva.', 'erro');
  if (corpo.hora_fim <= corpo.hora_inicio)  return toast('O fim precisa ser depois do início.', 'erro');

  const btn = $('btnSalvarBloqueio');
  btn.disabled = true;

  try {
    // Avisa antes de passar por cima de quem já está marcado
    const { conflitos } = await api('/gerenciador/bloqueios/conflitos', { corpo });

    if (conflitos.length) {
      const lista = conflitos.slice(0, 6)
        .map(c => `${dataCurta(c.data)} ${hhmm(c.horario)} — ${c.nome}`).join('\n');
      const resto = conflitos.length > 6 ? `\n…e mais ${conflitos.length - 6}.` : '';

      const ok = await confirmar({
        titulo: `${conflitos.length} agendamento(s) nesse horário`,
        texto:  `A reserva não cancela ninguém. Esses horários seguem marcados e você `
              + `precisa resolver com cada um:\n\n${lista}${resto}`,
        confirmar: 'Criar mesmo assim',
      });
      if (!ok) { btn.disabled = false; return; }
    }

    await api('/gerenciador/bloqueios', { corpo });
    $('formBloqueio').reset();
    $('blqDe').value = hojeISO();
    toast('Reserva criada.', 'sucesso');
    carregarReservas();
  } catch (err) {
    toast(err.message, 'erro');
  } finally {
    btn.disabled = false;
  }
}

// ════════════════════════════════════════════════════════════
// CLIENTES
// ════════════════════════════════════════════════════════════

let buscaTimer = null;

async function carregarClientes() {
  const busca = $('buscaCliente').value.trim();
  try {
    const { clientes } = await api(`/gerenciador/clientes?busca=${encodeURIComponent(busca)}`);
    pintar($('listaClientes'), clientes.length
      ? html`${clientes.map(c => html`
          <div class="item" data-cliente="${c.id}" style="cursor:pointer">
            <div class="item-corpo">
              <div class="item-titulo">
                ${c.nome}
                ${c.bloqueado && html`<span class="selo selo-cancelado">Bloqueado</span>`}
              </div>
              <div class="item-sub">
                ${c.telefone || 'sem telefone'}
                ${c.faltas > 0 && html` · ${c.faltas} falta(s)`}
              </div>
            </div>
            ${c.telefone && html`<div class="item-acoes">
              <button class="icone-btn" data-zap="${c.telefone}"
                      data-zap-nome="${c.nome}" title="WhatsApp">💬</button>
            </div>`}
          </div>`)}`
      : html`<div class="vazio"><span>👥</span>Nenhum cliente encontrado.</div>`);
  } catch (err) {
    toast(err.message, 'erro');
  }
}

async function abrirCliente(id) {
  try {
    const { cliente, historico } = await api(`/gerenciador/clientes/${id}`);

    $('clienteNome').textContent = cliente.nome;
    $('clienteSub').textContent =
      `${cliente.telefone || 'sem telefone'} · ${cliente.faltas} falta(s) · cliente desde ${dataCurta(cliente.created_at?.slice(0, 10))}`;

    pintar($('clienteHistorico'), historico.length
      ? html`<div class="hist">${historico.map(h => html`
          <div class="hist-linha">
            <span>${h.servico}</span>
            <span class="hist-data">${dataCurta(h.data)} ${hhmm(h.horario)}</span>
          </div>`)}</div>`
      : html`<div class="vazio" style="padding:1.2rem"><span>✨</span>Sem histórico.</div>`);

    const btn = $('btnBloquearCliente');
    btn.textContent = cliente.bloqueado ? 'Desbloquear' : 'Bloquear';
    btn.classList.toggle('perigo', !cliente.bloqueado);
    btn.dataset.id = cliente.id;
    btn.dataset.bloqueado = String(cliente.bloqueado);

    abrir('modalCliente');
  } catch (err) {
    toast(err.message, 'erro');
  }
}

// ════════════════════════════════════════════════════════════
// FILAS DE WHATSAPP
// ════════════════════════════════════════════════════════════

async function carregarFilas() {
  try {
    const { lembretes, sumidos } = await api('/gerenciador/filas');
    atualizarBadge(lembretes, sumidos);

    pintar($('filaLembretes'), lembretes.length
      ? html`${lembretes.map(l => cartaoFila({
          chave: `lembrete:${l.id}`,
          titulo: l.nome,
          sub: `${l.horario} · ${l.servico}`,
          link: l.whatsapp,
        }))}`
      : html`<div class="vazio"><span>📭</span>Nenhum agendamento amanhã.</div>`);

    pintar($('filaSumidos'), sumidos.length
      ? html`${sumidos.map(s => cartaoFila({
          chave: `sumido:${s.user_id}`,
          titulo: s.nome,
          sub: `última vez em ${dataCurta(s.ultima_data)} · ${s.dias_sem_vir} dias`,
          link: s.whatsapp,
        }))}`
      : html`<div class="vazio"><span>🎉</span>Ninguém sumido. Sua base está em dia.</div>`);
  } catch (err) {
    toast(err.message, 'erro');
  }
}

/** Quantas mensagens estão esperando, descontando as já tocadas hoje. */
function atualizarBadge(lembretes, sumidos) {
  const pendentes = [
    ...lembretes.map(l => `lembrete:${l.id}`),
    ...sumidos.map(s => `sumido:${s.user_id}`),
  ].filter(chave => !estado.enviados.has(chave)).length;

  const badge = $('badgeZap');
  badge.textContent = pendentes > 9 ? '9+' : String(pendentes);
  badge.classList.toggle('oculto', pendentes === 0);
}

function cartaoFila({ chave, titulo, sub, link }) {
  const enviado = estado.enviados.has(chave);
  return html`
    <div class="item ${enviado ? 'enviado' : ''}">
      <div class="item-corpo">
        <div class="item-titulo">${titulo}</div>
        <div class="item-sub">${sub}</div>
      </div>
      <div class="item-acoes">
        ${link
          ? html`<a class="btn btn-zap btn-p" href="${link}" target="_blank" rel="noopener"
                data-enviado="${chave}">${enviado ? 'Enviado ✓' : 'Enviar'}</a>`
          : html`<span class="item-sub">sem telefone</span>`}
      </div>
    </div>`;
}

// ════════════════════════════════════════════════════════════
// RESUMO DO MÊS
// ════════════════════════════════════════════════════════════


const dinheiro = (n) =>
  Number(n ?? 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL',
                                           minimumFractionDigits: 0, maximumFractionDigits: 0 });

/** Variação contra o mês anterior. Sem base de comparação, não inventa. */
function variacao(atual, anterior) {
  if (anterior === null || anterior === undefined) return null;
  const a = Number(atual), b = Number(anterior);
  if (b === 0) return a === 0 ? null : { classe: 'sobe', texto: 'primeiro mês com movimento' };
  const pct = Math.round(((a - b) / b) * 100);
  if (pct === 0) return { classe: 'igual', texto: 'igual ao mês passado' };
  return {
    classe: pct > 0 ? 'sobe' : 'desce',
    texto: `${pct > 0 ? '▲' : '▼'} ${Math.abs(pct)}% vs. mês passado`,
  };
}

function cartao({ rot, num, cor = '', pe = null, varia = null }) {
  return html`
    <div class="cartao">
      <div class="cartao-rot">${rot}</div>
      <div class="cartao-num ${cor}">${num}</div>
      ${pe && html`<div class="cartao-pe">${pe}</div>`}
      ${varia && html`<div class="variacao ${varia.classe}">${varia.texto}</div>`}
    </div>`;
}

async function carregarResumo() {
  if (!estado.mesResumo) {
    const h = hojeISO();
    estado.mesResumo = { ano: +h.slice(0, 4), mes: +h.slice(5, 7) };
  }
  const { ano, mes } = estado.mesResumo;
  $('rotuloMesResumo').textContent = `${MESES[mes - 1]} ${ano}`;
  pintar($('painelResumo'), html`<div class="carregando">Carregando</div>`);

  try {
    const { resumo: r, anterior } = await api(`/gerenciador/resumo?ano=${ano}&mes=${mes}`);

    if (!r || (r.atendidos + r.agendados + r.cancelados) === 0) {
      pintar($('painelResumo'),
        html`<div class="vazio"><span>📊</span>Nenhum movimento em ${MESES[mes - 1]}.</div>`);
      return;
    }

    const totalReal = r.atendidos + r.cancelados;
    const taxaCancel = totalReal ? Math.round((r.cancelados / totalReal) * 100) : 0;

    pintar($('painelResumo'), html`
      <div class="cartoes">
        ${cartao({ rot: 'Atendidos', num: r.atendidos, cor: 'verde',
                   varia: variacao(r.atendidos, anterior?.atendidos) })}
        ${cartao({ rot: 'Clientes', num: r.clientes,
                   pe: r.novos === 0 ? 'nenhum cliente novo'
                     : r.novos === 1 ? '1 veio pela primeira vez'
                     : `${r.novos} vieram pela primeira vez`,
                   varia: variacao(r.clientes, anterior?.clientes) })}
        ${cartao({ rot: 'Ainda por vir', num: r.agendados, cor: 'ouro',
                   pe: r.agendados === 0 ? 'nada marcado' : 'marcados neste mês' })}
        ${cartao({ rot: 'Cancelados', num: r.cancelados,
                   cor: taxaCancel >= 20 ? 'vermelho' : '',
                   pe: totalReal ? `${taxaCancel}% do que foi marcado` : null })}
      </div>

      <div class="destaques">
        <div class="destaque">
          <span class="destaque-rot">Faturamento estimado</span>
          <span class="destaque-val">
            ${dinheiro(r.faturamento)}
            ${r.sem_preco > 0 && html`<br><span class="cartao-pe">+${r.sem_preco} a combinar</span>`}
          </span>
        </div>

        ${r.servico_top && html`
          <div class="destaque">
            <span class="destaque-rot">Serviço mais pedido</span>
            <span class="destaque-val">${r.servico_top}<br>
              <span class="cartao-pe">${r.servico_top_n}x no mês</span></span>
          </div>`}

        ${r.hora_top && html`
          <div class="destaque">
            <span class="destaque-rot">Horário mais movimentado</span>
            <span class="destaque-val">${r.hora_top}</span>
          </div>`}
      </div>

      <p class="dica mt">
        O faturamento usa os preços de hoje, então um reajuste muda o valor de meses
        passados. Serviço "a partir de" fica fora da soma.
      </p>`);
  } catch (err) {
    pintar($('painelResumo'), html`<div class="vazio">${err.message}</div>`);
  }
}

function mudarMesResumo(delta) {
  const d = new Date(estado.mesResumo.ano, estado.mesResumo.mes - 1 + delta, 1);
  estado.mesResumo = { ano: d.getFullYear(), mes: d.getMonth() + 1 };
  carregarResumo();
}

// ════════════════════════════════════════════════════════════
// AJUSTES
// ════════════════════════════════════════════════════════════

// Reservas fixas moraram numa aba própria até virarem o primeiro bloco
// de Ajustes — carregam junto, numa ida só.
async function carregarAjustes() {
  carregarReservas();

  try {
    const { servicos, semana, config: cfg } = await api('/gerenciador/configuracoes');
    pintarSemanaConfig(semana);
    pintarServicosConfig(servicos);

    $('cfgSlot').value         = cfg?.slot_min ?? 30;
    $('cfgAntecedencia').value = cfg?.antecedencia_min ?? 60;
    $('cfgDias').value         = cfg?.dias_futuros_max ?? 60;
    $('cfgMaxAtivos').value    = cfg?.max_ativos ?? 1;
    $('cfgIntervalo').value    = cfg?.intervalo_min ?? 0;
    $('cfgWhatsapp').value     = cfg?.whatsapp_profissional ?? '';
    $('cfgRegiao').value       = cfg?.regiao ?? '';
    $('cfgPix').value          = cfg?.pix_chave ?? '';
    $('cfgSinal').value        = cfg?.sinal_valor ?? '';
    $('cfgEndereco').value     = cfg?.endereco ?? '';
    $('cfgInstagram').value    = cfg?.instagram ?? '';
    $('cfgMaps').value         = cfg?.maps_url ?? '';
  } catch (err) {
    toast(err.message, 'erro');
  }
}

function pintarSemanaConfig(semana) {
  const ordem = [1, 2, 3, 4, 5, 6, 0];   // começa na segunda
  const porDow = new Map(semana.map(d => [d.dow, d]));

  pintar($('horarioSemana'), html`<div class="grade-edit">${ordem.map(dow => {
    const d = porDow.get(dow) ?? { dow, aberto: false };
    return html`
      <div class="linha-edit linha-semana ${d.aberto ? '' : 'fechada'}" data-dow="${dow}">
        <span class="dia-nome">${DIAS_LONGOS[dow]}</span>
        <label class="interruptor">
          <input type="checkbox" data-aberto ${d.aberto ? 'checked' : ''}>
          <span>abre</span>
        </label>
        <input class="entrada" type="time" step="900" data-abre  value="${hhmm(d.abre)  || '09:00'}">
        <input class="entrada" type="time" step="900" data-fecha value="${hhmm(d.fecha) || '20:00'}">
      </div>`;
  })}</div>`);
}

function pintarServicosConfig(servicos) {
  pintar($('listaServicosCfg'),
    html`<div class="grade-edit" id="gradeServicos">${servicos.map(linhaServico)}</div>`);
}

function linhaServico(s = {}) {
  return html`
    <div class="linha-edit linha-servico" data-servico-linha
         data-s-categoria="${s.categoria ?? 'principal'}">
      <input class="entrada col-nome" type="text" data-s-nome value="${s.nome ?? ''}"
             placeholder="Nome do serviço">
      <input class="entrada" type="text" data-s-preco value="${s.preco_str ?? ''}"
             placeholder="R$ 00">
      <input class="entrada" type="number" data-s-dur value="${s.duracao_min ?? 30}"
             min="5" max="480" step="5" title="Duração em minutos">
      <input class="entrada" type="time" data-s-ate value="${s.inicio_ate ? String(s.inicio_ate).slice(0, 5) : ''}"
             step="1800" title="Começar até (vazio = qualquer horário)" aria-label="Começar até">
      <label class="interruptor" title="Ativo">
        <input type="checkbox" data-s-ativo ${s.ativo !== false ? 'checked' : ''}>
      </label>
    </div>`;
}

async function salvarSemana() {
  const semana = $$('[data-dow]').map(el => ({
    dow:    Number(el.dataset.dow),
    aberto: el.querySelector('[data-aberto]').checked,
    abre:   el.querySelector('[data-abre]').value,
    fecha:  el.querySelector('[data-fecha]').value,
  }));

  try {
    await api('/gerenciador/horario-semana', { metodo: 'PUT', corpo: { semana } });
    toast('Horário padrão salvo.', 'sucesso');
    carregarAjustes();
  } catch (err) {
    toast(err.message, 'erro');
  }
}

async function salvarServicos() {
  const servicos = $$('[data-servico-linha]').map(el => ({
    nome:        el.querySelector('[data-s-nome]').value.trim(),
    preco_str:   el.querySelector('[data-s-preco]').value.trim(),
    duracao_min: Number(el.querySelector('[data-s-dur]').value),
    ativo:       el.querySelector('[data-s-ativo]').checked,
    inicio_ate:  el.querySelector('[data-s-ate]').value || null,
    categoria:   el.dataset.sCategoria,
  })).filter(s => s.nome);

  if (!servicos.length) return toast('Deixe ao menos um serviço.', 'erro');

  try {
    await api('/gerenciador/servicos', { metodo: 'PUT', corpo: { servicos } });
    toast('Serviços salvos.', 'sucesso');
    estado.cfg = null;
    carregarAjustes();
  } catch (err) {
    toast(err.message, 'erro');
  }
}

async function salvarContato() {
  try {
    await api('/gerenciador/config', { metodo: 'PUT', corpo: {
      regiao:    $('cfgRegiao').value,
      pix_chave: $('cfgPix').value,
      sinal_valor: $('cfgSinal').value,
      endereco:  $('cfgEndereco').value,
      instagram: $('cfgInstagram').value,
      maps_url:  $('cfgMaps').value,
    }});
    toast('Contato salvo.', 'sucesso');
    estado.cfg = null;   // força recarregar no próximo /api/config
  } catch (err) {
    toast(err.message, 'erro');
  }
}

async function salvarConfig() {
  const corpo = {
    slot_min:          Number($('cfgSlot').value),
    antecedencia_min:  Number($('cfgAntecedencia').value),
    dias_futuros_max:  Number($('cfgDias').value),
    max_ativos:        Number($('cfgMaxAtivos').value),
    intervalo_min:     Number($('cfgIntervalo').value),
    whatsapp_profissional: $('cfgWhatsapp').value.trim(),
  };

  try {
    await api('/gerenciador/config', { metodo: 'PUT', corpo });
    toast('Regras salvas.', 'sucesso');

    // Some o aviso na hora, sem esperar recarregar a página
    if (corpo.whatsapp_profissional) {
      $('avisoSemZap').classList.add('oculto');
      if (estado.cfg) estado.cfg.whatsappProfissional = corpo.whatsapp_profissional;
    }
  } catch (err) {
    toast(err.message, 'erro');
  }
}

// ════════════════════════════════════════════════════════════
// MODAIS
// ════════════════════════════════════════════════════════════

const abrir  = (id) => $(id).classList.add('open');
const fechar = (id) => $(id).classList.remove('open');

// ════════════════════════════════════════════════════════════
// EVENTOS
// ════════════════════════════════════════════════════════════

document.addEventListener('click', async (e) => {
  const alvo = (attr) => e.target.closest(`[${attr}]`);

  // abas
  const aba = alvo('data-aba');
  if (aba) return abrirAba(aba.dataset.aba);

  // fechar modal
  const fecha = alvo('data-fechar');
  if (fecha) return fechar(fecha.dataset.fechar);
  if (e.target.classList.contains('modal-overlay')) return fechar(e.target.id);

  // ir para um dia (vindo da semana)
  const irDia = alvo('data-ir-dia');
  if (irDia) return irParaDia(irDia.dataset.irDia);

  // encaixar num horário livre
  const encaixar = alvo('data-encaixar');
  if (encaixar) return abrirModalAg({ hora: encaixar.dataset.encaixar });

  // agendamento: concluir / editar / cancelar
  const concluir = alvo('data-concluir');
  if (concluir) return concluirAg(concluir.dataset.concluir);

  const sinal = alvo('data-sinal');
  if (sinal) return confirmarSinal(sinal.dataset.sinal);

  const reabrir = alvo('data-reabrir');
  if (reabrir) return reabrirAg(reabrir.dataset.reabrir);

  const editar = alvo('data-editar');
  if (editar) return abrirModalAg({ id: editar.dataset.editar });

  const cancelar = alvo('data-cancelar');
  if (cancelar) return cancelarAg(cancelar.dataset.cancelar);

  const falta = alvo('data-falta');
  if (falta) return marcarFalta(falta.dataset.falta);

  // bloqueios
  const apagarBlq = alvo('data-apagar-bloqueio');
  if (apagarBlq) return apagarBloqueio(apagarBlq.dataset.apagarBloqueio);

  const pular = alvo('data-pular');
  if (pular) return pularBloqueio(pular.dataset.pular);

  const apagarExc = alvo('data-apagar-excecao');
  if (apagarExc) return apagarExcecao(apagarExc.dataset.apagarExcecao);

  // cliente
  const cliente = alvo('data-cliente');
  if (cliente && !e.target.closest('[data-zap]')) return abrirCliente(cliente.dataset.cliente);

  // whatsapp direto
  const zap = alvo('data-zap');
  if (zap) return abrirZap(zap.dataset.zap, zap.dataset.zapNome);

  // aviso de dia cancelado: risca a linha assim que ele abre o WhatsApp
  const avisado = alvo('data-avisado');
  if (avisado) { avisado.closest('.aviso-linha')?.classList.add('enviado'); return; }

  // marca item de fila como enviado
  const enviado = alvo('data-enviado');
  if (enviado) {
    estado.enviados.add(enviado.dataset.enviado);
    setTimeout(carregarFilas, 400);
  }
});

async function mudarStatus(id, status) {
  try {
    const r = await api(`/gerenciador/agendamentos/${id}/status`, { metodo: 'PUT', corpo: { status } });
    toast('Agendamento atualizado.', 'sucesso');
    if (r.whatsapp) window.open(r.whatsapp, '_blank', 'noopener');
    carregarDia();
  } catch (err) {
    toast(err.message, 'erro');
  }
}

const quemE = (ag) => ag ? `${ag.nome}, ${ag.servico} às ${String(ag.horario).slice(0, 5)}` : 'Este horário';

async function concluirAg(id) {
  const ag = estado.dadosDia?.agendamentos.find(a => a.id === id);
  const ok = await confirmar({
    titulo: 'Marcar como atendida?',
    texto:  `${quemE(ag)}. Use depois que o atendimento terminar. Se marcar por engano, dá para desfazer.`,
    confirmar: 'Sim, atendida',
  });
  if (ok) mudarStatus(id, 'concluido');
}

async function reabrirAg(id) {
  const ag = estado.dadosDia?.agendamentos.find(a => a.id === id);
  const passou = ag && ag.data < hojeISO();
  const ok = await confirmar({
    titulo: 'Desfazer atendimento?',
    texto:  `${quemE(ag)} volta a ficar como agendado. `
          + (passou
              ? 'Como esse dia já passou, para a cliente ele continua no histórico, não como horário marcado.'
              : 'Ele aparece de novo para a cliente em Minha conta.'),
    confirmar: 'Desfazer',
  });
  if (ok) mudarStatus(id, 'agendado');
}

async function confirmarSinal(id) {
  const ag = estado.dadosDia?.agendamentos.find(a => a.id === id);
  const ok = await confirmar({
    titulo: 'Confirmar horário',
    texto:  `Você recebeu no WhatsApp a ficha e o comprovante do Pix de ${ag?.nome ?? 'esta cliente'}?`,
    confirmar: 'Recebi, confirmar',
  });
  if (!ok) return;
  try {
    await api(`/gerenciador/agendamentos/${id}/sinal`, { metodo: 'PUT', corpo: { confirmado: true } });
    toast('Horário confirmado.', 'sucesso');
    carregarDia();
  } catch (err) {
    toast(err.message, 'erro');
  }
}

async function cancelarAg(id) {
  const ag = estado.dadosDia?.agendamentos.find(a => a.id === id);

  const ok = await confirmar({
    titulo: 'Cancelar agendamento',
    texto:  `${ag?.nome ?? 'Esse horário'} volta a ficar livre. Se ele já foi avisado, `
          + `você pode mandar a mensagem em seguida.`,
    confirmar: 'Cancelar',
    perigo: true,
  });
  if (!ok) return;

  mudarStatus(id, 'cancelado');
}

async function marcarFalta(id) {
  const ag = estado.dadosDia?.agendamentos.find(a => a.id === id);

  const ok = await confirmar({
    titulo: 'Marcar falta',
    texto:  `${ag?.nome ?? 'Essa pessoa'} não apareceu. O horário é liberado e a falta `
          + `fica registrada na ficha dela. Com esse histórico dá para bloquear `
          + `quem falta sempre.`,
    confirmar: 'Não veio',
    perigo: true,
  });
  if (!ok) return;

  // Não abre o WhatsApp: cobrar quem faltou é decisão dele, não do
  // sistema. mudarStatus manda o link quando existe; aqui não vale.
  try {
    await api(`/gerenciador/agendamentos/${id}/status`, { metodo: 'PUT', corpo: { status: 'falta' } });
    toast('Falta registrada.', 'sucesso');
    carregarDia();
  } catch (err) {
    toast(err.message, 'erro');
  }
}

async function apagarBloqueio(id) {
  const ok = await confirmar({
    titulo: 'Remover reserva',
    texto:  'O horário volta a aparecer para os clientes, em todas as datas.',
    confirmar: 'Remover',
    perigo: true,
  });
  if (!ok) return;

  try {
    await api(`/gerenciador/bloqueios/${id}`, { metodo: 'DELETE' });
    toast('Reserva removida.', 'sucesso');
    estado.aba === 'ajustes' ? carregarReservas() : carregarDia();
  } catch (err) {
    toast(err.message, 'erro');
  }
}

async function pularBloqueio(id) {
  const ok = await confirmar({
    titulo: 'Liberar só nesta data',
    texto:  `A reserva continua valendo nas outras semanas. Só ${dataCurta(estado.dia)} fica livre.`,
    confirmar: 'Liberar',
  });
  if (!ok) return;

  try {
    await api(`/gerenciador/bloqueios/${id}/pular`, { corpo: { data: estado.dia } });
    toast('Horário liberado nessa data.', 'sucesso');
    carregarDia();
  } catch (err) {
    toast(err.message, 'erro');
  }
}

async function apagarExcecao(data) {
  try {
    await api(`/gerenciador/excecoes/${data}`, { metodo: 'DELETE' });
    toast('Dia voltou ao horário padrão.', 'sucesso');
    carregarReservas();
  } catch (err) {
    toast(err.message, 'erro');
  }
}

function abrirZap(telefone, nome) {
  const digitos = String(telefone).replace(/\D/g, '');
  if (digitos.length < 10) return toast('Telefone inválido.', 'erro');
  const completo = digitos.length <= 11 ? `55${digitos}` : digitos;
  const primeiro = String(nome ?? '').trim().split(/\s+/)[0];
  const texto = encodeURIComponent(primeiro ? `Oi, ${primeiro}! ` : '');
  window.open(`https://wa.me/${completo}?text=${texto}`, '_blank', 'noopener');
}

// ── Ligações diretas ──
$('btnSair').addEventListener('click', sair);

$$('.nav-item').forEach(b => b.addEventListener('click', () => abrirAba(b.dataset.aba)));
$$('.segmento').forEach(b => b.addEventListener('click', () => abrirVista(b.dataset.vista)));

$('mesAnterior').addEventListener('click', () => mudarMes(-1));
$('mesSeguinte').addEventListener('click', () => mudarMes(1));
$('btnMesHoje').addEventListener('click', () => { estado.mes = null; carregarMes(); });
$('diaAnterior').addEventListener('click', () => mudarDia(-1));
$('diaSeguinte').addEventListener('click', () => mudarDia(1));
$('btnHoje').addEventListener('click', () => { estado.dia = hojeISO(); carregarDia(); });
$('dataPicker').addEventListener('change', (e) => { estado.dia = e.target.value; carregarDia(); });

$('semanaAnterior').addEventListener('click', () => { estado.semana = somarDias(estado.semana, -7); carregarSemana(); });
$('semanaSeguinte').addEventListener('click', () => { estado.semana = somarDias(estado.semana, 7); carregarSemana(); });
$('btnSemanaAtual').addEventListener('click', () => { estado.semana = inicioDaSemana(hojeISO()); carregarSemana(); });

$('btnNovoAg').addEventListener('click', () => abrirModalAg());
$('btnEditarDia').addEventListener('click', abrirModalDia);
$('btnBloquearHora').addEventListener('click', () => {
  abrirAba('ajustes');
  $$('input[name="tipoBlq"]').forEach(r => { r.checked = r.value === 'avulso'; });
  alternarTipoBloqueio();
  $('blqData').value = estado.dia;
  $('blqTitulo').focus();
});

$('formAg').addEventListener('submit', salvarAg);
$('formDia').addEventListener('submit', salvarDia);
$('formBloqueio').addEventListener('submit', salvarBloqueio);

$('btnRestaurarDia').addEventListener('click', async () => {
  try {
    await api(`/gerenciador/excecoes/${estado.dia}`, { metodo: 'DELETE' });
    fechar('modalDia');
    toast('Dia voltou ao horário padrão.', 'sucesso');
    carregarDia();
  } catch (err) {
    toast(err.message, 'erro');
  }
});

$('btnLimparExcecoes').addEventListener('click', async () => {
  const ok = await confirmar({
    titulo: 'Voltar todos ao padrão',
    texto:  'Todos os dias alterados voltam ao horário normal da semana.',
    confirmar: 'Voltar todos',
    perigo: true,
  });
  if (!ok) return;

  try {
    await api('/gerenciador/excecoes', { metodo: 'DELETE' });
    toast('Tudo de volta ao padrão.', 'sucesso');
    carregarReservas();
  } catch (err) {
    toast(err.message, 'erro');
  }
});

$$('input[name="modoDia"]').forEach(r =>
  r.addEventListener('change', () =>
    $('camposHorarioDia').classList.toggle('oculto',
      $$('input[name="modoDia"]').find(x => x.checked)?.value !== 'horario')));

function alternarTipoBloqueio() {
  const recorrente = $$('input[name="tipoBlq"]').find(r => r.checked)?.value === 'recorrente';
  $('campoDow').classList.toggle('oculto', !recorrente);
  $('camposVigencia').classList.toggle('oculto', !recorrente);
  $('campoData').classList.toggle('oculto', recorrente);
}
$$('input[name="tipoBlq"]').forEach(r => r.addEventListener('change', alternarTipoBloqueio));

$('buscaCliente').addEventListener('input', () => {
  clearTimeout(buscaTimer);
  buscaTimer = setTimeout(carregarClientes, 300);
});

$('btnBloquearCliente').addEventListener('click', async (e) => {
  const { id, bloqueado } = e.target.dataset;
  const vaiBloquear = bloqueado !== 'true';

  const ok = await confirmar({
    titulo: vaiBloquear ? 'Bloquear cliente' : 'Desbloquear cliente',
    texto:  vaiBloquear
      ? 'Ele não vai mais conseguir agendar pelo site. Os horários já marcados continuam.'
      : 'Ele volta a conseguir agendar normalmente.',
    confirmar: vaiBloquear ? 'Bloquear' : 'Desbloquear',
    perigo: vaiBloquear,
  });
  if (!ok) return;

  try {
    await api(`/gerenciador/clientes/${id}`, { metodo: 'PUT', corpo: { bloqueado: vaiBloquear } });
    fechar('modalCliente');
    toast(vaiBloquear ? 'Cliente bloqueado.' : 'Cliente desbloqueado.', 'sucesso');
    carregarClientes();
  } catch (err) {
    toast(err.message, 'erro');
  }
});

$('btnAddServico').addEventListener('click', () => {
  // insertAdjacentHTML espera string: String() aciona o toString do html``
  $('gradeServicos').insertAdjacentHTML('beforeend', String(linhaServico()));
});
$('irParaAjustes').addEventListener('click', () => {
  abrirAba('ajustes');
  setTimeout(() => {
    $('cfgWhatsapp').scrollIntoView({ behavior: 'smooth', block: 'center' });
    $('cfgWhatsapp').focus();
  }, 500);
});

$('mesAnteriorResumo').addEventListener('click', () => mudarMesResumo(-1));
$('mesSeguinteResumo').addEventListener('click', () => mudarMesResumo(1));
$('btnMesAtual').addEventListener('click', () => { estado.mesResumo = null; carregarResumo(); });

$('btnSalvarSemana').addEventListener('click', salvarSemana);
$('btnSalvarServicos').addEventListener('click', salvarServicos);
$('btnSalvarConfig').addEventListener('click', salvarConfig);
$('btnSalvarContato').addEventListener('click', salvarContato);

$('agTelefone').addEventListener('input', (e) => mascararTelefone(e.target));
$('blqTelefone').addEventListener('input', (e) => mascararTelefone(e.target));
$('cfgWhatsapp').addEventListener('input', (e) => mascararTelefone(e.target));

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  $$('.modal-overlay.open').forEach(m => m.classList.remove('open'));
});

// ════════════════════════════════════════════════════════════
// INÍCIO
// ════════════════════════════════════════════════════════════

(async function iniciar() {
  estado.eu = await exigirLogin({ profissional: true });
  if (!estado.eu) return;

  try {
    estado.cfg = await config();
    estado.servicos = estado.cfg.servicos ?? [];
  } catch { /* segue: os ajustes recarregam a lista */ }

  // O aviso fica visível em todas as abas até o número ser preenchido
  $('avisoSemZap').classList.toggle('oculto', !!estado.cfg?.whatsappProfissional);

  abrirAba('agenda');

  // O número no ícone de Mensagens carrega em segundo plano: é ele que
  // traz quem atende de volta a uma tela que, sem contador, se abre uma
  // vez e some da cabeça. Se falhar, o resto do gerenciador não sente.
  api('/gerenciador/filas')
    .then(({ lembretes, sumidos }) => atualizarBadge(lembretes, sumidos))
    .catch(() => {});
})();
