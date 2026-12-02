import { describe, it, expect } from 'vitest';
import { billDate, daysUntilDue, dueDateOf, isOverdue, isUnpaid, overdueLabel } from './billDue';

// Datas montadas no fuso local (new Date(ano, mês, dia)) para a suíte não
// depender do fuso da máquina que roda os testes.
const day = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h);
const conta = (dueDay: number | undefined, paymentStatus: Parameters<typeof isUnpaid>[0], section: 'boleto' | 'extra' = 'boleto') =>
  ({ section, dueDay, paymentStatus });

describe('dueDateOf', () => {
  it('usa o dia de vencimento dentro do mês', () => {
    expect(dueDateOf('2026-12', 5)).toEqual(new Date(2026, 11, 5));
  });

  it('dia 31 num mês de 30 dias cai no último dia', () => {
    expect(dueDateOf('2026-11', 31)).toEqual(new Date(2026, 10, 30));
    expect(dueDateOf('2027-02', 30)).toEqual(new Date(2027, 1, 28));
  });
});

describe('daysUntilDue', () => {
  it('faxina que venceu dia 1 está 1 dia atrasada no dia 2', () => {
    expect(daysUntilDue(conta(1, 'previsto'), '2026-12', day(2026, 12, 2))).toBe(-1);
  });

  it('vence hoje é 0, independentemente da hora', () => {
    expect(daysUntilDue(conta(2, 'pending'), '2026-12', day(2026, 12, 2, 0))).toBe(0);
    expect(daysUntilDue(conta(2, 'pending'), '2026-12', day(2026, 12, 2, 23))).toBe(0);
  });

  it('conta futura conta os dias que faltam, atravessando a virada do mês', () => {
    expect(daysUntilDue(conta(5, 'pending'), '2026-12', day(2026, 12, 2))).toBe(3);
    expect(daysUntilDue(conta(3, 'pending'), '2027-01', day(2026, 12, 30))).toBe(4);
  });

  it('conta de mês anterior não paga continua atrasada', () => {
    expect(daysUntilDue(conta(28, 'pending'), '2026-11', day(2026, 12, 2))).toBe(-4);
  });

  it('não se aplica a conta paga, em débito automático, sem dia ou fora dos recorrentes', () => {
    expect(daysUntilDue(conta(1, 'paid'), '2026-12', day(2026, 12, 2))).toBeNull();
    expect(daysUntilDue(conta(1, 'auto_debit'), '2026-12', day(2026, 12, 2))).toBeNull();
    expect(daysUntilDue(conta(undefined, 'pending'), '2026-12', day(2026, 12, 2))).toBeNull();
    expect(daysUntilDue(conta(1, 'pending', 'extra'), '2026-12', day(2026, 12, 2))).toBeNull();
  });

  it('Atrasado escolhido à mão continua sendo conta em aberto', () => {
    expect(isUnpaid('overdue')).toBe(true);
    expect(isOverdue(conta(1, 'overdue'), '2026-12', day(2026, 12, 2))).toBe(true);
    expect(isUnpaid('paid')).toBe(false);
    expect(isUnpaid('auto_debit')).toBe(false);
  });

  it('agendado e previsto contam como não pagos', () => {
    expect(isOverdue(conta(1, 'scheduled'), '2026-12', day(2026, 12, 2))).toBe(true);
    expect(isOverdue(conta(1, 'previsto'), '2026-12', day(2026, 12, 2))).toBe(true);
    expect(isOverdue(conta(2, 'previsto'), '2026-12', day(2026, 12, 2))).toBe(false);
  });
});

describe('overdueLabel', () => {
  it('fala como gente', () => {
    expect(overdueLabel(-1)).toBe('Venceu ontem');
    expect(overdueLabel(-4)).toBe('Venceu há 4 dias');
  });
});

describe('billDate', () => {
  const rec = (dueDay: number | undefined, paymentStatus: Parameters<typeof isUnpaid>[0], date = '2026-11-28', section: 'boleto' | 'extra' = 'boleto') =>
    ({ section, dueDay, paymentStatus, date });

  it('conta não paga fica com a data do vencimento do mês', () => {
    expect(billDate(rec(5, 'pending'), '2026-12')).toBe('2026-12-05');
    expect(billDate(rec(1, 'previsto'), '2026-12')).toBe('2026-12-01');
    expect(billDate(rec(10, 'auto_debit'), '2027-01')).toBe('2027-01-10');
  });

  it('dia 31 num mês curto cai no último dia', () => {
    expect(billDate(rec(31, 'pending'), '2027-02')).toBe('2027-02-28');
  });

  it('conta paga mantém a data do pagamento', () => {
    expect(billDate(rec(5, 'paid', '2026-12-03'), '2026-12')).toBe('2026-12-03');
  });

  it('não mexe em conta sem dia de vencimento nem fora dos recorrentes', () => {
    expect(billDate(rec(undefined, 'pending'), '2026-12')).toBe('2026-11-28');
    expect(billDate(rec(5, 'pending', '2026-11-28', 'extra'), '2026-12')).toBe('2026-11-28');
  });
});
