import { describe, expect, it } from 'vitest';
import { handleMessage } from './protocol';
import { bearerToken, challenge, publicOrigin, resourceMetadata } from './http';
import { todayIn } from './rules';
import type {
  AssetRow, FinanceRepo, MonthRow, SellRecordRow, TradeRow, TrashRow, TxRow,
} from './repo';

// 26/12/2026 às 22h em São Paulo (já é dia 27 em UTC).
const NOW = new Date('2026-12-27T01:00:00Z');

const tx = (over: Partial<TxRow>): TxRow => ({
  id: 'x', month_id: 'dez', type: 'expense', section: 'boleto', description: 'Conta', value: 100,
  date: '2026-12-10', category: 'Energia', due_day: 10, cpf_cnpj: 'CPF', payment_status: 'pending',
  card: null, notes: null, ...over,
});

interface Fake extends FinanceRepo {
  rows: TxRow[];
  carteira: AssetRow[];
  ops: TradeRow[];
  vendas: SellRecordRow[];
  lixo: TrashRow[];
}

const asset = (over: Partial<AssetRow>): AssetRow => ({
  id: 'petr', strategy_id: 's', category_id: 'acoes', ticker: 'PETR4', info: '', invested_value: 1000,
  current_value: 1200, quantity: 40, avg_price: 25, custom_price: 30, price_mode: 'auto',
  is_archived: false, created_at: '2026-01-05T15:00:00.000Z', ...over,
});

function fakeRepo(rows: TxRow[] = [], carteira: AssetRow[] = [], months: MonthRow[] = [
  { id: 'nov', month: '2026-11', status: 'closed' },
  { id: 'dez', month: '2026-12', status: 'open' },
  { id: 'jan', month: '2027-01', status: 'open' },
]): Fake {
  let seq = 0;
  const drop = <T extends { id: string }>(list: T[], id: string) => {
    const i = list.findIndex(x => x.id === id);
    if (i >= 0) list.splice(i, 1);
  };
  const repo: Fake = {
    rows, carteira, ops: [], vendas: [], lixo: [],
    months: async () => months,
    categories: async () => ['Energia', 'Saúde', 'Cartão Crédito'],
    monthTransactions: async id => repo.rows.filter(t => t.month_id === id),
    openBills: async () => repo.rows.filter(t => t.section === 'boleto' && t.payment_status !== 'paid'),
    transaction: async id => repo.rows.find(t => t.id === id) ?? null,
    insert: async row => {
      const saved = { ...row, id: row.id ?? `novo-${seq++}` };
      repo.rows.push(saved);
      return saved;
    },
    settle: async (id, from, patch) => {
      const t = repo.rows.find(r => r.id === id && r.payment_status === from);
      return t ? Object.assign(t, patch) : null;
    },
    update: async (id, patch) => {
      const t = repo.rows.find(r => r.id === id);
      return t ? Object.assign(t, patch) : null;
    },
    remove: async id => drop(repo.rows, id),
    portfolioCategories: async () => [
      { id: 'acoes', strategy_id: 's', class_name: 'Renda Variável', subclass_name: 'Ações' },
      { id: 'rf', strategy_id: 's', class_name: 'Renda Fixa', subclass_name: 'Tesouro' },
    ],
    assets: async () => repo.carteira.map(a => ({ ...a })),
    insertAsset: async row => { repo.carteira.push({ ...row }); },
    updateAsset: async (id, patch) => { Object.assign(repo.carteira.find(a => a.id === id)!, patch); },
    removeAsset: async id => drop(repo.carteira, id),
    assetTrades: async assetId => repo.ops.filter(t => t.asset_id === assetId),
    trade: async id => repo.ops.find(t => t.id === id) ?? null,
    insertTrade: async row => { repo.ops.push(row); },
    removeTrade: async id => drop(repo.ops, id),
    sellRecords: async month => repo.vendas.filter(v => v.sell_date.startsWith(month)),
    insertSellRecord: async row => { repo.vendas.push(row); },
    removeSellRecord: async id => drop(repo.vendas, id),
    trashPut: async (kind, payload) => {
      const id = `lixo-${seq++}`;
      repo.lixo.push({ id, kind, payload: JSON.parse(JSON.stringify(payload)), deleted_at: NOW.toISOString() });
      return id;
    },
    trashList: async () => repo.lixo,
    trashGet: async id => repo.lixo.find(x => x.id === id) ?? null,
    trashRemove: async id => drop(repo.lixo, id),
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
      'contas_a_pagar', 'listar_lancamentos', 'listar_categorias', 'listar_investimentos',
      'importar_extrato', 'lancar_despesa', 'lancar_receita', 'lancar_investimento', 'marcar_como_pago',
      'editar_lancamento', 'apagar_lancamento', 'apagar_investimento', 'listar_apagados', 'restaurar_apagado',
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

describe('importar_extrato', () => {
  const itens = [
    { tipo: 'despesa', descricao: 'Mercado Pão', valor: 80, categoria: 'Energia', data: '2026-12-10' },
    { tipo: 'despesa', descricao: 'Pix Neoenergia', valor: 210, categoria: 'Energia', data: '2026-12-11' },
    { tipo: 'despesa', descricao: 'Farmácia', valor: 30, categoria: 'Saúde', data: '2026-12-12' },
    { tipo: 'compra_investimento', ativo: 'PETR4', valor: 300, quantidade: 10, data: '2026-12-15' },
  ];
  const base = () => fakeRepo([
    tx({ id: 'mercado', section: 'extra', description: 'Mercado Pão', value: 80, payment_status: 'paid', due_day: null }),
    tx({ id: 'luz', description: 'Neoenergia', value: 190, payment_status: 'previsto' }),
  ], [asset({})]);

  it('faz a prévia sem gravar e separa repetido e conta em aberto', async () => {
    const repo = base();
    const { data } = await call(repo, 'importar_extrato', { itens });
    expect(data.nada_foi_gravado).toBe(true);
    expect(data.linhas.map((l: any) => l.situacao)).toEqual(['ja_existe', 'conferir', 'novo', 'novo']);
    expect(data.linhas[1].parecidos[0].id).toBe('luz');
    expect([repo.rows.length, repo.ops.length]).toEqual([2, 0]);
  });

  it('só grava com o código da prévia, e não repete na segunda vez', async () => {
    const repo = base();
    expect((await call(repo, 'importar_extrato', { itens, confirmar: true })).error).toContain('prévia');
    const code = (await call(repo, 'importar_extrato', { itens })).data.codigo_previa;
    const first = (await call(repo, 'importar_extrato', { itens, confirmar: true, codigo_previa: code })).data;
    expect([first.gravados, first.nao_gravados]).toEqual([2, 2]);
    expect([repo.rows.length, repo.ops.length]).toEqual([3, 1]);
    const again = (await call(repo, 'importar_extrato', { itens, confirmar: true, codigo_previa: code })).data;
    expect(again.gravados).toBe(0);
    expect([repo.rows.length, repo.ops.length]).toEqual([3, 1]);
  });
});

describe('investimentos', () => {
  it('soma a compra na posição como o app', async () => {
    const repo = fakeRepo([], [asset({})]);
    await call(repo, 'lancar_investimento', { operacao: 'compra', ativo: 'petr4', valor: 300, quantidade: 10 });
    expect(repo.carteira[0]).toMatchObject({ invested_value: 1300, quantity: 50, avg_price: 26, current_value: 1500 });
    expect(repo.rows.length).toBe(0);
  });

  it('baixa a venda pelo preço médio, registra o imposto e desfaz', async () => {
    const repo = fakeRepo([], [asset({})]);
    const { data } = await call(repo, 'lancar_investimento', { operacao: 'venda', ativo: 'PETR4', valor: 300, quantidade: 10 });
    expect(repo.carteira[0]).toMatchObject({ invested_value: 750, quantity: 30, current_value: 900 });
    expect(repo.vendas[0]).toMatchObject({ cost_basis: 250, profit_loss: 50, is_exempt: true });
    const id = data.lancado.id;
    expect((await call(repo, 'apagar_investimento', { id })).data.nada_foi_apagado).toBe(true);
    expect(repo.ops.length).toBe(1);
    await call(repo, 'apagar_investimento', { id, confirmado: true });
    expect(repo.carteira[0]).toMatchObject({ invested_value: 1000, quantity: 40, current_value: 1200 });
    expect([repo.ops.length, repo.vendas.length, repo.lixo.length]).toEqual([0, 0, 1]);
  });

  it('pergunta a categoria antes de criar um ativo', async () => {
    const repo = fakeRepo();
    const args = { operacao: 'compra', ativo: 'Tesouro Selic', valor: 500 };
    expect((await call(repo, 'lancar_investimento', args)).error).toContain('Renda Fixa / Tesouro');
    await call(repo, 'lancar_investimento', { ...args, categoria_carteira: 'tesouro' });
    expect(repo.carteira[0]).toMatchObject({ category_id: 'rf', invested_value: 500, current_value: 500, quantity: null });
  });
});

describe('corrigir e apagar', () => {
  it('edita só o que foi pedido', async () => {
    const repo = fakeRepo([tx({ id: 'a' })]);
    await call(repo, 'editar_lancamento', { id: 'a', valor: 55, dia_vencimento: 18 });
    expect(repo.rows[0]).toMatchObject({ value: 55, due_day: 18, date: '2026-12-18', description: 'Conta' });
  });

  it('apaga só com confirmação, guarda cópia e restaura', async () => {
    const repo = fakeRepo([tx({ id: 'a' })]);
    expect((await call(repo, 'apagar_lancamento', { id: 'a' })).data.nada_foi_apagado).toBe(true);
    expect(repo.rows.length).toBe(1);
    const { data } = await call(repo, 'apagar_lancamento', { id: 'a', confirmado: true });
    expect(repo.rows.length).toBe(0);
    await call(repo, 'restaurar_apagado', { id_na_lixeira: data.id_na_lixeira });
    expect(repo.rows.map(t => t.id)).toEqual(['a']);
  });

  it('não apaga quando a lixeira falha', async () => {
    const repo = fakeRepo([tx({ id: 'a' })]);
    repo.trashPut = async () => { throw new Error('sem tabela'); };
    await call(repo, 'apagar_lancamento', { id: 'a', confirmado: true });
    expect(repo.rows.length).toBe(1);
  });
});
