// ── Histórico do cliente ──

import { exigirLogin, sair, config, limparSessao } from './auth.js';
import { api, toast, confirmar, dataCurta, hhmm, mascararTelefone,
         html, pintar, montarRodape } from './ui.js';

const $ = (id) => document.getElementById(id);

let eu = null;
let cfg = null;

const SELOS = {
  agendado:  ['selo-agendado',  'Agendado'],
  concluido: ['selo-concluido', 'Concluído'],
  cancelado: ['selo-cancelado', 'Cancelado'],
};

function cartao(a, { podeCancelar }) {
  const pendente = podeCancelar && a.status === 'agendado' && !a.sinal_confirmado;
  const [classe, rotulo] = pendente
    ? ['selo-pendente', 'Aguardando sinal']
    : SELOS[a.status] ?? SELOS.agendado;

  return html`
    <div class="item ${a.status !== 'agendado' ? 'inativo' : ''}">
      <div class="item-hora">${hhmm(a.horario)}</div>
      <div class="item-corpo">
        <div class="item-titulo">${a.servico}</div>
        <div class="item-sub">
          ${dataCurta(a.data)} · <span class="selo ${classe}">${rotulo}</span>
        </div>
      </div>
      ${podeCancelar && html`
        <div class="item-acoes">
          <button class="icone-btn" type="button" data-remarcar="${a.id}"
                  title="Remarcar" aria-label="Remarcar para outro horário">↻</button>
          <button class="icone-btn perigo" type="button"
                  data-cancelar="${a.id}" title="Cancelar" aria-label="Cancelar agendamento">✕</button>
        </div>`}
    </div>
    ${pendente && (fichaEnviada(a.id)
      ? html`
      <div class="alerta-confirmar mt-p">
        <strong>Ficha enviada</strong>
        <p>Falta a Giovanna conferir a ficha e o Pix no WhatsApp. Quando ela conferir, o horário aparece como confirmado aqui.</p>
        <a class="btn btn-fantasma btn-bloco btn-p" href="/ficha?id=${a.id}">Enviar a ficha de novo</a>
      </div>`
      : html`
      <div class="alerta-confirmar mt-p">
        <strong>Ainda não confirmado</strong>
        <p>Mande a ficha e o sinal por Pix no WhatsApp da Giovanna.</p>
        <a class="btn btn-destaque btn-bloco btn-p" href="/ficha?id=${a.id}">Enviar ficha e sinal</a>
      </div>`)}`;
}

/** A ficha deste horário foi enviada a partir deste aparelho? (ficha.js) */
function fichaEnviada(id) {
  try { return Boolean(localStorage.getItem(`gilash_ficha_${id}`)); } catch { return false; }
}

async function carregar() {
  try {
    const { futuros, passados } = await api('/agendamentos/meus');

    pintar($('listaFuturos'), futuros.length
      ? html`${futuros.map(a => cartao(a, { podeCancelar: true }))}`
      : html`<div class="vazio"><span>📅</span>Você não tem horário marcado.</div>`);

    pintar($('listaPassados'), passados.length
      ? html`${passados.map(a => cartao(a, { podeCancelar: false }))}`
      : html`<div class="vazio"><span>✨</span>Seu histórico aparece aqui depois do primeiro atendimento.</div>`);

    // O teto de agendamentos em aberto é do servidor — refletir aqui
    // evita mandar a pessoa até o fim do fluxo para levar um "não".
    const noLimite = futuros.length >= (cfg?.maxAtivos ?? 1);
    $('btnNovo').classList.toggle('oculto', noLimite || eu.bloqueado);

    // Um container fixo, reescrito a cada carregamento — e não
    // insertAdjacentHTML, que criava um irmão novo da lista sem apagar
    // o antigo: o aviso sobrevivia ao cancelamento e ainda empilhava a
    // cada vez.
    const aviso = $('avisoConta');

    if (eu.bloqueado) {
      // Conta bloqueada ainda vê e cancela o que já tem — é honesto
      // dizer por que o botão de agendar sumiu.
      aviso.className = 'aviso mt';
      aviso.textContent = 'Sua conta está impedida de marcar novos horários. '
        + 'Fale com a Giovanna Lash. Os horários já marcados continuam valendo, '
        + 'e você pode cancelá-los por aqui.';
    } else if (noLimite) {
      const um = futuros.length === 1;
      aviso.className = 'aviso aviso-info mt';
      aviso.textContent = um
        ? 'Você já tem um horário marcado. Para remarcar, cancele o atual.'
        : `Você já tem ${futuros.length} horários marcados, o limite. `
          + 'Para remarcar, cancele um deles.';
    } else {
      aviso.className = 'oculto';
      aviso.textContent = '';
    }
  } catch (err) {
    toast(err.message, 'erro');
  }
}

/**
 * Desmarca o horário e oferece avisar quem atende.
 *
 * `remarcar` muda duas coisas: o texto que vai pra quem atende e o destino
 * depois — quem está remarcando segue direto para escolher outro.
 */
async function desmarcar(id, { remarcar }) {
  const ok = await confirmar({
    titulo: remarcar ? 'Remarcar horário' : 'Cancelar horário',
    texto: remarcar
      ? 'Vamos liberar este horário e você escolhe outro em seguida. A Giovanna Lash precisa ser avisada.'
      : 'O horário volta a ficar disponível para outras pessoas. Tem certeza?',
    confirmar: remarcar ? 'Remarcar' : 'Cancelar horário',
    perigo: !remarcar,
  });
  if (!ok) return;

  let link = null;
  try {
    const r = await api(`/agendamentos/${id}/cancelar`, { metodo: 'POST', corpo: { remarcar } });
    link = r.whatsapp;
  } catch (err) {
    toast(err.message, 'erro');
    return;
  }

  await carregar();

  // Sem WhatsApp configurado não há como avisar: segue direto, sem
  // prometer um passo que não existe.
  if (!link) {
    toast(remarcar ? 'Horário liberado. Escolha outro.' : 'Horário cancelado.', 'sucesso');
    if (remarcar) location.href = '/agendar';
    return;
  }

  $('avisarTitulo').textContent = remarcar ? 'Agora avise a Giovanna Lash' : 'Horário cancelado';
  $('avisarTexto').textContent = remarcar
    ? 'Manda a mensagem para a Giovanna Lash saber que você vai marcar outro horário. Depois disso você já escolhe o novo.'
    : 'Avise a Giovanna Lash para que esse horário possa ser oferecido a outra pessoa.';
  $('avisarZap').href = link;
  $('avisarDepois').textContent = remarcar ? 'Escolher horário sem avisar' : 'Depois';

  destinoAoFechar = remarcar ? '/agendar' : null;
  $('modalAvisar').classList.add('open');
}

let destinoAoFechar = null;

function fecharAviso() {
  $('modalAvisar').classList.remove('open');
  if (destinoAoFechar) location.href = destinoAoFechar;
}

document.addEventListener('click', (e) => {
  const cancelar = e.target.closest('[data-cancelar]');
  if (cancelar) return desmarcar(cancelar.dataset.cancelar, { remarcar: false });

  const remarcar = e.target.closest('[data-remarcar]');
  if (remarcar) return desmarcar(remarcar.dataset.remarcar, { remarcar: true });

  // Tocar em "Avisar" abre o WhatsApp em outra aba; fecha o modal aqui
  // para a pessoa não voltar e encontrar a mesma tela.
  if (e.target.closest('#avisarZap')) return setTimeout(fecharAviso, 400);
  if (e.target.closest('#avisarDepois') || e.target.id === 'modalAvisar') return fecharAviso();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('modalAvisar').classList.contains('open')) fecharAviso();
});

// ── Meus dados ──

$('meuTelefone').addEventListener('input', (e) => mascararTelefone(e.target));

$('btnSalvarDados').addEventListener('click', async () => {
  const aviso = $('avisoDados');
  aviso.classList.add('oculto');

  const corpo = {
    nome:     $('meuNome').value.trim(),
    telefone: $('meuTelefone').value.trim(),
  };

  const btn = $('btnSalvarDados');
  btn.disabled = true;

  try {
    const r = await api('/agendamentos/eu', { metodo: 'PUT', corpo });

    // Reescrever a tela a partir da RESPOSTA, não do que foi digitado:
    // o servidor guarda o telefone só com os dígitos e apara o nome.
    // Sem isso a tela mostraria uma coisa e o banco guardaria outra.
    eu.nome = r.nome;
    eu.telefone = r.telefone;
    $('meuNome').value = r.nome ?? '';
    $('meuTelefone').value = r.telefone ?? '';
    mascararTelefone($('meuTelefone'));

    const primeiro = r.nome?.trim().split(/\s+/)[0];
    if (primeiro) $('titulo').textContent = `Oi, ${primeiro}`;

    toast('Dados atualizados.', 'sucesso');
    carregar();   // os horários futuros já levam o nome novo
  } catch (err) {
    aviso.textContent = err.message;
    aviso.className = 'aviso';
  } finally {
    btn.disabled = false;
  }
});

$('btnExcluirConta').addEventListener('click', async () => {
  const aviso = $('avisoExcluir');
  aviso.classList.add('oculto');

  const ok = await confirmar({
    titulo: 'Excluir sua conta?',
    texto: 'Seu login, nome e WhatsApp serão apagados do site e não dá para desfazer. '
         + 'Para agendar de novo, você vai precisar criar outra conta.',
    confirmar: 'Excluir conta',
    perigo: true,
  });
  if (!ok) return;

  const btn = $('btnExcluirConta');
  btn.disabled = true;
  try {
    await api('/agendamentos/eu', { metodo: 'DELETE' });
    limparSessao();
    location.href = '/entrar?conta=excluida';
  } catch (err) {
    aviso.textContent = err.message;
    aviso.className = 'aviso';
    btn.disabled = false;
  }
});

$('btnSair').addEventListener('click', sair);

(async function iniciar() {
  eu = await exigirLogin();
  if (!eu) return;

  if (eu.papel === 'profissional') { location.href = '/gerenciador'; return; }

  const primeiro = eu.nome?.trim().split(/\s+/)[0];
  if (primeiro) $('titulo').textContent = `Oi, ${primeiro}`;

  $('meuNome').value = eu.nome ?? '';
  $('meuTelefone').value = eu.telefone ?? '';
  mascararTelefone($('meuTelefone'));

  try { cfg = await config(); montarRodape(cfg); }
  catch { /* segue com os padrões */ }

  carregar();
})();
