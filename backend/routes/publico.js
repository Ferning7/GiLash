import { Hono } from 'hono';
import { db } from '../lib/db.js';
import { responderErro } from '../lib/erros.js';

const app = new Hono();

const DATA_ISO = /^\d{4}-\d{2}-\d{2}$/;

// ── GET /api/config ──
// Serviços, horário padrão e o WhatsApp da Giovanna Lash. O site carrega
// isto uma vez; nenhuma dessas informações fica escrita no frontend.
app.get('/config', async (c) => {
  const sb = db(c.env);

  const [servicos, semana, config, contato, regiao] = await Promise.all([
    sb.from('servicos')
      .select('nome, preco_str, duracao_min, categoria')
      .eq('ativo', true)
      .order('ordem'),
    sb.from('horario_semana').select('dow, aberto, abre, fecha').order('dow'),
    sb.from('agenda_config').select('slot_min, dias_futuros_max, max_ativos, whatsapp_profissional')
      .eq('id', 1).maybeSingle(),

    // Contato numa consulta SEPARADA de propósito.
    //
    // Pedindo tudo junto, uma coluna ainda inexistente derruba o select
    // inteiro e a configuração toda cai para os padrões — foi o que
    // aconteceu ao publicar este trecho antes de rodar a migration 008:
    // whatsapp_profissional virou null e o botão de confirmação sumiu da
    // tela do cliente, sem erro nenhum aparente.
    //
    // Separado, o pior caso é o rodapé ficar sem Instagram.
    //
    // O endereço exato NÃO sai daqui: esta rota é aberta a qualquer um.
    // Ele vem de /api/agendamentos/contato, só com login.
    sb.from('agenda_config').select('instagram').eq('id', 1).maybeSingle(),

    // Região (migration 015), também separada pelo mesmo motivo.
    sb.from('agenda_config').select('regiao').eq('id', 1).maybeSingle(),
  ]);

  if (servicos.error) return responderErro(c, servicos.error, 'carregar os serviços');

  return c.json({
    servicos: servicos.data ?? [],
    semana:   semana.data ?? [],
    slotMin:          config.data?.slot_min ?? 30,
    diasFuturosMax:   config.data?.dias_futuros_max ?? 60,
    maxAtivos:        config.data?.max_ativos ?? 1,
    whatsappProfissional: config.data?.whatsapp_profissional ?? null,

    // Rodapé das telas do cliente
    contato: {
      instagram: contato.data?.instagram ?? null,
      regiao:    regiao.data?.regiao ?? null,
    },

    // A vitrine mora em outro Worker/domínio; o endereço vem daqui
    // para não ficar cravado no HTML da agenda.
    vitrineUrl: c.env.VITRINE_URL ?? null,

    // O login acontece direto contra o Supabase Auth. A anon key é
    // pública por design (o RLS é que protege) — servi-la daqui evita
    // ter chave escrita dentro do HTML.
    auth: {
      url:     c.env.SUPABASE_URL,
      anonKey: c.env.SUPABASE_ANON_KEY,
    },
  });
});

// ── GET /api/agenda/dia?data=YYYY-MM-DD&servico=... ──
// A fonte única da verdade. O navegador não calcula horário nenhum:
// desenha exatamente o que vier daqui.
app.get('/agenda/dia', async (c) => {
  const data    = c.req.query('data');
  const servico = c.req.query('servico') || null;

  if (!DATA_ISO.test(data ?? '')) {
    return c.json({ erro: 'Data inválida.' }, 400);
  }

  const { data: slots, error } = await db(c.env)
    .rpc('slots_do_dia', { p_data: data, p_servico: servico });

  if (error) return responderErro(c, error, 'carregar os horários');

  return c.json({
    data,
    aberto: (slots ?? []).length > 0,
    slots: (slots ?? []).map(s => ({
      hora:   String(s.hora).slice(0, 5),
      livre:  s.livre,
      motivo: s.motivo,
    })),
  });
});

// ── GET /api/agenda/mes?ano=2026&mes=9&servico=... ──
// Alimenta o calendário numa chamada só.
app.get('/agenda/mes', async (c) => {
  const ano = Number(c.req.query('ano'));
  const mes = Number(c.req.query('mes'));
  const servico = c.req.query('servico') || null;

  if (!Number.isInteger(ano) || ano < 2020 || ano > 2100 ||
      !Number.isInteger(mes) || mes < 1 || mes > 12) {
    return c.json({ erro: 'Mês inválido.' }, 400);
  }

  const { data, error } = await db(c.env)
    .rpc('resumo_do_mes', { p_ano: ano, p_mes: mes, p_servico: servico });

  if (error) return responderErro(c, error, 'carregar o calendário');

  return c.json({ dias: data ?? [] });
});

export default app;
