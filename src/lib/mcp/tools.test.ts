import { describe, expect, it } from 'vitest';
import { handleMessage } from './protocol';
import { bearerToken, challenge, publicOrigin, resourceMetadata } from './http';
import { todayIn } from './rules';
import type { FinanceRepo, MonthRow, TxRow } from './tools';

// 26/12/2026 às 22h em São Paulo (já é dia 27 em UTC).
const NOW = new Date('2026-12-27T01:00:00Z');

const tx = (over: Partial<TxRow>): TxRow => ({
  id: 'x', month_id: 'dez', type: 'expense', section: 'boleto', description: 'Conta', value: 100,
  date: '2026-12-10', category: 'Energia', due_day: 10, cpf_cnpj: 'CPF', payment_status: 'pending',
  card: null, notes: null, ...over,
});

function fakeRepo(rows: TxRow[] = [], months: MonthRow[] = [
  { id: 'nov', month: '2026-11', status: 'closed' },
  { id: 'dez', month: '2026-12', status: 'open' },
  { id: 'jan', month: '2027-01', status: 'open' },
]) {
  const repo: FinanceRepo & { rows: TxRow[] } = {
    rows,
    months: async () => months,
    categories: async () => ['Energia', 'Saúde', 'Cartão Crédito'],
    monthTransactions: async id => repo.rows.filter(t => t.month_id === id),
    openBills: async () => repo.rows.filter(t => t.section === 'boleto' && t.payment_status !== 'paid'),
    transaction: async id => repo.rows.find(t => t.id === id) ?? null,
    insert: async row => {
      const saved = { id: `novo-${repo.rows.length}`, ...row };
      repo.rows.push(saved);
      return saved;
    },
    settle: async (id, from, patch) => {
      const t = repo.rows.find(r => r.id === id && r.payment_status === from);
      return t ? Object.assign(t, patch) : null;
    },
  };
  return repo;
}

async function call(repo: FinanceRepo, name: string, args: object = {}) {
  const res = await handleMessage(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, repo, NOW);
  const result = res!.result as { content: { text: string }[]; isError?: boolean };
  const text = result.content[0].text;
  return { error: result.isError ? text : null, data: result.isError ? null : JSON.parse(text) };
}

describe('protocolo', () => {
  it('usa o dia de São Paulo, não o de UTC', () => {
    expect(todayIn(NOW)).toBe('2026-12-26');
  });

  it('inicializa, ignora notificação e lista as ferramentas', async () => {
    const repo = fakeRepo();
    const init = await handleMessage(
      { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, repo);
    expect((init!.result as any).protocolVersion).toBe('2025-06-18');
    expect(await handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, repo)).toBe(null);
    const list = await handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, repo);
    expect((list!.result as any).tools.map((t: any) => t.name)).toEqual([
      'contas_a_pagar', 'listar_lancamentos', 'listar_categorias',
      'lancar_despesa', 'lancar_receita', 'marcar_como_pago',
    ]);
  });

  it('aponta o login para o Supabase do projeto', () => {
    const headers = new Headers({ host: 'app.exemplo', authorization: 'Bearer abc' });
    expect(publicOrigin(headers)).toBe('https://app.exemplo');
    expect(bearerToken(headers)).toBe('abc');
    expect(bearerToken(new Headers())).toBe(null);
    expect(challenge('https://app.exemplo', false)).toBe(
      'Bearer resource_metadata="https://app.exemplo/.well-known/oauth-protected-resource"');
    const meta = resourceMetadata('https://app.exemplo', 'https://ref.supabase.co/');
    expect(meta.resource).toBe('https://app.exemplo/api/mcp');
    expect(meta.authorization_servers).toEqual(['https://ref.supabase.co/auth/v1']);
  });
});

describe('contas_a_pagar', () => {
  it('julga o vencimento pelo dia de vencimento no mês, não pelo campo date', async () => {
    const { data } = await call(fakeRepo([
      tx({ id: 'a', description: 'Vencida', due_day: 20, date: '2026-12-31' }),
      tx({ id: 'b', description: 'Próxima', month_id: 'jan', due_day: 2 }),
      tx({ id: 'c', description: 'Longe', month_id: 'jan', due_day: 25 }),
    ]), 'contas_a_pagar');
    expect(data.vencidas.map((t: any) => [t.id, t.dias_de_atraso])).toEqual([['a', 6]]);
    expect(data.a_vencer.map((t: any) => [t.id, t.vence_em_dias])).toEqual([['b', 7]]);
  });
});

describe('lancar_despesa', () => {
  it('usa a categoria existente mesmo escrita sem acento', async () => {
    const { data } = await call(fakeRepo(), 'lancar_despesa',
      { descricao: 'Pix farmácia', valor: 45.5, categoria: 'saude', pago: true });
    expect(data.lancado.categoria).toBe('Saúde');
    expect(data.lancado.status).toBe('Pago');
    expect(data.lancado.data).toBe('2026-12-26');
    expect(data.lancado.mes).toBe('2026-12');
  });

  it('não cria categoria nova', async () => {
    const repo = fakeRepo();
    const { error } = await call(repo, 'lancar_despesa', { descricao: 'X', valor: 1, categoria: 'Farmácia' });
    expect(error).toContain('Categorias existentes');
    expect(repo.rows.length).toBe(0);
  });

  it('grava o vencimento do mês na conta recorrente em aberto', async () => {
    const repo = fakeRepo();
    await call(repo, 'lancar_despesa',
      { descricao: 'Internet', valor: 99, categoria: 'Energia', secao: 'recorrente', dia_vencimento: 15, mes: '2027-01' });
    expect(repo.rows[0]).toMatchObject({ section: 'boleto', date: '2027-01-15', due_day: 15, payment_status: 'pending' });
  });

  it('avisa sobre lançamento repetido', async () => {
    const repo = fakeRepo();
    const args = { descricao: 'Mercado', valor: 80, categoria: 'Energia' };
    await call(repo, 'lancar_despesa', args);
    expect((await call(repo, 'lancar_despesa', args)).error).toContain('Já existe');
    expect(repo.rows.length).toBe(1);
    await call(repo, 'lancar_despesa', { ...args, permitir_duplicado: true });
    expect(repo.rows.length).toBe(2);
  });

  it('recusa mês fechado, mês inexistente, valor e data inválidos', async () => {
    const repo = fakeRepo();
    const base = { descricao: 'X', valor: 10, categoria: 'Energia' };
    expect((await call(repo, 'lancar_despesa', { ...base, mes: '2026-11' })).error).toContain('fechado');
    expect((await call(repo, 'lancar_despesa', { ...base, mes: '2027-03' })).error).toContain('não existe');
    expect((await call(repo, 'lancar_despesa', { ...base, valor: -3 })).error).toContain('valor');
    expect((await call(repo, 'lancar_despesa', { ...base, data: '2026-02-30' })).error).toContain('data');
    expect(repo.rows.length).toBe(0);
  });
});

describe('lancar_receita', () => {
  it('não grava status nem categoria', async () => {
    const repo = fakeRepo();
    await call(repo, 'lancar_receita', { descricao: 'Nota ARZ', valor: 1000 });
    expect(repo.rows[0]).toMatchObject({ type: 'income', section: 'income', category: null, payment_status: null });
  });
});

describe('marcar_como_pago', () => {
  it('registra a data do pagamento e limpa o aviso de valor previsto', async () => {
    const repo = fakeRepo([tx({ id: 'luz', payment_status: 'previsto', notes: 'estimado' })]);
    const { data } = await call(repo, 'marcar_como_pago', { id: 'luz', valor: 123.45 });
    expect(data.pago).toMatchObject({ status: 'Pago', valor: 123.45, data: '2026-12-26' });
    expect(repo.rows[0].notes).toBe(null);
  });

  it('não repete pagamento nem mexe em mês fechado', async () => {
    const repo = fakeRepo([
      tx({ id: 'ok', payment_status: 'paid' }),
      tx({ id: 'velha', month_id: 'nov' }),
    ]);
    expect((await call(repo, 'marcar_como_pago', { id: 'ok' })).error).toContain('já está');
    expect((await call(repo, 'marcar_como_pago', { id: 'velha' })).error).toContain('fechado');
    expect((await call(repo, 'marcar_como_pago', { id: 'nada' })).error).toContain('Não encontrei');
  });
});
