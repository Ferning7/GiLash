// Envia os segredos do .dev.vars para o Cloudflare Worker.
//
//   npm run segredos
//
// Existe por um motivo específico: `wrangler secret put` pede o valor num
// prompt que não mostra o que você cola e não repete o nome da variável.
// É fácil colar a service_role no lugar da anon — e essa troca vaza, para
// o navegador de todo cliente, uma chave que ignora o RLS inteiro.
//
// Aqui o valor vem do arquivo, e cada chave é conferida pelo campo `role`
// do próprio JWT antes de subir. Errar deixa de ser possível.

import { readFileSync } from 'fs';
import { spawn } from 'child_process';

const OBRIGATORIOS = {
  SUPABASE_URL:         { tipo: 'url' },
  SUPABASE_SERVICE_KEY: { tipo: 'jwt', role: 'service_role' },
  SUPABASE_ANON_KEY:    { tipo: 'jwt', role: 'anon' },
};

const OPCIONAIS = {
  BREVO_API_KEY: { tipo: 'texto' },
  PROFISSIONAL_EMAIL:  { tipo: 'texto' },
  // Alertas para quem cuida do sistema (backend/lib/alerta.js)
  TELEGRAM_TOKEN:   { tipo: 'texto' },
  TELEGRAM_CHAT_ID: { tipo: 'texto' },
  TELEGRAM_CHAT_ID_GIOVANNA: { tipo: 'texto' },
  ALERTA_EMAIL:     { tipo: 'texto' },
};

// ── Lê o .dev.vars ──
let vars;
try {
  vars = Object.fromEntries(
    readFileSync('.dev.vars', 'utf8')
      .split(/\r?\n/)
      .filter(l => l.includes('=') && !l.trimStart().startsWith('#'))
      .map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
  );
} catch {
  console.error('✗ Não encontrei o .dev.vars na raiz do projeto.');
  process.exit(1);
}

/**
 * Diz que tipo de chave é, sem imprimir a chave.
 *
 * O Supabase tem dois formatos. O novo se identifica pelo prefixo:
 * sb_publishable_… vale como a anon, sb_secret_… como a service_role.
 * O antigo (JWT) diz o papel no campo `role` — e sai de cena em 2027.
 */
function papelDoJwt(chave) {
  if (chave.startsWith('sb_publishable_')) return 'anon';
  if (chave.startsWith('sb_secret_'))      return 'service_role';
  try {
    return JSON.parse(Buffer.from(chave.split('.')[1], 'base64').toString()).role ?? null;
  } catch {
    return null;
  }
}

// ── Confere tudo ANTES de enviar qualquer coisa ──
const paraEnviar = [];
const problemas = [];

for (const [nome, regra] of Object.entries({ ...OBRIGATORIOS, ...OPCIONAIS })) {
  const valor = vars[nome];
  const opcional = nome in OPCIONAIS;

  if (!valor || valor === 'PREENCHER') {
    if (!opcional) problemas.push(`${nome}: vazio no .dev.vars`);
    else console.log(`  ⊘ ${nome.padEnd(22)} vazio — pulando (opcional)`);
    continue;
  }

  if (regra.tipo === 'url' && !/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(valor)) {
    problemas.push(`${nome}: não parece a Project URL do Supabase`);
    continue;
  }

  if (regra.tipo === 'jwt') {
    const papel = papelDoJwt(valor);
    if (papel !== regra.role) {
      problemas.push(
        `${nome}: esperava uma chave "${regra.role}", mas essa é "${papel ?? 'ilegível'}"`
        + (papel === 'service_role'
            ? '\n      ⚠️  ATENÇÃO: a service_role NÃO pode ir para a anon — ela ignora o RLS e vazaria para o navegador.'
            : '')
      );
      continue;
    }
    console.log(`  ✓ ${nome.padEnd(22)} confere (role: ${papel})`);
  } else {
    console.log(`  ✓ ${nome.padEnd(22)} ok`);
  }

  paraEnviar.push(nome);
}

if (problemas.length) {
  console.error('\n✗ Nada foi enviado. Corrija o .dev.vars:\n');
  problemas.forEach(p => console.error('  • ' + p));
  process.exit(1);
}

// ── Envia ──
for (const nome of paraEnviar) {
  await new Promise((resolve, reject) => {
    // shell: true é necessário no Windows — desde o Node 20.12 não se
    // executa um .cmd (npx.cmd) diretamente, e sem isso dá EINVAL.
    // O comando vai como string única para não cair no aviso de
    // argumentos não escapados; `nome` vem da lista fixa acima, nunca
    // de entrada externa.
    const p = spawn(`npx wrangler secret put ${nome}`, {
      stdio: ['pipe', 'inherit', 'inherit'],
      shell: true,
    });
    p.stdin.write(vars[nome]);
    p.stdin.end();
    p.on('close', c => (c === 0 ? resolve() : reject(new Error(`${nome}: wrangler saiu com código ${c}`))));
  }).catch(e => { console.error('✗ ' + e.message); process.exit(1); });
}

console.log(`\n✅ ${paraEnviar.length} segredo(s) enviado(s). Agora: npm run deploy`);
