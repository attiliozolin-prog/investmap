/**
 * Extrato inteiro de uma vez: primeiro uma prévia que não grava nada, depois a
 * gravação só do que for novo.
 */
import { AlreadyExists, ToolError, normalize, parseDate, parseValue, requireText, todayIn } from './rules';
import { lancar, marcarComoPago, planEntry, view, type Args } from './finance';
import { lancarInvestimento, planTrade, tradeDay } from './investments';
import type { FinanceRepo, TxRow } from './repo';

export const MAX_ITEMS = 100;

type State = 'novo' | 'ja_existe' | 'conferir' | 'erro';

interface Checked {
  linha: number;
  item: Args;
  situacao: State;
  motivo?: string;
  parecidos?: object[];
}

/** Identifica exatamente a lista mostrada na prévia. */
async function fingerprint(items: unknown): Promise<string> {
  const stable = (v: any): any => Array.isArray(v) ? v.map(stable)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])])) : v;
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(stable(items))));
  return Array.from(new Uint8Array(bytes).slice(0, 8), b => b.toString(16).padStart(2, '0')).join('');
}

const words = (s: string) => new Set(normalize(s).split(/[^a-z0-9]+/).filter(w =>
  w.length >= 4 && !['pagamento', 'compra', 'transferencia', 'enviado', 'recebido', 'boleto', 'debito', 'credito'].includes(w)));
const similar = (a: string, b: string) => {
  if (normalize(a) === normalize(b)) return true;
  const other = words(b);
  return Array.from(words(a)).some(w => other.has(w));
};

async function check(repo: FinanceRepo, items: Args[], now: Date): Promise<Checked[]> {
  const months = await repo.months();
  const openBills = await repo.openBills();
  const monthName = new Map(months.map(m => [m.id, m.month]));
  const openMonths = new Set(months.filter(m => m.status !== 'closed').map(m => m.id));
  const cache = new Map<string, TxRow[]>();
  const used = new Set<string>();
  const newTickers = new Set<string>();
  const trades = new Set<string>();
  const out: Checked[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const entry: Checked = { linha: i + 1, item, situacao: 'novo' };
    out.push(entry);
    try {
      const kind = item.tipo;
      if (kind === 'compra_investimento' || kind === 'venda_investimento') {
        const args = { ...item, operacao: kind === 'compra_investimento' ? 'compra' : 'venda' };
        const ticker = normalize(requireText(item.ativo, 'ativo', 60));
        const key = [ticker, kind, parseValue(item.valor), parseDate(item.data, 'data') ?? todayIn(now)].join('|');
        if (trades.has(key)) throw new ToolError('Há outra operação igual no mesmo dia neste extrato. Junte numa linha só.');
        trades.add(key);
        // Venda de um ativo que uma linha anterior deste extrato ainda vai criar.
        if (args.operacao === 'venda' && newTickers.has(ticker)) continue;
        const plan = await planTrade(repo, args, now, newTickers);
        if (plan.isNew) newTickers.add(ticker);
        else {
          // O banco costuma mostrar a liquidação dias depois do negócio.
          const near = (await repo.assetTrades(plan.asset.id)).find(t => t.type === plan.trade.type
            && Number(t.value) === plan.trade.value
            && Math.abs(Date.parse(tradeDay(t.date)) - Date.parse(plan.date)) <= 4 * 86_400_000);
          if (near) {
            entry.situacao = 'conferir';
            entry.motivo = `Já há uma ${args.operacao} de mesmo valor em ${tradeDay(near.date)}. Pode ser a mesma, vista na liquidação.`;
          }
        }
      } else if (kind === 'pagar_conta') {
        const tx = await repo.transaction(requireText(item.id, 'id', 80));
        if (!tx) throw new ToolError('Não encontrei a conta com esse id.');
        if (tx.payment_status === 'paid') { entry.situacao = 'ja_existe'; entry.motivo = 'Essa conta já está paga.'; }
        else if (!openMonths.has(tx.month_id)) throw new ToolError('O mês dessa conta está fechado.');
        else if (used.has(tx.id)) throw new ToolError('Outra linha deste extrato já paga essa conta.');
        used.add(tx.id);
        if (item.valor !== undefined) parseValue(item.valor);
      } else if (kind === 'despesa' || kind === 'receita') {
        const type = kind === 'despesa' ? 'expense' : 'income';
        // Uma linha do extrato já aconteceu: despesa fora do cartão entra como paga.
        const { row, month } = await planEntry(repo, { ...item, pago: item.pago ?? true }, now, type);
        if (!cache.has(month.id)) cache.set(month.id, await repo.monthTransactions(month.id));
        const inMonth = cache.get(month.id)!.filter(t => t.type === type
          && (t.section === 'cartao') === (row.section === 'cartao') && !used.has(t.id));
        const description = row.description;
        const sameValue = (t: TxRow) => Number(t.value) === row.value;
        const sameText = (t: TxRow) => similar(t.description, description);
        const paidDay = parseDate(item.data, 'data');

        const duplicate = inMonth.find(t => sameValue(t) && t.payment_status !== 'pending' && t.payment_status !== 'previsto'
          && (sameText(t) || t.date === paidDay));
        if (duplicate) {
          used.add(duplicate.id);
          entry.situacao = 'ja_existe';
          entry.parecidos = [view(duplicate, month.month)];
          continue;
        }
        const isCardBill = /fatura|cartao/.test(normalize(description));
        const bills = row.section === 'cartao' || type === 'income' ? [] : openBills.filter(t =>
          openMonths.has(t.month_id) && !used.has(t.id) && (monthName.get(t.month_id) ?? '9999') <= month.month
          && (sameValue(t) || sameText(t) || (isCardBill && /cartao/.test(normalize(t.category ?? '')))));
        const near = bills.length ? bills : inMonth.filter(t => sameValue(t));
        if (near.length) {
          entry.situacao = 'conferir';
          entry.motivo = bills.length
            ? 'Parece uma conta que já está no InvestMap em aberto. Se for, use tipo "pagar_conta" com o id dela.'
            : 'Já há um lançamento com o mesmo valor neste mês.';
          entry.parecidos = near.slice(0, 3).map(t => view(t, monthName.get(t.month_id) ?? month.month));
        }
      } else {
        throw new ToolError('"tipo" precisa ser despesa, receita, pagar_conta, compra_investimento ou venda_investimento.');
      }
    } catch (err) {
      if (!(err instanceof ToolError)) throw err;
      entry.situacao = err instanceof AlreadyExists ? 'ja_existe' : 'erro';
      entry.motivo = err.message;
    }
  }
  // "forcar": a pessoa olhou e disse que é outro lançamento mesmo.
  for (const e of out) {
    const forceable = e.item.tipo === 'despesa' || e.item.tipo === 'receita';
    if (e.item.forcar === true && (e.situacao === 'conferir' || (forceable && e.situacao === 'ja_existe'))) {
      e.situacao = 'novo';
    }
  }
  return out;
}

async function write(repo: FinanceRepo, item: Args, now: Date, newTickers: Set<string>) {
  switch (item.tipo) {
    case 'despesa':
    case 'receita':
      return lancar(repo, { ...item, pago: item.pago ?? true, permitir_duplicado: true }, now,
        item.tipo === 'despesa' ? 'expense' : 'income');
    case 'pagar_conta':
      return marcarComoPago(repo, { id: item.id, valor: item.valor, data_pagamento: item.data }, now);
    default: {
      const result = await lancarInvestimento(repo,
        { ...item, operacao: item.tipo === 'compra_investimento' ? 'compra' : 'venda' }, now, newTickers);
      newTickers.add(normalize(String(item.ativo)));
      return result;
    }
  }
}

const count = (list: Checked[], s: State) => list.filter(e => e.situacao === s).length;

export async function importarExtrato(repo: FinanceRepo, args: Args, now: Date) {
  const items = args.itens;
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ITEMS
    || items.some(i => !i || typeof i !== 'object')) {
    throw new ToolError(`"itens" precisa ter de 1 a ${MAX_ITEMS} linhas do extrato.`);
  }
  const code = await fingerprint(items);
  const confirm = args.confirmar === true;
  if (confirm && args.codigo_previa !== code) {
    throw new ToolError('Faça a prévia primeiro (confirmar=false), mostre à pessoa e confirme com o mesmo "itens" e o codigo_previa.');
  }
  const checked = await check(repo, items as Args[], now);
  const report = (e: Checked) => ({
    linha: e.linha, situacao: e.situacao, descricao: e.item.descricao ?? e.item.ativo ?? e.item.id,
    valor: e.item.valor, data: e.item.data,
    ...(e.motivo ? { motivo: e.motivo } : {}), ...(e.parecidos ? { parecidos: e.parecidos } : {}),
  });

  if (!confirm) {
    return {
      previa: true,
      nada_foi_gravado: true,
      resumo: { novos: count(checked, 'novo'), ja_existem: count(checked, 'ja_existe'), conferir: count(checked, 'conferir'), com_erro: count(checked, 'erro') },
      codigo_previa: code,
      linhas: checked.map(report),
      proximo_passo: 'Mostre a prévia à pessoa. Só grave com o sim dela. Se mudar alguma linha, faça outra prévia.',
    };
  }

  const gravados: object[] = [];
  const naoGravados = checked.filter(e => e.situacao !== 'novo').map(report);
  const newTickers = new Set<string>();
  // Em ordem de data, compras antes de vendas, para o custo ficar certo.
  const queue = checked.filter(e => e.situacao === 'novo').sort((a, b) =>
    String(a.item.data ?? '9999').localeCompare(String(b.item.data ?? '9999'))
    || Number(a.item.tipo === 'venda_investimento') - Number(b.item.tipo === 'venda_investimento'));
  for (const entry of queue) {
    try {
      gravados.push({ linha: entry.linha, ...(await write(repo, entry.item, now, newTickers)) });
    } catch (err) {
      naoGravados.push({
        ...report(entry), situacao: 'erro',
        motivo: err instanceof ToolError ? err.message : 'Erro ao gravar. Confira no app antes de repetir.',
      });
    }
  }
  return { gravados: gravados.length, nao_gravados: naoGravados.length, detalhes: gravados, pendentes: naoGravados };
}
