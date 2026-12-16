// Apresentação abaixo do login (entrar.html).
//
// Serviços, preços, horário, região e contatos vêm de /api/config, os
// mesmos dados que o gerenciador edita: mudou lá, muda aqui. O que não
// vier fica escondido, sem rótulo vazio.
import { config } from './auth.js';
import { html, pintar, horarioResumido } from './ui.js';

const $$ = (s) => document.querySelectorAll(s);
const um = (s) => document.querySelector(s);
const reais = (v) => `R$ ${Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}`;

/** "4h", "1h30", "45min" */
function duracao(min) {
  const h = Math.floor(min / 60), m = min % 60;
  if (!h) return `${m}min`;
  return m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`;
}

/** Número de "R$ 20" / "20,00" / "20" */
function valor(s) {
  const n = parseFloat(String(s ?? '').replace(/[^\d,.]/g, '').replace(/\.(?=\d{3})/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

// Descrições da tabela de valores da Giovanna. A chave é o nome do
// serviço sem acento e em minúsculas, como está no gerenciador.
// Serviço sem descrição aqui aparece só com tempo e preço.
const chave = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const DESCRICOES = {
  'volume egipcio': {
    foto: '/imagens/trabalhos/volume-egipcio.jpg',
    texto: 'Técnica feita com fios W, para um efeito mais preenchido, escuro e volumoso. Ideal para quem quer um olhar mais destacado e expressivo.',
    duracao: 'Dura de 15 a 21 dias.',
  },
  'volume brasileiro': {
    foto: '/imagens/trabalhos/volume-brasileiro.jpg',
    texto: 'Técnica feita com fios Y, que têm duas fibras em um único fio, para um efeito delicado, natural e levemente volumoso. Ideal para quem quer cílios definidos e preenchidos, sem perder a leveza.',
    duracao: 'Dura de 15 a 21 dias.',
  },
  'volume rimel': {
    foto: '/imagens/trabalhos/volume-rimel.jpg',
    texto: 'Técnica feita com spikes, para um efeito mais volumoso, preenchido e definido, com fios destacados que lembram o acabamento do rímel. Ideal para quem quer cílios mais encorpados e um olhar marcante.',
    duracao: 'Dura de 15 a 21 dias.',
  },
  'manutencao de cilios': {
    foto: '/imagens/trabalhos/manutencao-depois.jpg',
    texto: 'As extensões permitem de 4 a 5 manutenções. Para fazer a manutenção, você precisa voltar com pelo menos 50% dos fios em cada olho; abaixo disso, é cobrado o valor de uma nova aplicação. Não é feita manutenção de trabalho de outra profissional: nesse caso, é cobrada a remoção.',
  },
  'brow lamination': {
    foto: '/imagens/trabalhos/brow-lamination.jpg',
    texto: 'Técnica que alinha e deixa os fios naturais mais maleáveis, para penteá-los e direcioná-los para cima. Deixa as sobrancelhas mais levantadas, alinhadas e com aspecto volumoso.',
  },
  // Texto escrito por nós a pedido; a Giovanna ainda vai revisar.
  'manutencao brow lamination': {
    foto: '/imagens/trabalhos/brow-lamination.jpg',
    texto: 'Reaplicação da brow lamination para manter os fios alinhados e levantados. Indicada quando o efeito começa a sair e os fios voltam ao formato natural.',
  },
  'design de sobrancelhas': {
    texto: 'Procedimento que valoriza o formato natural das sobrancelhas, respeitando o desenho do rosto, para um resultado harmonioso e bem definido.',
  },
  'design de sobrancelhas com henna': {
    texto: 'Além do design personalizado, a henna preenche visualmente as falhas e destaca o formato das sobrancelhas, com um efeito mais marcado e definido.',
  },
};

const MAIS = html`<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>`;

const ehCilios = (nome) => /c[íi]lios|volume|rímel|rimel/i.test(nome);

const ICONE = {
  cilios: html`<svg viewBox="0 0 24 24"><path d="M3 13c3-4 15-4 18 0"/><path d="M6 11.5 5 9M9.5 10.4 9 7.6M14.5 10.4 15 7.6M18 11.5l1-2.5"/></svg>`,
  sobrancelha: html`<svg viewBox="0 0 24 24"><path d="M3 14c4-5 11-6 18-3"/><path d="M3 14c4-3 11-4 18-3"/></svg>`,
};

function grupo(titulo, icone, lista) {
  if (!lista.length) return '';
  return html`
    <div class="ap-grupo revelar">
      <h3><i>${icone}</i>${titulo}</h3>
      ${lista.map(s => {
        const d = DESCRICOES[chave(s.nome)];
        if (!d) return html`
          <div class="ap-servico">
            <div><span>${s.nome}</span><small>${duracao(s.duracao_min)}</small></div>
            <b>${s.preco_str}</b>
          </div>`;
        return html`
          <details class="ap-servico-mais">
            <summary>
              <div><span>${s.nome}</span><small>${duracao(s.duracao_min)}</small></div>
              <b>${s.preco_str}</b>
              <i class="ap-mais">${MAIS}</i>
            </summary>
            <div class="ap-descricao">
              ${d.foto && html`<img src="${d.foto}" alt="" width="360" height="360" loading="lazy">`}
              <div>
                <p>${d.texto}</p>
                ${d.duracao && html`<p class="ap-duracao">${d.duracao}</p>`}
              </div>
            </div>
          </details>`;
      })}
    </div>`;
}

function preencher(cfg) {
  const servicos = (cfg.servicos ?? []).filter(s => !s.nome.includes(' + '));

  // Serviços e preços
  if (servicos.length) {
    pintar(um('[data-ap-servicos]'), html`
      ${grupo('Cílios', ICONE.cilios, servicos.filter(s => ehCilios(s.nome)))}
      ${grupo('Sobrancelhas', ICONE.sobrancelha, servicos.filter(s => !ehCilios(s.nome)))}`);
  } else {
    um('[data-ap-servicos-secao]').classList.add('oculto');
  }

  // Faixa de números
  um('[data-ap-qtd]').textContent = servicos.length || '—';
  const precos = servicos.map(s => valor(s.preco_str)).filter(v => v !== null);
  um('[data-ap-preco]').textContent = precos.length ? reais(Math.min(...precos)) : '—';
  const h = horarioResumido(cfg.semana ?? []);
  if (h.length) {
    // "08h às 16h" vira "8h às 16h"
    const curto = (f) => f.replace(/\b0(\d)h/g, '$1h');
    um('[data-ap-dias]').textContent = `${h[0].dias} ${curto(h[0].faixa)}`;
    um('[data-ap-horas]').textContent = h.slice(1).map(g => `${g.dias} ${curto(g.faixa)}`).join(' · ');
    um('[data-ap-quando]').textContent = 'Atendimento ' + h.map(g => `${g.dias}, ${g.faixa}`).join(' · ') + '.';
  }

  // Região e contatos
  const { regiao, instagram } = cfg.contato ?? {};
  if (regiao) {
    const li = um('[data-ap-regiao]');
    li.textContent = regiao;
    li.classList.remove('oculto');
  }
  const zap = String(cfg.whatsappProfissional ?? '').replace(/\D/g, '');
  if (zap) {
    const a = um('[data-ap-zap]');
    a.href = `https://wa.me/${zap}`;
    a.classList.remove('oculto');
  }
  const insta = String(instagram ?? '').replace(/^@/, '').replace(/^https?:\/\/(www\.)?instagram\.com\//, '').replace(/\/$/, '');
  if (insta) {
    const a = um('[data-ap-insta]');
    a.href = `https://instagram.com/${encodeURIComponent(insta)}`;
    a.classList.remove('oculto');
  }
  observar();
}

// ── Aparecer ao rolar ──
let observador;
function observar() {
  if (!('IntersectionObserver' in window)) {
    $$('.revelar').forEach(el => el.classList.add('visivel'));
    return;
  }
  observador ??= new IntersectionObserver((itens) => {
    for (const i of itens) {
      if (!i.isIntersecting) continue;
      i.target.classList.add('visivel');
      observador.unobserve(i.target);
    }
  }, { rootMargin: '0px 0px -8% 0px' });
  $$('.revelar:not(.visivel)').forEach(el => observador.observe(el));
}

// ── Rolagem suave: seta, "Ver trabalhos" e "Agendar" (volta ao login) ──
const suave = !matchMedia('(prefers-reduced-motion: reduce)').matches;
document.addEventListener('click', (e) => {
  const link = e.target.closest('a[href^="#"]');
  if (!link) return;
  const alvo = document.querySelector(link.getAttribute('href'));
  if (!alvo) return;
  e.preventDefault();
  alvo.scrollIntoView({ behavior: suave ? 'smooth' : 'auto', block: 'start' });
  if (link.hasAttribute('data-ir-login')) {
    // Depois de subir, o cursor já fica no email
    setTimeout(() => document.getElementById('loginEmail')?.focus({ preventScroll: true }), suave ? 700 : 0);
  }
});

// A seta some assim que a pessoa começa a rolar
const seta = um('[data-conheca]');
let digitando = false;
const atualizarSeta = () => seta?.classList.toggle('sumiu', digitando || scrollY > 80);
addEventListener('scroll', atualizarSeta, { passive: true });
// No celular o teclado sobe e o aviso ficaria por cima do campo
document.addEventListener('focusin', (e) => { digitando = e.target.matches('input'); atualizarSeta(); });
document.addEventListener('focusout', () => { digitando = false; atualizarSeta(); });

// ── Foto ampliada ──
const dialogo = document.getElementById('fotoAmpliada');
const fotos = [...$$('.ap-galeria [data-foto] img')];
let atual = 0;
function mostrarFoto(i) {
  atual = (i + fotos.length) % fotos.length;
  const img = dialogo.querySelector('img');
  img.src = fotos[atual].src;
  img.alt = fotos[atual].alt;
  dialogo.querySelector('.ap-amp-legenda').textContent =
    fotos[atual].parentElement.querySelector('.ap-legenda')?.textContent ?? '';
}
um('.ap-galeria')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-foto]');
  if (!b) return;
  mostrarFoto(Number(b.dataset.foto) - 1);
  dialogo.showModal();
});
dialogo?.addEventListener('click', (e) => {
  const acao = e.target.closest('[data-amp]')?.dataset.amp;
  if (acao === 'fechar' || e.target === dialogo) return dialogo.close();
  if (acao) mostrarFoto(atual + Number(acao));
});
dialogo?.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowRight') mostrarFoto(atual + 1);
  if (e.key === 'ArrowLeft') mostrarFoto(atual - 1);
});

observar();
config().then(preencher).catch(() => observar());
