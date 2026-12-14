// ── Utilitários de interface compartilhados ──
// Reúne o que estava duplicado entre adm.js e agenda.js.

import { token, limparSessao, configGuardada } from './auth.js';

/**
 * Chama a API do próprio domínio, já com o token da sessão.
 * Erro vira Error com .status e .codigo, para a tela decidir o que fazer.
 */
export async function api(caminho, { corpo, metodo, ...resto } = {}) {
  const t = await token();

  let r;
  try {
    r = await fetch(`/api${caminho}`, {
      ...resto,
      method:  metodo ?? (corpo ? 'POST' : 'GET'),
      headers: {
        'content-type': 'application/json',
        ...(t ? { authorization: `Bearer ${t}` } : {}),
        ...resto.headers,
      },
      ...(corpo ? { body: JSON.stringify(corpo) } : {}),
    });
  } catch {
    // Sem resposta nenhuma: internet da pessoa ou o site fora do ar
    avisoInstavel();
    const e = new Error('Sem conexão com o sistema. Confira sua internet e tente de novo.');
    e.codigo = 'SEM_CONEXAO';
    throw e;
  }

  const j = await r.json().catch(() => ({}));

  if (r.status === 503 || j.codigo === 'FORA_DO_AR') avisoInstavel();

  if (r.status === 401) {
    limparSessao();
    location.href = `/entrar?voltar=${encodeURIComponent(location.pathname)}`;
    throw new Error('Sessão expirada.');
  }

  if (!r.ok) {
    const e = new Error(j.erro ?? 'Não foi possível concluir. Tente novamente.');
    e.status = r.status;
    e.codigo = j.codigo;
    throw e;
  }
  return j;
}

/**
 * Faixa fixa no topo quando o sistema está fora do ar, com o WhatsApp
 * da Giovanna. É o plano B: mesmo sem banco, a cliente consegue marcar
 * pelo WhatsApp em vez de ficar presa num erro.
 */
export function avisoInstavel() {
  if (document.getElementById('avisoInstavel')) return;
  const zap = configGuardada()?.whatsappProfissional;
  const el = document.createElement('div');
  el.id = 'avisoInstavel';
  el.className = 'aviso-instavel';
  el.setAttribute('role', 'alert');
  el.innerHTML = `<span>O sistema está instável agora.${zap ? ' Para marcar ou desmarcar, fale com a Giovanna:' : ' Tente de novo em alguns minutos.'}</span>
    ${zap ? `<a href="https://wa.me/${esc(zap)}" target="_blank" rel="noopener">WhatsApp</a>` : ''}
    <button type="button" aria-label="Fechar aviso">✕</button>`;
  el.querySelector('button').addEventListener('click', () => el.remove());
  document.body.prepend(el);
}

/** Escapa texto digitado por cliente antes de ir para innerHTML. */
export function esc(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

// ── Template que escapa sozinho ───────────────────────────────────────
//
// Antes, cada interpolação precisava de esc() na mão. Funcionava, mas
// uma linha nova com ${cliente.nome} cru seria XSS e nada avisaria.
// Aqui o padrão inverte: escapar é o comportamento, e não escapar exige
// intenção explícita (devolver outro html`...`).
//
// O cuidado é o ESCAPE DUPLO: um template aninhado devolve HTML já
// pronto, e escapá-lo de novo transformaria a marcação em texto na tela
// e viraria `&amp;amp;` em nome com "&". A classe Html é o marcador que
// diz "isto já é HTML confiável, não toque".

class Html {
  constructor(texto) { this.texto = texto; }
  toString() { return this.texto; }
}

function renderizar(valor) {
  if (valor instanceof Html) return valor.texto;      // já é HTML nosso
  if (Array.isArray(valor)) return valor.map(renderizar).join('');
  if (valor === null || valor === undefined || valor === false) return '';
  return esc(valor);                                  // qualquer outra coisa é texto
}

/**
 * html`<div>${nome}</div>` — escapa toda interpolação, exceto outro
 * html`` (que já é seguro) e arrays deles.
 *
 *   html`<li>${c.nome}</li>`                    → nome escapado
 *   html`<ul>${itens.map(i => html`<li>...`)}`  → lista sem escape duplo
 *   html`${cond && html`<b>x</b>`}`             → false vira string vazia
 */
export function html(partes, ...valores) {
  let saida = '';
  partes.forEach((parte, i) => {
    saida += parte;
    if (i < valores.length) saida += renderizar(valores[i]);
  });
  return new Html(saida);
}

/**
 * Escreve o resultado de html`` num elemento.
 *
 * Este é o ÚNICO innerHTML do projeto — antes eram 33, cada um com a
 * própria disciplina de esc(). Quem chega aqui como Html já passou pelo
 * escape na construção; qualquer outra coisa é tratada como texto.
 */
export function pintar(elemento, conteudo) {
  if (!elemento) return;
  elemento.innerHTML = conteudo instanceof Html ? conteudo.texto : esc(conteudo);  // audit:ignore — ponto único e auditado; o escape acontece em html``
}

/** Marca string como HTML confiável. Use só com conteúdo do próprio código. */
export const confiavel = (texto) => new Html(texto);

/**
 * Rodapé das telas do cliente: marca, onde fica, como falar e quando abre.
 *
 * Recebe a config pública inteira (/api/config). Cada dado vem de
 * agenda_config ou horario_semana, editáveis no gerenciador, e qualquer
 * um pode estar vazio: a coluna some em vez de deixar rótulo órfão.
 */
const DIAS_CURTOS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

/** Agrupa dias seguidos com o mesmo horário: "Seg a Sex · 08h às 16h". */
export function horarioResumido(semana) {
  const h = (s) => s.slice(0, 5).replace(':00', 'h').replace(':', 'h');
  const abertos = [1, 2, 3, 4, 5, 6, 0]
    .map(d => semana.find(x => x.dow === d))
    .filter(x => x?.aberto && x.abre && x.fecha);
  const grupos = [];
  for (const d of abertos) {
    const faixa = `${h(d.abre)} às ${h(d.fecha)}`;
    const ult = grupos.at(-1);
    if (ult && ult.faixa === faixa) ult.dias.push(d.dow); else grupos.push({ faixa, dias: [d.dow] });
  }
  return grupos.map(g => ({
    dias: g.dias.length > 2
      ? `${DIAS_CURTOS[g.dias[0]]} a ${DIAS_CURTOS[g.dias.at(-1)]}`
      : g.dias.map(d => DIAS_CURTOS[d]).join(" e "),
    faixa: g.faixa,
  }));
}

function telefoneLegivel(n) {
  const d = String(n).replace(/\D/g, '').replace(/^55/, '');
  return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d;
}

export async function montarRodape(cfg) {
  const rodape = document.querySelector('[data-rodape]');
  if (!rodape) return;

  // Endereço exato só vem com login; sem ele, fica a região.
  const local = await api('/agendamentos/contato').catch(() => ({}));
  const { instagram, regiao } = cfg?.contato ?? {};
  const { mapsUrl } = local;
  const endereco = local.endereco || regiao;
  const zap = cfg?.whatsappProfissional;
  const horarios = horarioResumido(cfg?.semana ?? []);

  pintar(rodape, html`
    <div class="rodape-marca">Giovanna <span>Lash</span></div>
    <div class="rodape-ornamento" aria-hidden="true"><i></i><b>✦</b><i></i></div>

    <div class="rodape-colunas">
      ${endereco && html`
        <div class="rodape-coluna">
          <div class="rodape-rotulo">Onde fica</div>
          ${mapsUrl
            ? html`<a href="${mapsUrl}" target="_blank" rel="noopener">${endereco}</a>`
            : html`<span>${endereco}</span>`}
        </div>`}

      ${(zap || instagram) && html`
        <div class="rodape-coluna">
          <div class="rodape-rotulo">Fale com a gente</div>
          ${zap && html`<a href="https://wa.me/${zap}" target="_blank" rel="noopener">WhatsApp ${telefoneLegivel(zap)}</a>`}
          ${instagram && html`<a href="https://instagram.com/${instagram}" target="_blank" rel="noopener">@${instagram}</a>`}
        </div>`}

      ${horarios.length > 0 && html`
        <div class="rodape-coluna">
          <div class="rodape-rotulo">Atendimento</div>
          ${horarios.map(g => html`<span>${g.dias} · ${g.faixa}</span>`)}
        </div>`}
    </div>

    <div class="rodape-copy">© ${new Date().getFullYear()} Giovanna Lash · Extensão de cílios e sobrancelhas</div>
    <nav class="rodape-legal">
      <a href="/privacidade">Política de Privacidade</a>
      <a href="/termos">Regras de agendamento</a>
    </nav>`);
}

// ── Toast ──
let toastTimer = null;

export function toast(msg, tipo = '') {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.className = `toast show ${tipo}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, 3600);
}

// ── Datas ──
const DIAS  = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
export const MESES_LONGOS = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
                             'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
export const DIAS_LONGOS  = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

/** Data local do navegador em YYYY-MM-DD (não usa toISOString, que é UTC). */
export function hojeISO(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function somarDias(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d + n);
  return hojeISO(dt);
}

/** '2026-09-01' → 'Ter, 01 Set' */
export function dataCurta(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  const dow = new Date(Number(y), Number(m) - 1, Number(d)).getDay();
  return `${DIAS[dow]}, ${d} ${MESES[Number(m) - 1]}`;
}

/** '2026-09-01' → 'Terça, 1 de Setembro' */
export function dataLonga(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  const dow = new Date(Number(y), Number(m) - 1, Number(d)).getDay();
  return `${DIAS_LONGOS[dow]}, ${Number(d)} de ${MESES_LONGOS[Number(m) - 1]}`;
}

export const diaDaSemana = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).getDay();
};

export const hhmm = (t) => (t ? String(t).slice(0, 5) : '');

// ── Telefone ──
export function mascararTelefone(input) {
  let v = input.value.replace(/\D/g, '').slice(0, 11);
  if      (v.length > 10) v = v.replace(/(\d{2})(\d{5})(\d{4})/,     '($1) $2-$3');
  else if (v.length > 6)  v = v.replace(/(\d{2})(\d{4,5})(\d{0,4})/, '($1) $2-$3');
  else if (v.length > 2)  v = v.replace(/(\d{2})(\d+)/,              '($1) $2');
  else if (v.length > 0)  v = `(${v}`;
  input.value = v;
}

// ── Modal de confirmação ──
// Um só no documento, criado sob demanda.
export function confirmar({ titulo, texto, confirmar: rotulo = 'Confirmar', perigo = false }) {
  return new Promise((resolve) => {
    let overlay = document.getElementById('confirmOverlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'confirmOverlay';
      overlay.className = 'modal-overlay';
      // Sem interpolação: título e texto entram por textContent abaixo.
      pintar(overlay, html`
        <div class="modal" role="dialog" aria-modal="true">
          <div class="modal-title" id="confirmTitulo"></div>
          <div class="modal-sub" id="confirmTexto"></div>
          <div class="modal-actions">
            <button class="modal-btn-cancel" data-acao="cancelar">Cancelar</button>
            <button class="modal-btn-confirm" data-acao="ok"></button>
          </div>
        </div>`);
      document.body.appendChild(overlay);
    }

    const btnOk = overlay.querySelector('[data-acao="ok"]');
    overlay.querySelector('#confirmTitulo').textContent = titulo;
    overlay.querySelector('#confirmTexto').textContent  = texto ?? '';
    btnOk.textContent = rotulo;
    btnOk.classList.toggle('perigo', perigo);

    const fechar = (valor) => {
      overlay.classList.remove('open');
      overlay.onclick = null;
      document.removeEventListener('keydown', aoTeclar);
      resolve(valor);
    };
    const aoTeclar = (e) => { if (e.key === 'Escape') fechar(false); };

    overlay.onclick = (e) => {
      const acao = e.target.dataset?.acao;
      if (acao === 'ok')            fechar(true);
      else if (acao === 'cancelar' || e.target === overlay) fechar(false);
    };
    document.addEventListener('keydown', aoTeclar);

    overlay.classList.add('open');
    btnOk.focus();
  });
}
