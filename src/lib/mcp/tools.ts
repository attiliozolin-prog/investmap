/**
 * As ferramentas que o Claude enxerga. O acesso ao banco entra por
 * `FinanceRepo`, para as regras serem testadas sem Supabase.
 */
import type { FinancePaymentStatus, FinanceSection } from '../../types';
import { billDate, daysUntilDue, isUnpaid } from '../billDue';
import { notesToDB } from '../financeNotes';
import {
  ToolError, STATUS_LABEL, localDate, matchCategory, normalize,
  parseDate, parseMonth, parseValue, todayIn,
} from './rules';

export interface MonthRow {
  id: string;
  month: string;
  status: string | null;
}

export interface TxRow {
  id: string;
  month_id: string;
  type: string;
  section: FinanceSection;
  description: string;
  value: number | string;
  date: string;
  category: string | null;
  due_day: number | null;
  cpf_cnpj: string | null;
  payment_status: FinancePaymentStatus | null;
  card: string | null;
  notes: string | null;
}

export type NewTxRow = Omit<TxRow, 'id'>;

export interface FinanceRepo {
  months(): Promise<MonthRow[]>;
  categories(): Promise<string[]>;
  monthTransactions(monthId: string): Promise<TxRow[]>;
  /** Contas recorrentes (boleto) ainda não pagas, de todos os meses. */
  openBills(): Promise<TxRow[]>;
  transaction(id: string): Promise<TxRow | null>;
  insert(row: NewTxRow): Promise<TxRow>;
  /** Marca como pago só se ainda estiver em aberto. `null` se não mudou nada. */
  settle(id: string, fromStatus: FinancePaymentStatus, patch: Partial<NewTxRow>): Promise<TxRow | null>;
}

const SECTION_LABEL: Record<string, string> = {
  boleto: 'recorrente', extra: 'extra', cartao: 'compra no cartão', income: 'receita', assinatura: 'assinatura (antigo)',
};

function view(t: TxRow, month: string) {
  return {
    id: t.id,
    mes: month,
    tipo: t.type === 'income' ? 'receita' : 'despesa',
    secao: SECTION_LABEL[t.section] ?? t.section,
    descricao: t.description,
    valor: Number(t.value),
    data: t.date,
    ...(t.category ? { categoria: t.category } : {}),
    ...(t.due_day != null ? { dia_vencimento: t.due_day } : {}),
    ...(t.payment_status ? { status: STATUS_LABEL[t.payment_status] ?? t.payment_status } : {}),
    ...(t.card ? { cartao: t.card } : {}),
    ...(t.notes ? { observacao: t.notes } : {}),
  };
}

function requireMonth(months: MonthRow[], month: string): MonthRow {
  const found = months.find(m => m.month === month);
  if (found) return found;
  const existing = months.map(m => m.month).sort().slice(-6).join(', ');
  throw new ToolError(
    `O mês ${month} ainda não existe no InvestMap. Crie o mês pelo app (seta para o próximo mês), ` +
    `para as contas recorrentes serem copiadas. Meses mais recentes: ${existing || 'nenhum'}.`
  );
}

function requireOpen(month: MonthRow): void {
  if (month.status === 'closed') {
    throw new ToolError(`O mês ${month.month} está fechado. Reabra pelo app para alterar.`);
  }
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !value.trim()) throw new ToolError(`Informe "${field}".`);
  const t = value.trim();
  if (t.length > max) throw new ToolError(`"${field}" tem limite de ${max} caracteres.`);
  return t;
}

async function listarLancamentos(repo: FinanceRepo, args: Record<string, unknown>, now: Date) {
  const month = requireMonth(await repo.months(), parseMonth(args.mes) ?? todayIn(now).slice(0, 7));
  let rows = await repo.monthTransactions(month.id);
  if (typeof args.busca === 'string' && args.busca.trim()) {
    const q = normalize(args.busca);
    rows = rows.filter(t => normalize(t.description).includes(q) || normalize(t.category ?? '').includes(q));
  }
  return {
    mes: month.month,
    mes_fechado: month.status === 'closed',
    lancamentos: rows.map(t => view(t, month.month)),
  };
}

async function contasAPagar(repo: FinanceRepo, args: Record<string, unknown>, now: Date) {
  const raw = args.dias ?? 7;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 62) {
    throw new ToolError('"dias" precisa ser um número inteiro de 0 a 62.');
  }
  const todayIso = todayIn(now);
  const today = localDate(todayIso);
  const monthById = new Map((await repo.months()).map(m => [m.id, m.month]));
  const vencidas: object[] = [];
  const aVencer: object[] = [];
  const semVencimento: object[] = [];

  const rows = await repo.openBills();
  for (const t of rows) {
    const month = monthById.get(t.month_id);
    if (!month || !isUnpaid(t.payment_status ?? undefined)) continue;
    const days = daysUntilDue(
      { section: t.section, dueDay: t.due_day ?? undefined, paymentStatus: t.payment_status ?? undefined },
      month, today,
    );
    if (days === null) {
      if (month <= todayIso.slice(0, 7)) semVencimento.push(view(t, month));
    } else if (days < 0) {
      vencidas.push({ ...view(t, month), dias_de_atraso: -days });
    } else if (days <= raw) {
      aVencer.push({ ...view(t, month), vence_em_dias: days });
    }
  }
  const byDays = (k: string) => (a: any, b: any) => a[k] - b[k];
  return {
    hoje: todayIso,
    vencidas: vencidas.sort(byDays('dias_de_atraso')).reverse(),
    a_vencer: aVencer.sort(byDays('vence_em_dias')),
    ...(semVencimento.length ? { em_aberto_sem_dia_de_vencimento: semVencimento } : {}),
  };
}

const EXPENSE_SECTIONS: Record<string, FinanceSection> = {
  extra: 'extra', recorrente: 'boleto', cartao: 'cartao',
};

async function lancar(repo: FinanceRepo, args: Record<string, unknown>, now: Date, type: 'expense' | 'income') {
  const description = text(args.descricao, 'descricao', 120);
  const value = parseValue(args.valor);
  const todayIso = todayIn(now);
  const date = parseDate(args.data, 'data');
  const monthStr = parseMonth(args.mes) ?? (date ?? todayIso).slice(0, 7);

  let section: FinanceSection = 'income';
  let category: string | null = null;
  let dueDay: number | null = null;
  let status: FinancePaymentStatus | null = null;
  let cpfCnpj: string | null = null;
  let card: string | null = null;

  if (type === 'expense') {
    const kind = args.secao ?? 'extra';
    if (typeof kind !== 'string' || !(kind in EXPENSE_SECTIONS)) {
      throw new ToolError('"secao" precisa ser "extra", "recorrente" ou "cartao".');
    }
    section = EXPENSE_SECTIONS[kind];
    category = matchCategory(args.categoria, await repo.categories());
    if (args.pago !== undefined && typeof args.pago !== 'boolean') {
      throw new ToolError('"pago" precisa ser true ou false.');
    }
    if (section === 'boleto') {
      const d = args.dia_vencimento;
      if (typeof d !== 'number' || !Number.isInteger(d) || d < 1 || d > 31) {
        throw new ToolError('Conta recorrente precisa de "dia_vencimento" (1 a 31).');
      }
      dueDay = d;
      cpfCnpj = args.cpf_cnpj === 'CNPJ' ? 'CNPJ' : 'CPF';
    }
    if (section === 'cartao') {
      card = args.cartao === undefined ? null : text(args.cartao, 'cartao', 60);
    } else {
      status = args.pago ? 'paid' : 'pending';
    }
  }

  const month = requireMonth(await repo.months(), monthStr);
  requireOpen(month);

  if (args.permitir_duplicado !== true) {
    const same = (await repo.monthTransactions(month.id)).find(t =>
      t.section === section && normalize(t.description) === normalize(description) && Number(t.value) === value);
    if (same) {
      throw new ToolError(
        `Já existe um lançamento igual em ${month.month}: "${same.description}", R$ ${value.toFixed(2)}, ` +
        `data ${same.date} (id ${same.id}). Se for mesmo outro, confirme com a pessoa e repita com permitir_duplicado=true.`
      );
    }
  }

  const baseDate = date ?? todayIso;
  const row: NewTxRow = {
    month_id: month.id,
    type,
    section,
    description,
    value,
    date: billDate(
      { section, dueDay: dueDay ?? undefined, paymentStatus: status ?? undefined, date: baseDate },
      month.month,
    ),
    category,
    due_day: dueDay,
    cpf_cnpj: cpfCnpj,
    payment_status: status,
    card,
    notes: notesToDB(typeof args.observacao === 'string' ? args.observacao.slice(0, 500) : null),
  };
  return { lancado: view(await repo.insert(row), month.month) };
}

async function marcarComoPago(repo: FinanceRepo, args: Record<string, unknown>, now: Date) {
  const id = text(args.id, 'id', 80);
  const value = args.valor === undefined ? undefined : parseValue(args.valor);
  const date = parseDate(args.data_pagamento, 'data_pagamento') ?? todayIn(now);

  const tx = await repo.transaction(id);
  if (!tx) throw new ToolError('Não encontrei um lançamento com esse id. Use listar_lancamentos ou contas_a_pagar.');
  if (tx.section !== 'boleto' && tx.section !== 'extra') {
    throw new ToolError('Só contas recorrentes e gastos extras têm status de pagamento.');
  }
  const current = tx.payment_status;
  if (current === 'paid') throw new ToolError(`"${tx.description}" já está como Pago (data ${tx.date}).`);
  if (!current) throw new ToolError(`"${tx.description}" não tem status de pagamento. Ajuste pelo app.`);

  const month = (await repo.months()).find(m => m.id === tx.month_id);
  if (!month) throw new ToolError('Não encontrei o mês desse lançamento.');
  requireOpen(month);

  const updated = await repo.settle(tx.id, current, {
    payment_status: 'paid',
    date,
    ...(value !== undefined ? { value } : {}),
    // Como no app: confirmar uma conta Prevista apaga o aviso de valor estimado.
    ...(current === 'previsto' ? { notes: null } : {}),
  });
  if (!updated) throw new ToolError('O lançamento mudou enquanto eu gravava. Consulte de novo antes de repetir.');
  return {
    pago: view(updated, month.month),
    antes: { status: STATUS_LABEL[current], valor: Number(tx.value) },
    ...(current === 'previsto' && value === undefined
      ? { atencao: 'Era um valor Previsto (estimado). Confirme com a pessoa se o valor pago foi esse mesmo.' }
      : {}),
  };
}

const str = (description: string) => ({ type: 'string', description });
const num = (description: string) => ({ type: 'number', description });
const bool = (description: string) => ({ type: 'boolean', description });

const COMMON = {
  descricao: str('Nome do lançamento, como deve aparecer no app.'),
  valor: num('Valor em reais, ex.: 129.9'),
  data: str('AAAA-MM-DD. Padrão: hoje. Em conta recorrente não paga, vale o vencimento.'),
  mes: str('AAAA-MM do mês no InvestMap. Padrão: o mês da data.'),
  observacao: str('Observação opcional.'),
  permitir_duplicado: bool('Só use depois que a pessoa confirmar que é outro lançamento igual.'),
};

interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: object;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean };
  run(repo: FinanceRepo, args: Record<string, unknown>, now: Date): Promise<object>;
}

const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

export const TOOLS: Tool[] = [
  {
    name: 'contas_a_pagar',
    title: 'Contas vencidas e a vencer',
    description: 'Contas recorrentes em aberto: as vencidas e as que vencem nos próximos dias. O vencimento é o dia_vencimento dentro do mês, não o campo data.',
    inputSchema: { type: 'object', properties: { dias: num('Janela de "a vencer", em dias. Padrão 7.') } },
    annotations: read,
    run: contasAPagar,
  },
  {
    name: 'listar_lancamentos',
    title: 'Lançamentos do mês',
    description: 'Lista despesas e receitas de um mês (padrão: o mês atual), com id, status e categoria.',
    inputSchema: {
      type: 'object',
      properties: { mes: str('AAAA-MM. Padrão: mês atual.'), busca: str('Filtra por descrição ou categoria.') },
    },
    annotations: read,
    run: listarLancamentos,
  },
  {
    name: 'listar_categorias',
    title: 'Categorias',
    description: 'Categorias de despesa que existem no InvestMap.',
    inputSchema: { type: 'object', properties: {} },
    annotations: read,
    run: async repo => ({ categorias: (await repo.categories()).sort((a, b) => a.localeCompare(b, 'pt-BR')) }),
  },
  {
    name: 'lancar_despesa',
    title: 'Lançar despesa',
    description: 'Cria uma despesa. Use uma categoria existente e diga à pessoa qual foi usada. Não invente dados que ela não informou.',
    inputSchema: {
      type: 'object',
      properties: {
        ...COMMON,
        categoria: str('Categoria existente no InvestMap.'),
        secao: { type: 'string', enum: ['extra', 'recorrente', 'cartao'], description: 'extra (avulsa, padrão), recorrente (conta mensal) ou cartao (compra dentro da fatura).' },
        pago: bool('true se já foi paga. Padrão: false.'),
        dia_vencimento: num('Obrigatório em conta recorrente (1 a 31).'),
        cpf_cnpj: { type: 'string', enum: ['CPF', 'CNPJ'], description: 'Só em conta recorrente. Padrão: CPF.' },
        cartao: str('Nome do cartão, só em secao=cartao.'),
      },
      required: ['descricao', 'valor', 'categoria'],
    },
    annotations: write,
    run: (repo, args, now) => lancar(repo, args, now, 'expense'),
  },
  {
    name: 'lancar_receita',
    title: 'Lançar receita',
    description: 'Cria uma receita. Não invente dados que a pessoa não informou.',
    inputSchema: { type: 'object', properties: COMMON, required: ['descricao', 'valor'] },
    annotations: write,
    run: (repo, args, now) => lancar(repo, args, now, 'income'),
  },
  {
    name: 'marcar_como_pago',
    title: 'Marcar como pago',
    description: 'Marca uma conta recorrente ou gasto extra em aberto como Pago. Pegue o id em contas_a_pagar ou listar_lancamentos.',
    inputSchema: {
      type: 'object',
      properties: {
        id: str('id do lançamento.'),
        data_pagamento: str('AAAA-MM-DD. Padrão: hoje.'),
        valor: num('Informe se o valor pago foi diferente do lançado.'),
      },
      required: ['id'],
    },
    annotations: write,
    run: marcarComoPago,
  },
];
