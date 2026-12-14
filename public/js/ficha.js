// ── Ficha de anamnese e sinal por Pix ──
// A ficha vira uma imagem (ficha-imagem.js) que a cliente compartilha no
// WhatsApp; quem preferir manda em texto. Nada da ficha é enviado ao
// servidor: ela só existe no que a cliente manda.

import { exigirLogin, config } from './auth.js';
import { carregarFontes, desenharFicha, paraArquivo } from './ficha-imagem.js';
import { api, toast, dataLonga, hhmm, html, pintar, montarRodape } from './ui.js';

const $ = (id) => document.getElementById(id);

const reais = (v) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

let ag = null, eu = null, cfg = null, contato = {};

function avisar(texto, link) {
  $('fichaResumo').textContent = '';
  pintar($('fichaAviso'), html`
    <div class="painel centro">
      <p>${texto}</p>
      <a class="btn btn-destaque btn-bloco mt" href="${link.href}">${link.rotulo}</a>
    </div>`);
  $('fichaAviso').classList.remove('oculto');
}

/** Valor, chave e "Copiar chave Pix". Vai no formulário e de novo na
 *  tela de ficha enviada, para quem não pagou antes de enviar. */
function pintarPix(alvo) {
  const { pixChave, sinalValor } = contato;
  pintar(alvo, html`
    ${sinalValor != null && html`
      <div class="pix-linha"><span>Valor do sinal</span><strong>${reais(sinalValor)}</strong></div>`}
    ${pixChave
      ? html`
        <div class="pix-linha"><span>Chave Pix</span><strong class="pix-chave">${pixChave}</strong></div>
        <button class="btn btn-fantasma btn-bloco mt-p" type="button" data-copiar-pix>Copiar chave Pix</button>`
      : html`<p class="dica">A Giovanna te passa a chave Pix pelo WhatsApp.</p>`}
    <p class="dica mt-p">O sinal garante o seu horário.</p>`);

  alvo.querySelector('[data-copiar-pix]')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(pixChave); toast('Chave Pix copiada.', 'sucesso'); }
    catch { toast('Não deu para copiar. Selecione a chave e copie.', 'erro'); }
  });
}

// Ficha da Giovanna Torres (Cílios & Sobrancelhas). "qual" abre um campo
// quando a resposta é Sim.
const PERGUNTAS = [
  { id: 'alergia',     texto: 'Possui alguma alergia?', qual: 'Qual?' },
  { id: 'reacao',      texto: 'Já apresentou alguma reação a cosméticos, colas, henna, tinturas ou produtos utilizados na região dos olhos e sobrancelhas?', qual: 'Qual?' },
  { id: 'doenca',      texto: 'Possui alguma doença ou condição de saúde?', qual: 'Qual?' },
  { id: 'medicamento', texto: 'Faz uso de medicamentos contínuos ou está realizando algum tratamento médico?', qual: 'Quais?' },
  { id: 'gestante',    texto: 'Está gestante ou amamentando?' },
  { id: 'pele',        texto: 'Possui alguma condição de pele ou ocular, como dermatite, blefarite ou conjuntivite?' },
  { id: 'irritacao',   texto: 'Está com alguma irritação, ferida, inflamação, infecção ou sensibilidade na região dos olhos ou sobrancelhas?' },
  { id: 'acidos',      texto: 'Utiliza ácidos, retinoides ou outros produtos dermatológicos no rosto?', qual: 'Quais?' },
  { id: 'intercorrencia', texto: 'Já apresentou alguma reação ou intercorrência durante ou após procedimentos estéticos?', qual: 'Qual?' },
  { id: 'restricao',   texto: 'Possui alguma restrição médica para realizar procedimentos estéticos?', qual: 'Qual?' },
];

function pintarPerguntas() {
  pintar($('perguntas'), html`${PERGUNTAS.map((p, i) => html`
    <fieldset class="pergunta">
      <legend>${i + 1}. ${p.texto}</legend>
      <label class="escolha"><input type="radio" name="${p.id}" value="Sim" required><span>Sim</span></label>
      <label class="escolha"><input type="radio" name="${p.id}" value="Não"><span>Não</span></label>
      ${p.qual && html`
        <div class="campo oculto mt-p" data-qual="${p.id}">
          <label class="rotulo" for="qual-${p.id}">${p.qual}</label>
          <input class="entrada" type="text" id="qual-${p.id}" maxlength="160">
        </div>`}
    </fieldset>`)}`);

  $('perguntas').addEventListener('change', (e) => {
    const r = e.target;
    if (r.type !== 'radio') return;
    document.querySelector(`[data-qual="${r.name}"]`)?.classList.toggle('oculto', r.value !== 'Sim');
  });
}

/** Resposta pronta para mostrar: "Não", "Sim" ou "Sim: detalhe". */
const resposta = (r) => r.valor === 'Sim' && r.qual ? `Sim: ${r.qual}` : r.valor;

function mensagem(f) {
  const primeiro = (eu.nome ?? '').trim();
  const linhas = [
    'Olá, Giovanna! Quero confirmar meu horário ✨',
    '',
    `*${ag.servico}*`,
    `${dataLonga(ag.data)} às ${hhmm(ag.horario)}`,
    `Em nome de ${primeiro}`,
    '',
    '*Ficha de anamnese*',
    ...f.respostas.map((r, i) => `${i + 1}. ${r.texto} *${resposta(r)}*`),
    '',
    'Declaro que as informações são verdadeiras e completas, e concordo com a declaração de responsabilidade.',
    `Assinatura: ${f.assinatura}`,
    `Data: ${new Date().toLocaleDateString('pt-BR')}`,
    '',
    '*Sinal*',
    contato.sinalValor != null
      ? `Fiz o Pix de ${reais(contato.sinalValor)}. O comprovante vai em seguida.`
      : 'Fiz o Pix do sinal. O comprovante vai em seguida.',
  ];
  return linhas.join('\n');
}

function lerFicha() {
  const respostas = PERGUNTAS.map(p => {
    const valor = document.querySelector(`input[name="${p.id}"]:checked`)?.value;
    const qual  = p.qual && valor === 'Sim' ? $(`qual-${p.id}`).value.trim() : '';
    return { texto: p.texto, valor, qual, faltaQual: Boolean(p.qual && valor === 'Sim' && !qual) };
  });
  const assinatura = $('assinatura').value.trim().replace(/\s+/g, ' ');
  const ok = respostas.every(r => r.valor && !r.faltaQual)
          && $('declaro').checked
          && assinatura.split(' ').length >= 2;
  $('erroFicha').classList.toggle('visivel', !ok);
  if (!ok) {
    // Leva até a primeira pergunta sem resposta
    const i = respostas.findIndex(r => !r.valor || r.faltaQual);
    (i >= 0 ? $('perguntas').children[i] : $('declaro')).scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  return ok ? { respostas, assinatura } : null;
}

// Envio anotado só neste aparelho: a ficha não vai ao servidor, então o
// site não sabe se ela chegou. Serve para a cliente ver o passo seguinte.
const chaveEnvio = () => `gilash_ficha_${ag.id}`;

function mostrarEnviada(enviada) {
  $('fichaForm').classList.toggle('oculto', enviada);
  ['fichaEnviada', 'pixDepois', 'fichaEnviadaFim'].forEach(id => $(id).classList.toggle('oculto', !enviada));
  document.querySelectorAll('#fichaPassos .passo').forEach((p, i) =>
    p.classList.toggle('feito', enviada || i === 0));
  if (enviada) window.scrollTo({ top: 0, behavior: 'smooth' });
}

function marcarEnviada() {
  try { localStorage.setItem(chaveEnvio(), new Date().toISOString()); } catch {}
  mostrarEnviada(true);
}

$('btnEnviarDeNovo').addEventListener('click', () => mostrarEnviada(false));

const abrirZap = (texto) => window.open(
  `https://wa.me/${cfg.whatsappProfissional}?text=${encodeURIComponent(texto)}`, '_blank', 'noopener');

const LEGENDA = 'Olá, Giovanna! Segue minha ficha para confirmar o horário. O comprovante do Pix vai em seguida ✨';

function imagemDaFicha(f) {
  const hoje = new Date().toLocaleDateString('pt-BR');
  const canvas = desenharFicha({
    nome:    (eu.nome ?? '').trim(),
    servico: ag.servico,
    quando:  `${dataLonga(ag.data)} às ${hhmm(ag.horario)}`,
    respostas: f.respostas.map(r => ({ texto: r.texto, resposta: resposta(r), sim: r.valor === 'Sim' })),
    assinatura: f.assinatura,
    sinal:   contato.sinalValor != null ? `Sinal de ${reais(contato.sinalValor)} por Pix` : 'Sinal por Pix',
    hoje,
  });
  return paraArquivo(canvas, `ficha-${ag.data}.png`);
}

function baixar(arquivo) {
  const url = URL.createObjectURL(arquivo);
  const a = Object.assign(document.createElement('a'), { href: url, download: arquivo.name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// Sem nenhum await antes do share: o celular só abre o compartilhar
// logo depois do toque.
$('fichaForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = lerFicha();
  if (!f) return;

  let arquivo;
  try { arquivo = imagemDaFicha(f); }
  catch { toast('Não deu para montar a imagem. Envie em texto.', 'erro'); return; }

  if (navigator.canShare?.({ files: [arquivo] })) {
    navigator.share({ files: [arquivo], text: LEGENDA }).then(marcarEnviada).catch((err) => {
      if (err.name !== 'AbortError') toast('Não deu para compartilhar. Envie em texto.', 'erro');
    });
    return;
  }

  // Computador e navegadores sem compartilhar: baixa a imagem e abre a
  // conversa para anexar.
  baixar(arquivo);
  toast('Imagem da ficha baixada. Anexe ela na conversa.', 'sucesso');
  abrirZap(LEGENDA);
  marcarEnviada();
});

$('btnTexto').addEventListener('click', () => {
  const f = lerFicha();
  if (!f) return;
  abrirZap(mensagem(f));
  marcarEnviada();
});

(async function iniciar() {
  eu = await exigirLogin();
  if (!eu) return;

  const id = new URLSearchParams(location.search).get('id');
  try {
    cfg = await config();
    montarRodape(cfg);
    const { futuros } = await api('/agendamentos/meus');
    ag = futuros.find(a => a.id === id) ?? futuros[0];
  } catch (err) {
    return avisar(err.message, { href: '/minha-conta', rotulo: 'Minha conta' });
  }

  if (!ag) return avisar('Você não tem horário marcado.', { href: '/agendar', rotulo: 'Agendar horário' });
  if (ag.sinal_confirmado) {
    return avisar(`Seu horário de ${dataLonga(ag.data)} às ${hhmm(ag.horario)} já está confirmado.`,
                  { href: '/minha-conta', rotulo: 'Ver meu horário' });
  }
  if (!cfg.whatsappProfissional) {
    return avisar('A Giovanna ainda não cadastrou o WhatsApp. Fale com ela para confirmar.',
                  { href: '/minha-conta', rotulo: 'Minha conta' });
  }

  $('fichaResumo').textContent = `${ag.servico} · ${dataLonga(ag.data)} às ${hhmm(ag.horario)}`;
  contato = await api('/agendamentos/contato').catch(() => ({}));
  pintarPix($('pixInfo'));
  pintarPix($('pixEnviada'));
  pintarPerguntas();
  carregarFontes();
  $('fichaPassos').classList.remove('oculto');
  let jaEnviou = false;
  try { jaEnviou = Boolean(localStorage.getItem(chaveEnvio())); } catch {}
  mostrarEnviada(jaEnviou);
})();
