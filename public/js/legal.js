// Páginas de Privacidade e Regras: preenche o canal de contato com o
// WhatsApp e o Instagram de Ajustes, para não ficar número cravado no HTML.
import { config } from './auth.js';
import { html, pintar } from './ui.js';

config().then((cfg) => {
  const zap = String(cfg.whatsappProfissional ?? '').replace(/\D/g, '');
  const insta = String(cfg.contato?.instagram ?? '').replace(/^@/, '');
  if (!zap && !insta) return;
  pintar(document.querySelector('[data-legal-canais]'), html`
    ${zap && html`<a href="https://wa.me/${zap}" target="_blank" rel="noopener">WhatsApp</a>`}
    ${zap && insta && ' · '}
    ${insta && html`<a href="https://instagram.com/${insta}" target="_blank" rel="noopener">Instagram @${insta}</a>`}`);
}).catch(() => {});
