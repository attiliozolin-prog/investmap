/**
 * Regras do conector do Claude: as mesmas que o app segue na tela, para um
 * lançamento feito pela conversa ficar igual a um feito à mão.
 */
import type { FinancePaymentStatus } from '@/types';

/** Fuso usado para saber que dia é "hoje" (o servidor roda em UTC). */
export const TIME_ZONE = 'America/Sao_Paulo';

/** Erro cuja mensagem pode (e deve) voltar para quem pediu. */
export class ToolError extends Error {}

/** O que se quer gravar já está lá. */
export class AlreadyExists extends ToolError {}

/** Hoje em America/Sao_Paulo, no formato YYYY-MM-DD. */
export function todayIn(now: Date = new Date(), timeZone: string = TIME_ZONE): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

/** YYYY-MM-DD como data local à meia-noite, no formato que `billDue` espera. */
export function localDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function parseDate(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const d = localDate(value);
    const back = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (back === value) return value;
  }
  throw new ToolError(`"${field}" precisa ser uma data válida no formato AAAA-MM-DD.`);
}

export function parseMonth(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return value;
  throw new ToolError('"mes" precisa estar no formato AAAA-MM.');
}

/** Valor em reais: positivo, finito e arredondado para centavos. */
export function parseValue(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1_000_000_000) {
    throw new ToolError('"valor" precisa ser um número maior que zero, em reais (ex.: 129.9).');
  }
  const rounded = Math.round(value * 100) / 100;
  if (rounded <= 0) throw new ToolError('"valor" precisa ser de pelo menos 1 centavo.');
  return rounded;
}

export function requireText(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !value.trim()) throw new ToolError(`Informe "${field}".`);
  const t = value.trim();
  if (t.length > max) throw new ToolError(`"${field}" tem limite de ${max} caracteres.`);
  return t;
}

/** Comparação tolerante a acento, maiúsculas e espaços. */
export function normalize(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Categoria existente que corresponde ao nome pedido. O conector nunca cria
 * categoria: devolve o nome como está no InvestMap ou lista as que existem.
 */
export function matchCategory(wanted: unknown, existing: string[]): string {
  const list = [...existing].sort((a, b) => a.localeCompare(b, 'pt-BR')).join(', ');
  if (typeof wanted !== 'string' || !wanted.trim()) {
    throw new ToolError(`Informe a "categoria" da despesa. Categorias existentes: ${list}.`);
  }
  const found = existing.find(c => normalize(c) === normalize(wanted));
  if (found) return found;
  throw new ToolError(
    `A categoria "${wanted.trim()}" não existe no InvestMap. Categorias existentes: ${list}. ` +
    'Escolha a mais próxima e avise a pessoa qual usou.'
  );
}

export const STATUS_LABEL: Record<FinancePaymentStatus, string> = {
  paid: 'Pago', pending: 'Pendente', previsto: 'Previsto',
  auto_debit: 'Débito automático', scheduled: 'Agendado', overdue: 'Atrasado',
};
