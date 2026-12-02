import type { FinanceTransaction } from '@/types';

/**
 * Lançamentos que se repetem quando um mês novo é criado pela seta:
 * só contas recorrentes (`boleto`) e receitas (`income`).
 *
 * Ficam de fora os gastos avulsos (`extra`), os itens da fatura do cartão
 * (`cartao`, compras da fatura passada) e as linhas legadas de `assinatura`:
 * as assinaturas agora vivem no Monitor de assinaturas, e copiar essas linhas
 * antigas criava lançamentos fantasmas a cada mês novo.
 */
export const isRecurringSection = (section: FinanceTransaction['section']): boolean =>
  section === 'boleto' || section === 'income';
