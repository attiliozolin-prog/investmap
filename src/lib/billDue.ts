import type { FinancePaymentStatus, FinanceTransaction } from '@/types';

/**
 * Vencimento das contas recorrentes (seção `boleto`).
 *
 * O vencimento real de uma conta é o `dueDay` dentro do mês ao qual ela
 * pertence. O campo `date` NÃO serve para isso: numa conta paga ele guarda
 * o dia do pagamento e, numa conta ainda não paga, é só a data herdada do
 * mês anterior quando o mês foi criado.
 */

/**
 * Status de quem ainda precisa ser pago. "Atrasado" (escolhido à mão no
 * formulário) também é conta em aberto: só Pago e Débito automático saem.
 */
export const isUnpaid = (st?: FinancePaymentStatus): boolean =>
  st === 'pending' || st === 'scheduled' || st === 'previsto' || st === 'overdue';

/**
 * Data de vencimento (meia-noite, fuso local) de uma conta com `dueDay` no
 * mês `monthStr` (YYYY-MM). Dia 31 num mês de 30 dias cai no último dia.
 */
export function dueDateOf(monthStr: string, dueDay: number): Date {
  const [y, m] = monthStr.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  const day = Math.min(Math.max(1, Math.trunc(dueDay)), lastDay);
  return new Date(y, m - 1, day);
}

type DueFields = Pick<FinanceTransaction, 'section' | 'dueDay' | 'paymentStatus'>;

/**
 * Dias corridos de hoje até o vencimento: 0 = vence hoje, positivo = ainda
 * vai vencer, negativo = já venceu. `null` quando não se aplica (não é conta
 * recorrente, não tem dia de vencimento ou já está resolvida).
 */
export function daysUntilDue(tx: DueFields, monthStr: string, today: Date = new Date()): number | null {
  if (tx.section !== 'boleto' || tx.dueDay == null || !isUnpaid(tx.paymentStatus)) return null;
  const due = dueDateOf(monthStr, tx.dueDay);
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((due.getTime() - start.getTime()) / 86_400_000);
}

/** Conta não paga cujo vencimento já passou. */
export function isOverdue(tx: DueFields, monthStr: string, today: Date = new Date()): boolean {
  const d = daysUntilDue(tx, monthStr, today);
  return d !== null && d < 0;
}

/** "Venceu ontem" / "Venceu há 3 dias". */
export function overdueLabel(daysUntil: number): string {
  const late = -daysUntil;
  return late === 1 ? 'Venceu ontem' : `Venceu há ${late} dias`;
}

/** Data no formato YYYY-MM-DD, no fuso local. */
export function toIsoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

type DateFields = Pick<FinanceTransaction, 'section' | 'dueDay' | 'paymentStatus' | 'date'>;

/**
 * Data a gravar em `date` numa conta recorrente do mês `monthStr`.
 * Enquanto a conta não foi paga, é o vencimento do mês (dia `dueDay`).
 * Depois de paga, é o dia do pagamento, então a data recebida é mantida.
 * Fora dos recorrentes, ou sem dia de vencimento, nada muda.
 */
export function billDate(tx: DateFields, monthStr: string): string {
  if (tx.section !== 'boleto' || tx.dueDay == null || tx.paymentStatus === 'paid') return tx.date;
  return toIsoDate(dueDateOf(monthStr, tx.dueDay));
}
