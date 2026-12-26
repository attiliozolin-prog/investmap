/** Ferramentas da parte Finanças. */
import type { FinancePaymentStatus, FinanceSection } from '../../types';
import { billDate, daysUntilDue, isUnpaid } from '../billDue';
import { notesToDB } from '../financeNotes';
import {
  ToolError, STATUS_LABEL, localDate, matchCategory, normalize,
  parseDate, parseMonth, parseValue, requireText as text, todayIn,
} from './rules';
import type { FinanceRepo, MonthRow, NewTxRow, TxRow } from './repo';

export type Args = Record<string, unknown>;

const SECTION_LABEL: Record<string, string> = {
  boleto: 'recorrente', extra: 'extra', cartao: 'compra no cartão', income: 'receita', assinatura: 'assinatura (antigo)',
};

export function view(t: TxRow, month: string) {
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

export function requireMonth(months: MonthRow[], month: string): MonthRow {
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

/** Lançamento e o mês dele, já conferindo que o mês pode ser alterado. */
async function editable(repo: FinanceRepo, id: unknown) {
  const tx = await repo.transaction(text(id, 'id', 80));
  if (!tx) throw new ToolError('Não encontrei um lançamento com esse id. Use listar_lancamentos.');
  const months = await repo.months();
  const month = months.find(m => m.id === tx.month_id);
  if (!month) throw new ToolError('Não encontrei o mês desse lançamento.');
  requireOpen(month);
  return { tx, month, months };
}

export async function listarLancamentos(repo: FinanceRepo, args: Args, now: Date) {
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

export async function contasAPagar(repo: FinanceRepo, args: Args, now: Date) {
  const raw = args.dias ?? 7;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 62) {
    throw new ToolError('"dias" precisa ser um número inteiro de 0 a 62.');
  }
  const todayIso = todayIn(now);
  const today = localDate(todayIso);
  const monthById = new Map((await repo.months()).map(m => [m.id, m.month]));
  const vencidas: any[] = [];
  const aVencer: any[] = [];
  const semVencimento: object[] = [];

  for (const t of await repo.openBills()) {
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
  return {
    hoje: todayIso,
    vencidas: vencidas.sort((a, b) => b.dias_de_atraso - a.dias_de_atraso),
    a_vencer: aVencer.sort((a, b) => a.vence_em_dias - b.vence_em_dias),
    ...(semVencimento.length ? { em_aberto_sem_dia_de_vencimento: semVencimento } : {}),
  };
}

const EXPENSE_SECTIONS: Record<string, FinanceSection> = {
  extra: 'extra', recorrente: 'boleto', cartao: 'cartao',
};

/** Valida um lançamento novo e monta a linha, sem gravar. */
export async function planEntry(repo: FinanceRepo, args: Args, now: Date, type: 'expense' | 'income') {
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
      dueDay = parseDueDay(args.dia_vencimento);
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

  const row: NewTxRow = {
    month_id: month.id,
    type,
    section,
    description,
    value,
    date: billDate(
      { section, dueDay: dueDay ?? undefined, paymentStatus: status ?? undefined, date: date ?? todayIso },
      month.month,
    ),
    category,
    due_day: dueDay,
    cpf_cnpj: cpfCnpj,
    payment_status: status,
    card,
    notes: notesToDB(typeof args.observacao === 'string' ? args.observacao.slice(0, 500) : null),
  };
  return { row, month };
}

function parseDueDay(d: unknown): number {
  if (typeof d !== 'number' || !Number.isInteger(d) || d < 1 || d > 31) {
    throw new ToolError('Conta recorrente precisa de "dia_vencimento" (1 a 31).');
  }
  return d;
}

export async function lancar(repo: FinanceRepo, args: Args, now: Date, type: 'expense' | 'income') {
  const { row, month } = await planEntry(repo, args, now, type);
  if (args.permitir_duplicado !== true) {
    const same = (await repo.monthTransactions(month.id)).find(t => t.section === row.section
      && normalize(t.description) === normalize(row.description) && Number(t.value) === row.value);
    if (same) {
      throw new ToolError(
        `Já existe um lançamento igual em ${month.month}: "${same.description}", R$ ${Number(row.value).toFixed(2)}, ` +
        `data ${same.date} (id ${same.id}). Se for mesmo outro, confirme com a pessoa e repita com permitir_duplicado=true.`
      );
    }
  }
  return { lancado: view(await repo.insert(row), month.month) };
}

export async function marcarComoPago(repo: FinanceRepo, args: Args, now: Date) {
  const value = args.valor === undefined ? undefined : parseValue(args.valor);
  const date = parseDate(args.data_pagamento, 'data_pagamento') ?? todayIn(now);
  const { tx, month } = await editable(repo, args.id);
  if (tx.section !== 'boleto' && tx.section !== 'extra') {
    throw new ToolError('Só contas recorrentes e gastos extras têm status de pagamento.');
  }
  const current = tx.payment_status;
  if (current === 'paid') throw new ToolError(`"${tx.description}" já está como Pago (data ${tx.date}).`);
  if (!current) throw new ToolError(`"${tx.description}" não tem status de pagamento. Ajuste pelo app.`);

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

export async function editarLancamento(repo: FinanceRepo, args: Args, now: Date) {
  const { tx, month, months } = await editable(repo, args.id);
  const patch: Partial<NewTxRow> = {};
  if (args.descricao !== undefined) patch.description = text(args.descricao, 'descricao', 120);
  if (args.valor !== undefined) patch.value = parseValue(args.valor);
  if (args.observacao !== undefined) patch.notes = notesToDB(String(args.observacao).slice(0, 500));
  if (args.categoria !== undefined) {
    if (tx.type === 'income') throw new ToolError('Receita não tem categoria.');
    patch.category = matchCategory(args.categoria, await repo.categories());
  }
  if (args.dia_vencimento !== undefined) {
    if (tx.section !== 'boleto') throw new ToolError('Só conta recorrente tem dia de vencimento.');
    patch.due_day = parseDueDay(args.dia_vencimento);
  }
  if (args.status !== undefined) {
    if (tx.section !== 'boleto' && tx.section !== 'extra') {
      throw new ToolError('Só contas recorrentes e gastos extras têm status de pagamento.');
    }
    if (args.status !== 'pago' && args.status !== 'pendente') throw new ToolError('"status" precisa ser "pago" ou "pendente".');
    patch.payment_status = args.status === 'pago' ? 'paid' : 'pending';
  }
  let target = month;
  const newMonth = parseMonth(args.mes);
  if (newMonth && newMonth !== month.month) {
    target = requireMonth(months, newMonth);
    requireOpen(target);
    patch.month_id = target.id;
  }
  const date = parseDate(args.data, 'data');
  if (date) patch.date = date;
  // Conta recorrente não paga mostra o vencimento do mês; paga, o dia do pagamento.
  const status = patch.payment_status ?? tx.payment_status ?? undefined;
  const becamePaid = patch.payment_status === 'paid' && tx.payment_status !== 'paid';
  if (becamePaid && !date) patch.date = todayIn(now);
  if (tx.section === 'boleto' && status !== 'paid') {
    const due = patch.due_day ?? tx.due_day ?? undefined;
    patch.date = billDate({ section: tx.section, dueDay: due, paymentStatus: status, date: patch.date ?? tx.date }, target.month);
  }
  if (Object.keys(patch).length === 0) throw new ToolError('Diga o que mudar no lançamento.');

  const updated = await repo.update(tx.id, patch);
  if (!updated) throw new ToolError('O lançamento mudou enquanto eu gravava. Consulte de novo antes de repetir.');
  return { antes: view(tx, month.month), depois: view(updated, target.month) };
}

export async function apagarLancamento(repo: FinanceRepo, args: Args) {
  const { tx, month } = await editable(repo, args.id);
  if (args.confirmado !== true) {
    return {
      nada_foi_apagado: true,
      lancamento: view(tx, month.month),
      proximo_passo: 'Mostre este lançamento à pessoa. Só repita com confirmado=true depois que ela disser que é para apagar.',
    };
  }
  // A cópia vem primeiro: sem lixeira, nada é apagado.
  const trashId = await repo.trashPut('lancamento', { row: tx, mes: month.month });
  await repo.remove(tx.id);
  return { apagado: view(tx, month.month), id_na_lixeira: trashId, para_desfazer: 'restaurar_apagado' };
}

export async function listarApagados(repo: FinanceRepo) {
  return {
    apagados: (await repo.trashList()).map(t => ({
      id_na_lixeira: t.id,
      tipo: t.kind,
      apagado_em: t.deleted_at,
      ...(t.kind === 'lancamento'
        ? { lancamento: view(t.payload.row as TxRow, t.payload.mes) }
        : { operacao: t.payload.resumo }),
    })),
  };
}

export async function restaurarApagado(repo: FinanceRepo, args: Args) {
  const item = await repo.trashGet(text(args.id_na_lixeira, 'id_na_lixeira', 80));
  if (!item) throw new ToolError('Não encontrei esse item na lixeira. Use listar_apagados.');
  if (item.kind !== 'lancamento') {
    throw new ToolError('Operação de investimento não volta sozinha: lance de novo com lancar_investimento.');
  }
  const row = item.payload.row as TxRow;
  const month = (await repo.months()).find(m => m.id === row.month_id);
  if (!month) throw new ToolError('O mês desse lançamento não existe mais.');
  requireOpen(month);
  const restored = await repo.insert(row);
  await repo.trashRemove(item.id);
  return { restaurado: view(restored, month.month) };
}
