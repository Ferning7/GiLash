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

function pintarPix() {
  const { pixChave, sinalValor } = contato;
  pintar($('pixInfo'), html`
    ${sinalValor != null && html`
      <div class="pix-linha"><span>Valor do sinal</span><strong>${reais(sinalValor)}</strong></div>`}
    ${pixChave
      ? html`
        <div class="pix-linha"><span>Chave Pix</span><strong class="pix-chave">${pixChave}</strong></div>
        <button class="btn btn-fantasma btn-bloco mt-p" type="button" id="btnCopiarPix">Copiar chave Pix</button>`
      : html`<p class="dica">A Giovanna te passa a chave Pix pelo WhatsApp.</p>`}
    <p class="dica mt-p">O sinal garante o seu horário.</p>`);

  $('btnCopiarPix')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(pixChave); toast('Chave Pix copiada.', 'sucesso'); }
    catch { toast('Não deu para copiar. Selecione a chave e copie.', 'erro'); }
  });
}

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
    `Já fez extensão de cílios antes? ${f.jaFez}`,
    `Tem alergia a cola, esmalte ou maquiagem dos olhos? ${f.alergia}${f.qual ? ` (${f.qual})` : ''}`,
    'Declaro que as informações são verdadeiras.',
    '',
    '*Sinal*',
    contato.sinalValor != null
      ? `Fiz o Pix de ${reais(contato.sinalValor)}. O comprovante vai em seguida.`
      : 'Fiz o Pix do sinal. O comprovante vai em seguida.',
  ];
  return linhas.join('\n');
}

document.querySelectorAll('input[name="alergia"]').forEach(r =>
  r.addEventListener('change', () =>
    $('campoAlergia').classList.toggle('oculto', r.value !== 'Sim' || !r.checked)));

function lerFicha() {
  const valor = (n) => document.querySelector(`input[name="${n}"]:checked`)?.value;
  const f = {
    jaFez:   valor('jaFez'),
    alergia: valor('alergia'),
    qual:    valor('alergia') === 'Sim' ? $('qualAlergia').value.trim() : '',
  };
  const ok = f.jaFez && f.alergia && $('declaro').checked;
  $('erroFicha').classList.toggle('visivel', !ok);
  return ok ? f : null;
}

const abrirZap = (texto) => window.open(
  `https://wa.me/${cfg.whatsappProfissional}?text=${encodeURIComponent(texto)}`, '_blank', 'noopener');

const LEGENDA = 'Olá, Giovanna! Segue minha ficha para confirmar o horário. O comprovante do Pix vai em seguida ✨';

function imagemDaFicha(f) {
  const hoje = new Date().toLocaleDateString('pt-BR');
  const canvas = desenharFicha({
    nome:    (eu.nome ?? '').trim(),
    servico: ag.servico,
    quando:  `${dataLonga(ag.data)} às ${hhmm(ag.horario)}`,
    jaFez:   f.jaFez,
    alergia: f.alergia,
    qual:    f.qual,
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
    navigator.share({ files: [arquivo], text: LEGENDA }).catch((err) => {
      if (err.name !== 'AbortError') toast('Não deu para compartilhar. Envie em texto.', 'erro');
    });
    return;
  }

  // Computador e navegadores sem compartilhar: baixa a imagem e abre a
  // conversa para anexar.
  baixar(arquivo);
  toast('Imagem da ficha baixada. Anexe ela na conversa.', 'sucesso');
  abrirZap(LEGENDA);
});

$('btnTexto').addEventListener('click', () => {
  const f = lerFicha();
  if (f) abrirZap(mensagem(f));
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
  pintarPix();
  carregarFontes();
  $('fichaForm').classList.remove('oculto');
})();
