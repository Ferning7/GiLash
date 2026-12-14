// ── Descobre o TELEGRAM_CHAT_ID e manda uma mensagem de teste ──
//
// 1. Ponha TELEGRAM_TOKEN=... no .dev.vars (o token do @BotFather).
// 2. No Telegram, abra o seu robô e mande qualquer mensagem para ele.
// 3. Rode: node scripts/telegram-chat-id.mjs
//
// O token não é impresso em momento nenhum.

import { readFileSync } from 'node:fs';

const vars = Object.fromEntries(
  readFileSync('.dev.vars', 'utf8').split(/\r?\n/)
    .filter(l => l.includes('=') && !l.trimStart().startsWith('#'))
    .map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);

const token = vars.TELEGRAM_TOKEN;
if (!token) {
  console.error('✗ Falta TELEGRAM_TOKEN no .dev.vars.');
  process.exit(1);
}

const api = (metodo, corpo) => fetch(`https://api.telegram.org/bot${token}/${metodo}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(corpo ?? {}),
}).then(r => r.json());

const r = await api('getUpdates');
if (!r.ok) {
  console.error('✗ O Telegram recusou o token. Confira o TELEGRAM_TOKEN.');
  process.exit(1);
}

const chats = new Map();
for (const u of r.result ?? []) {
  const chat = (u.message ?? u.edited_message)?.chat;
  if (chat) chats.set(chat.id, chat.first_name ?? chat.title ?? '');
}

if (chats.size === 0) {
  console.error('✗ Nenhuma mensagem encontrada. Mande um "oi" para o robô no Telegram e rode de novo.');
  process.exit(1);
}

for (const [id, nome] of chats) {
  console.log(`✓ Chat encontrado: ${nome}  →  TELEGRAM_CHAT_ID=${id}`);
  const envio = await api('sendMessage', { chat_id: id, text: '✅ Alertas da Agenda Giovanna Lash ligados neste chat.' });
  console.log(envio.ok ? '  mensagem de teste entregue' : `  ✗ o Telegram não entregou: ${envio.description}`);
}
console.log('\nUma mensagem de teste foi enviada. Copie a linha TELEGRAM_CHAT_ID=... para o .dev.vars');
console.log('e rode: node scripts/enviar-segredos.mjs');
