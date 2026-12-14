// Tema claro ou escuro. Este script vai no <head>, sem defer, para pôr
// o tema antes de a página aparecer: assim ela não pisca escura
// antes de ficar clara.
//
// A escolha fica guardada neste aparelho (localStorage), separada por
// área: a cliente escolhe a das telas dela (padrão escuro), e o
// gerenciador tem a dele (padrão claro).
//
// Qualquer botão com data-trocar-tema alterna o tema. Qualquer elemento
// com data-tema-escolha="claro" ou "escuro" escolhe aquele tema, e ganha
// aria-pressed conforme o tema atual.
(function () {
  var gerenciador = location.pathname.indexOf('/gerenciador') === 0;
  var CHAVE  = gerenciador ? 'gilash_tema_gerenciador' : 'gilash_tema';
  var PADRAO = gerenciador ? 'claro' : 'escuro';
  var raiz = document.documentElement;

  function lido() {
    try {
      var t = localStorage.getItem(CHAVE);
      return t === 'claro' || t === 'escuro' ? t : PADRAO;
    } catch (e) { return PADRAO; }
  }

  var SOL = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  var LUA = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>';

  function pintarBotoes(tema) {
    var outro = tema === 'claro' ? 'escuro' : 'claro';
    document.querySelectorAll('[data-trocar-tema]').forEach(function (b) {
      // Mostra o tema para onde vai: no escuro, o sol.
      b.innerHTML = outro === 'claro' ? SOL : LUA;
      b.setAttribute('aria-label', 'Mudar para o tema ' + outro);
      b.title = 'Tema ' + outro;
    });
    document.querySelectorAll('[data-tema-escolha]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-tema-escolha') === tema));
    });
  }

  function aplicar(tema) {
    if (tema === 'claro') raiz.setAttribute('data-tema', 'claro');
    else raiz.removeAttribute('data-tema');
    var cor = document.querySelector('meta[name="theme-color"]');
    if (cor) cor.setAttribute('content', tema === 'claro' ? '#F5EEE4' : '#0a0a0a');
    pintarBotoes(tema);
  }

  function escolher(tema) {
    try { localStorage.setItem(CHAVE, tema); } catch (e) {}
    aplicar(tema);
  }

  aplicar(lido());

  document.addEventListener('DOMContentLoaded', function () { pintarBotoes(lido()); });
  document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest('[data-trocar-tema], [data-tema-escolha]');
    if (!t) return;
    var escolha = t.getAttribute('data-tema-escolha');
    escolher(escolha || (lido() === 'claro' ? 'escuro' : 'claro'));
  });
})();
