// ── Ficha em imagem ──
// Desenha a ficha preenchida num cartão (PNG de 1080 de largura, altura
// conforme as respostas) para a cliente
// mandar no WhatsApp. Tudo acontece no navegador: a imagem não passa
// pelo servidor.
//
// Tudo aqui é síncrono de propósito. O compartilhar do celular só abre
// logo depois de um toque; se o código esperar algo (fonte, toBlob), o
// iPhone recusa. Por isso as fontes são carregadas antes (carregarFontes).

const L = 1080, M = 84;

const COR = {
  fundo:  '#0b0b0b',
  cartao: '#151516',
  linha:  'rgba(255,255,255,.10)',
  vinho:  '#8B0000',
  rosa:   '#d45a5a',
  texto:  '#f4eeee',
  suave:  'rgba(244,238,238,.62)',
  dourado:'#f0c46a',
};

const FONTE = (peso, tam) => `${peso} ${tam}px Montserrat, system-ui, sans-serif`;

export function carregarFontes() {
  return Promise.all([
    document.fonts.load('400 40px Montserrat'),
    document.fonts.load('600 40px Montserrat'),
    document.fonts.load('80px "Great Vibes"'),
  ]).catch(() => {});
}

/** Quebra o texto em linhas que caibam em `largura`. */
function quebrar(ctx, texto, largura) {
  const linhas = [];
  let atual = '';
  for (const palavra of String(texto).split(/\s+/)) {
    const teste = atual ? `${atual} ${palavra}` : palavra;
    if (ctx.measureText(teste).width > largura && atual) { linhas.push(atual); atual = palavra; }
    else atual = teste;
  }
  if (atual) linhas.push(atual);
  return linhas;
}

function escrever(ctx, texto, x, y, { fonte, cor = COR.texto, largura = L - 2 * M, altura, alinhar = 'left' }) {
  ctx.font = fonte;
  ctx.fillStyle = cor;
  ctx.textAlign = alinhar;
  const linhas = quebrar(ctx, texto, largura);
  linhas.forEach((l, i) => ctx.fillText(l, x, y + i * altura));
  return y + linhas.length * altura;
}

function arredondado(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/**
 * @param d { nome, servico, quando, respostas: [{texto, resposta, sim}],
 *            assinatura, sinal, hoje }
 * @returns HTMLCanvasElement
 */
export function desenharFicha(d) {
  // Desenha numa tela alta e depois corta no tamanho que o conteúdo usou
  const c = document.createElement('canvas');
  c.width = L; c.height = 5000;
  const ctx = c.getContext('2d');
  ctx.fillStyle = COR.fundo;
  ctx.fillRect(0, 0, L, c.height);

  // Marca
  ctx.textAlign = 'center';
  ctx.fillStyle = COR.texto;
  ctx.font = '104px "Great Vibes", cursive';
  ctx.fillText('Giovanna Lash', L / 2, 180);
  ctx.font = FONTE(600, 24);
  ctx.fillStyle = COR.rosa;
  ctx.fillText('F I C H A   D E   A N A M N E S E', L / 2, 236);
  ctx.font = FONTE(400, 22);
  ctx.fillStyle = COR.suave;
  ctx.fillText('Giovanna Torres · Cílios & Sobrancelhas', L / 2, 274);
  // Filete vinho curto sob o cabeçalho (sem brilho nem degradê)
  ctx.fillStyle = COR.vinho;
  ctx.fillRect(L / 2 - 40, 296, 80, 3);

  // Cartão do horário
  let y = 336;
  const larg = L - 2 * M - 80;
  ctx.font = FONTE(600, 38);
  const hCartao = 150 + quebrar(ctx, d.servico, larg).length * 48;
  ctx.fillStyle = COR.cartao;
  arredondado(ctx, M, y, L - 2 * M, hCartao, 28); ctx.fill();
  ctx.fillStyle = COR.vinho;
  arredondado(ctx, M, y, 10, hCartao, 5); ctx.fill();
  let yc = escrever(ctx, d.nome, M + 44, y + 62, { fonte: FONTE(400, 28), cor: COR.suave, altura: 38, largura: larg });
  yc = escrever(ctx, d.servico, M + 44, yc + 10, { fonte: FONTE(600, 38), altura: 48, largura: larg });
  escrever(ctx, d.quando, M + 44, yc + 6, { fonte: FONTE(400, 30), cor: COR.rosa, altura: 38, largura: larg });
  y += hCartao + 64;

  // Título da seção
  const secao = (titulo) => {
    ctx.textAlign = 'left';
    ctx.font = FONTE(600, 22);
    ctx.fillStyle = COR.rosa;
    ctx.fillText(titulo.toUpperCase().split('').join(' '), M, y);
    y += 52;
  };

  // Perguntas: o "Sim" sai em dourado, para chamar a atenção
  secao('Histórico de saúde');
  d.respostas.forEach((r, i) => {
    y = escrever(ctx, `${i + 1}. ${r.texto}`, M, y, { fonte: FONTE(400, 26), cor: COR.suave, altura: 36 });
    y = escrever(ctx, r.resposta, M, y + 8, { fonte: FONTE(600, 32), cor: r.sim ? COR.dourado : COR.texto, altura: 42 });
    y += 18;
    ctx.strokeStyle = COR.linha; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(M, y); ctx.lineTo(L - M, y); ctx.stroke();
    y += 46;
  });

  // Declaração
  y += 10;
  secao('Declaração de responsabilidade');
  ctx.fillStyle = COR.vinho;
  arredondado(ctx, M, y - 30, 36, 36, 8); ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(M + 9, y - 12); ctx.lineTo(M + 16, y - 5); ctx.lineTo(M + 28, y - 21); ctx.stroke();
  y = escrever(ctx, 'Declaro que as informações são verdadeiras e completas e concordo com a declaração de responsabilidade da ficha.',
               M + 56, y, { fonte: FONTE(400, 26), altura: 36, largura: L - 2 * M - 56 });

  // Assinatura
  y += 70;
  ctx.textAlign = 'center';
  ctx.font = '64px "Great Vibes", cursive';
  ctx.fillStyle = COR.texto;
  ctx.fillText(d.assinatura, L / 2, y, L - 2 * M);
  y += 22;
  ctx.strokeStyle = 'rgba(244,238,238,.35)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(M + 120, y); ctx.lineTo(L - M - 120, y); ctx.stroke();
  y += 40;
  ctx.font = FONTE(400, 22);
  ctx.fillStyle = COR.suave;
  ctx.fillText(`Assinatura da cliente · ${d.hoje}`, L / 2, y);

  // Sinal
  y += 80;
  ctx.font = FONTE(600, 28);
  ctx.fillStyle = COR.dourado;
  ctx.fillText(d.sinal, L / 2, y);
  y += 70;

  // Corta e põe a moldura
  const fim = document.createElement('canvas');
  fim.width = L; fim.height = Math.ceil(y);
  const f = fim.getContext('2d');
  f.drawImage(c, 0, 0);
  f.strokeStyle = 'rgba(255,255,255,.10)';
  f.lineWidth = 2;
  arredondado(f, 30, 30, L - 60, fim.height - 60, 36);
  f.stroke();
  return fim;
}

/** Canvas → File, sem esperar (toBlob é assíncrono). */
export function paraArquivo(canvas, nome) {
  const [, b64] = canvas.toDataURL('image/png').split(',');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], nome, { type: 'image/png' });
}
