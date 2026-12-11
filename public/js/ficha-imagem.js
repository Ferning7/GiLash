// ── Ficha em imagem ──
// Desenha a ficha preenchida num cartão (PNG 1080×1350) para a cliente
// mandar no WhatsApp. Tudo acontece no navegador: a imagem não passa
// pelo servidor.
//
// Tudo aqui é síncrono de propósito. O compartilhar do celular só abre
// logo depois de um toque; se o código esperar algo (fonte, toBlob), o
// iPhone recusa. Por isso as fontes são carregadas antes (carregarFontes).

const L = 1080, A = 1350, M = 96;

const COR = {
  fundo:  '#0b0b0b',
  cartao: '#151012',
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
 * @param d { nome, servico, quando, jaFez, alergia, qual, sinal, hoje }
 * @returns HTMLCanvasElement
 */
export function desenharFicha(d) {
  const c = document.createElement('canvas');
  c.width = L; c.height = A;
  const ctx = c.getContext('2d');

  // Fundo com brilho vinho no topo
  ctx.fillStyle = COR.fundo;
  ctx.fillRect(0, 0, L, A);
  const brilho = ctx.createRadialGradient(L / 2, -120, 40, L / 2, -120, 760);
  brilho.addColorStop(0, 'rgba(139,0,0,.55)');
  brilho.addColorStop(1, 'rgba(139,0,0,0)');
  ctx.fillStyle = brilho;
  ctx.fillRect(0, 0, L, A);

  // Moldura fina
  ctx.strokeStyle = 'rgba(212,90,90,.35)';
  ctx.lineWidth = 2;
  arredondado(ctx, 36, 36, L - 72, A - 72, 36);
  ctx.stroke();

  // Marca
  ctx.textAlign = 'center';
  ctx.fillStyle = COR.texto;
  ctx.font = '104px "Great Vibes", cursive';
  ctx.fillText('Giovanna Lash', L / 2, 190);
  ctx.font = FONTE(600, 26);
  ctx.fillStyle = COR.rosa;
  ctx.fillText('F I C H A   D E   A N A M N E S E', L / 2, 250);

  // Cartão do horário
  let y = 300;
  const alturaServ = (() => { ctx.font = FONTE(600, 40); return quebrar(ctx, d.servico, L - 2 * M - 80).length; })();
  const hCartao = 150 + alturaServ * 50;
  ctx.fillStyle = COR.cartao;
  arredondado(ctx, M, y, L - 2 * M, hCartao, 28);
  ctx.fill();
  ctx.fillStyle = COR.vinho;
  arredondado(ctx, M, y, 10, hCartao, 5);
  ctx.fill();

  let yc = escrever(ctx, d.nome, M + 44, y + 64, { fonte: FONTE(400, 30), cor: COR.suave, altura: 40, largura: L - 2 * M - 80 });
  yc = escrever(ctx, d.servico, M + 44, yc + 12, { fonte: FONTE(600, 40), altura: 50, largura: L - 2 * M - 80 });
  escrever(ctx, d.quando, M + 44, yc + 8, { fonte: FONTE(400, 32), cor: COR.rosa, altura: 40, largura: L - 2 * M - 80 });
  y += hCartao + 70;

  // Perguntas
  const pergunta = (p, r) => {
    y = escrever(ctx, p, M, y, { fonte: FONTE(400, 30), cor: COR.suave, altura: 42 });
    y = escrever(ctx, r, M, y + 10, { fonte: FONTE(600, 38), altura: 48 });
    y += 26;
    ctx.strokeStyle = COR.linha; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(M, y); ctx.lineTo(L - M, y); ctx.stroke();
    y += 56;
  };
  pergunta('Já fez extensão de cílios antes?', d.jaFez);
  pergunta('Tem alergia a cola, esmalte ou maquiagem dos olhos?',
           d.alergia === 'Sim' && d.qual ? `Sim: ${d.qual}` : d.alergia);

  // Declaração
  ctx.fillStyle = COR.vinho;
  arredondado(ctx, M, y - 30, 36, 36, 8); ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(M + 9, y - 12); ctx.lineTo(M + 16, y - 5); ctx.lineTo(M + 28, y - 21); ctx.stroke();
  y = escrever(ctx, 'Declaro que as informações acima são verdadeiras.', M + 56, y,
               { fonte: FONTE(400, 30), altura: 42, largura: L - 2 * M - 56 });

  // Rodapé: sinal e data
  ctx.textAlign = 'center';
  ctx.font = FONTE(600, 30);
  ctx.fillStyle = COR.dourado;
  ctx.fillText(d.sinal, L / 2, A - 150);
  ctx.font = FONTE(400, 24);
  ctx.fillStyle = COR.suave;
  ctx.fillText(`Preenchida em ${d.hoje}`, L / 2, A - 100);

  return c;
}

/** Canvas → File, sem esperar (toBlob é assíncrono). */
export function paraArquivo(canvas, nome) {
  const [, b64] = canvas.toDataURL('image/png').split(',');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], nome, { type: 'image/png' });
}
