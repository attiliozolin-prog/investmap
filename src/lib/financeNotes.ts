import type { FinanceTransaction } from '../types';

/**
 * Observação de um lançamento do Finanças como vai para o banco.
 * Texto vazio ou só espaços vira null, para não guardar lixo.
 */
export function notesToDB(notes: string | undefined | null): string | null {
  const t = notes?.trim();
  return t ? t : null;
}

/**
 * Trecho do update referente à observação.
 * Só mexe na coluna quando a chave `notes` veio no patch: `{ notes: undefined }`
 * apaga a observação (ex.: ao confirmar o valor de uma conta Prevista), e um
 * patch sem a chave (ex.: edição pelo modal) deixa a observação como está.
 */
export function notesPatchToDB(data: Partial<FinanceTransaction>): { notes?: string | null } {
  return 'notes' in data ? { notes: notesToDB(data.notes) } : {};
}
