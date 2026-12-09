// ── Helpers de data ──
// A agenda raciocina em horário de Brasília. O Worker roda em UTC,
// então toda conversão passa por Intl com timeZone explícito — não
// por subtração de 3 horas, que quebraria se o horário de verão voltar.

const TZ = 'America/Sao_Paulo';

/** Hoje em Brasília, formato YYYY-MM-DD. */
export function hojeBrasilia() {
  // 'en-CA' formata como YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
}

/** Uma data ISO deslocada em N dias. somarDias('2026-08-25', 1) → '2026-08-26' */
export function somarDias(iso, dias) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

export const amanhaBrasilia = () => somarDias(hojeBrasilia(), 1);

const DIAS  = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

/** '2026-04-22' → '22 Abr 2026' */
export function formatarData(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d} ${MESES[+m - 1]} ${y}`;
}

/** '2026-04-22' → 'quarta, 22 Abr' */
export function formatarDataLonga(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  const dow = new Date(`${iso}T12:00:00Z`).getUTCDay();
  return `${DIAS[dow]}, ${d} ${MESES[+m - 1]}`;
}

/** '14:00:00' → '14:00' */
export const hhmm = (t) => (t ? String(t).slice(0, 5) : '');
