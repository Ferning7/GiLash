// ════════════════════════════════════════════════════════════════════
// Testa o template html`` de public/js/ui.js.
//
//   node backend/tests/html.test.mjs
//
// O caso que motiva estes testes é o ESCAPE DUPLO: template aninhado
// devolve HTML pronto, e escapá-lo de novo transforma a marcação em
// texto na tela e vira "&amp;amp;" em nome com "&". O detalhe cruel é
// que isso NÃO aparece em nome comum — "Matheus Fernandes" passa
// idêntico. Só quebra em nome com &, aspas ou apóstrofo.
//
// Por isso os nomes daqui são adversariais de propósito.
// ════════════════════════════════════════════════════════════════════

import { readFileSync } from 'fs';

// ui.js importa auth.js, que usa fetch/localStorage. Extrai só o trecho
// do template para exercitá-lo fora do navegador.
const fonte = readFileSync(new URL('../../public/js/ui.js', import.meta.url), 'utf8');
const inicio = fonte.indexOf('export function esc(');
const fim = fonte.indexOf('// ── Toast');
const trecho = fonte.slice(inicio, fim).replaceAll('export ', '');

const { esc, html, pintar, confiavel } =
  await import(`data:text/javascript,${encodeURIComponent(trecho + '\nexport { esc, html, pintar, confiavel };')}`);

let pass = 0, fail = 0;
const ok = (c, l, e = '') => { c ? (pass++, console.log(`  ✓ ${l}`)) : (fail++, console.log(`  ✗ ${l}${e ? '  → ' + e : ''}`)); };

// Nomes que quebram implementação ingênua
const ADVERSARIOS = [
  { rot: 'e comercial',  v: 'Ana & Pedro' },
  { rot: 'aspas',        v: 'João "Da Barba"' },
  { rot: 'apóstrofo',    v: "D'Ávila" },
  { rot: 'tag',          v: '<b>Negrito</b>' },
  { rot: 'script',       v: '<img src=x onerror="alert(1)">' },
  { rot: 'tudo junto',   v: `<a href="x" onclick='y'>& fim</a>` },
];

// ════════════════════════════════════════════════════════════
console.log('▶ Escapa o que é texto');
for (const a of ADVERSARIOS) {
  const saida = String(html`<div>${a.v}</div>`);
  const temTagCrua = /<(b|img|a|script)\b/i.test(saida.replace(/^<div>|<\/div>$/g, ''));
  ok(!temTagCrua, `${a.rot}: não deixa passar tag`, saida.slice(0, 60));
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ NÃO escapa duas vezes (o bug que motivou tudo)');
{
  const clientes = ADVERSARIOS.map(a => ({ nome: a.v }));

  const aninhado = String(html`<div class="lista">${
    clientes.map(c => html`<div class="item">${c.nome}</div>`)
  }</div>`);

  ok(!aninhado.includes('&amp;amp;'), 'sem &amp;amp; (marca de escape duplo)',
     aninhado.match(/&amp;amp;\S*/)?.[0]);
  ok(!aninhado.includes('&amp;quot;'), 'sem &amp;quot;');
  ok(!aninhado.includes('&lt;div'), 'a marcação interna NÃO virou texto',
     aninhado.slice(0, 70));
  ok((aninhado.match(/<div class="item">/g) ?? []).length === clientes.length,
     `os ${clientes.length} <div> internos renderizaram como HTML`);

  // Comparação byte a byte com o esc() manual, que é o comportamento atual
  const manual = `<div class="lista">${
    clientes.map(c => `<div class="item">${esc(c.nome)}</div>`).join('')
  }</div>`;
  ok(aninhado === manual, 'saída idêntica à do esc() manual — refatorar não muda o HTML',
     aninhado === manual ? '' : `\n      novo:    ${aninhado.slice(0, 80)}\n      antigo:  ${manual.slice(0, 80)}`);
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ Aninhamento em três níveis');
{
  const saida = String(html`<ul>${
    [{ nome: 'A & B', itens: ['x"1', "y'2"] }].map(g => html`
      <li>${g.nome}<ol>${g.itens.map(i => html`<li>${i}</li>`)}</ol></li>`)
  }</ul>`);

  ok(!saida.includes('&amp;amp;') && !saida.includes('&amp;quot;'),
     'nenhum escape duplo em três níveis', saida.slice(0, 80));
  ok(saida.includes('A &amp; B'), 'o & do nome escapado exatamente uma vez');
  ok((saida.match(/<li>/g) ?? []).length === 3, 'os três <li> renderizaram');
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ Valores que aparecem em condicional');
{
  ok(String(html`a${null}b`) === 'ab', 'null vira vazio');
  ok(String(html`a${undefined}b`) === 'ab', 'undefined vira vazio');
  ok(String(html`a${false}b`) === 'ab', 'false vira vazio (padrão de cond && html``)');
  ok(String(html`a${0}b`) === 'a0b', 'zero NÃO desaparece');
  ok(String(html`a${''}b`) === 'ab', 'string vazia vira vazio');

  const cond = (mostrar) => String(html`<p>${mostrar && html`<b>oi</b>`}</p>`);
  ok(cond(true) === '<p><b>oi</b></p>', 'condicional verdadeira renderiza a tag');
  ok(cond(false) === '<p></p>', 'condicional falsa não imprime "false"');
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ Atributo com valor de pessoa');
{
  // aspas no valor não podem escapar do atributo e criar outro
  const s = String(html`<button data-zap="${`" onclick="roubar()`}">x</button>`);
  ok(!/onclick=/i.test(s.replace(/data-zap="[^"]*"/, '')),
     'aspas no valor não conseguem abrir atributo novo', s.slice(0, 90));
}

// ════════════════════════════════════════════════════════════
console.log('\n▶ confiavel() é a única porta de saída');
{
  const s = String(html`<div>${confiavel('<b>markup do próprio código</b>')}</div>`);
  ok(s === '<div><b>markup do próprio código</b></div>', 'confiavel() passa HTML sem escapar');
  ok(String(html`<div>${'<b>de fora</b>'}</div>`).includes('&lt;b&gt;'),
     'e string comum continua escapada');
}

console.log(`\n${'═'.repeat(54)}`);
console.log(fail === 0 ? `✅ ${pass} testes passaram` : `❌ ${pass} passaram, ${fail} FALHARAM`);
process.exit(fail === 0 ? 0 : 1);
