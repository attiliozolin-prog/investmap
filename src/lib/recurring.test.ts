import { describe, it, expect } from 'vitest';
import { isRecurringSection } from './recurring';

describe('isRecurringSection', () => {
  it('repete contas recorrentes e receitas', () => {
    expect(isRecurringSection('boleto')).toBe(true);
    expect(isRecurringSection('income')).toBe(true);
  });

  it('não repete avulsos, itens do cartão nem assinaturas legadas', () => {
    expect(isRecurringSection('extra')).toBe(false);
    expect(isRecurringSection('cartao')).toBe(false);
    expect(isRecurringSection('assinatura')).toBe(false);
  });
});
