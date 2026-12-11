// ── Ficha de anamnese e sinal por Pix ──
// Monta a mensagem do WhatsApp com a ficha. Nada da ficha é enviado ao
// servidor: ela só existe no texto que a cliente manda.

import { exigirLogin, config } from './auth.js';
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

$('fichaForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const valor = (n) => document.querySelector(`input[name="${n}"]:checked`)?.value;
  const f = {
    jaFez:   valor('jaFez'),
    alergia: valor('alergia'),
    qual:    valor('alergia') === 'Sim' ? $('qualAlergia').value.trim() : '',
  };
  const ok = f.jaFez && f.alergia && $('declaro').checked;
  $('erroFicha').classList.toggle('visivel', !ok);
  if (!ok) return;

  const zap = cfg.whatsappProfissional;
  window.open(`https://wa.me/${zap}?text=${encodeURIComponent(mensagem(f))}`, '_blank', 'noopener');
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
  $('fichaForm').classList.remove('oculto');
})();
