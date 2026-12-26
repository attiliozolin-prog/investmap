/** As ferramentas que o Claude enxerga. */
import {
  apagarLancamento, contasAPagar, editarLancamento, lancar, listarApagados,
  listarLancamentos, marcarComoPago, restaurarApagado, type Args,
} from './finance';
import { apagarInvestimento, lancarInvestimento, listarInvestimentos } from './investments';
import { importarExtrato, MAX_ITEMS } from './statement';
import type { FinanceRepo } from './repo';

const str = (description: string) => ({ type: 'string', description });
const num = (description: string) => ({ type: 'number', description });
const bool = (description: string) => ({ type: 'boolean', description });
const oneOf = (values: string[], description: string) => ({ type: 'string', enum: values, description });
const object = (properties: object, required: string[] = []) => ({ type: 'object', properties, required });

const ENTRY = {
  descricao: str('Nome do lançamento, como deve aparecer no app.'),
  valor: num('Valor em reais, ex.: 129.9'),
  data: str('AAAA-MM-DD. Padrão: hoje. Em conta recorrente não paga, vale o vencimento.'),
  mes: str('AAAA-MM do mês no InvestMap. Padrão: o mês da data.'),
  observacao: str('Observação opcional.'),
};
const DUPLICATE = { permitir_duplicado: bool('Só use depois que a pessoa confirmar que é outro lançamento igual.') };
const EXPENSE = {
  categoria: str('Categoria existente no InvestMap.'),
  secao: oneOf(['extra', 'recorrente', 'cartao'], 'extra (avulsa, padrão), recorrente (conta mensal) ou cartao (compra dentro da fatura).'),
  pago: bool('Se já foi paga.'),
  dia_vencimento: num('Obrigatório em conta recorrente (1 a 31).'),
  cpf_cnpj: oneOf(['CPF', 'CNPJ'], 'Só em conta recorrente. Padrão: CPF.'),
  cartao: str('Nome do cartão, só em secao=cartao.'),
};
const TRADE = {
  ativo: str('Ticker ou nome do ativo como está na carteira, ex.: PETR4, Tesouro Selic.'),
  quantidade: num('Cotas ou ações. Obrigatório em ativo controlado por quantidade.'),
  custo: num('Só em venda de ativo sem quantidade: quanto foi aplicado na parte resgatada.'),
  categoria_carteira: str('Só para ativo que ainda não existe: categoria da carteira escolhida pela pessoa.'),
};

interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: object;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean };
  run(repo: FinanceRepo, args: Args, now: Date): Promise<object>;
}

const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const destructive = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

export const TOOLS: Tool[] = [
  {
    name: 'contas_a_pagar',
    title: 'Contas vencidas e a vencer',
    description: 'Contas recorrentes em aberto: as vencidas e as que vencem nos próximos dias. O vencimento é o dia_vencimento dentro do mês, não o campo data.',
    inputSchema: object({ dias: num('Janela de "a vencer", em dias. Padrão 7.') }),
    annotations: read,
    run: contasAPagar,
  },
  {
    name: 'listar_lancamentos',
    title: 'Lançamentos do mês',
    description: 'Lista despesas e receitas de um mês (padrão: o mês atual), com id, status e categoria.',
    inputSchema: object({ mes: str('AAAA-MM. Padrão: mês atual.'), busca: str('Filtra por descrição ou categoria.') }),
    annotations: read,
    run: listarLancamentos,
  },
  {
    name: 'listar_categorias',
    title: 'Categorias',
    description: 'Categorias de despesa que existem no InvestMap.',
    inputSchema: object({}),
    annotations: read,
    run: async repo => ({ categorias: (await repo.categories()).sort((a, b) => a.localeCompare(b, 'pt-BR')) }),
  },
  {
    name: 'listar_investimentos',
    title: 'Carteira',
    description: 'Ativos e categorias da carteira. Com "ativo", mostra as operações dele com id.',
    inputSchema: object({ ativo: str('Opcional: um ativo.') }),
    annotations: read,
    run: listarInvestimentos,
  },
  {
    name: 'importar_extrato',
    title: 'Lançar um extrato',
    description:
      `Várias linhas de um extrato ou fatura de uma vez (até ${MAX_ITEMS}). Sempre chame primeiro com confirmar=false ` +
      '(não grava nada), mostre a prévia à pessoa e só grave com o sim dela, repetindo os mesmos itens com o codigo_previa. ' +
      'Regras: aplicação e resgate são compra_investimento e venda_investimento, nunca despesa ou receita. ' +
      'Pagamento de conta que já está em aberto é pagar_conta. Transferência entre contas da própria pessoa não é lançada: pergunte se houver dúvida. ' +
      'Itens da fatura do cartão usam secao=cartao; o pagamento da fatura é pagar_conta da conta do cartão.',
    inputSchema: object({
      itens: {
        type: 'array',
        items: object({
          tipo: oneOf(['despesa', 'receita', 'pagar_conta', 'compra_investimento', 'venda_investimento'], 'O que a linha é.'),
          ...ENTRY,
          ...EXPENSE,
          ...TRADE,
          id: str('Só em pagar_conta: id da conta.'),
          forcar: bool('Grava mesmo parecendo repetido. Só depois que a pessoa confirmar.'),
        }, ['tipo']),
      },
      confirmar: bool('false (padrão) = prévia. true = gravar.'),
      codigo_previa: str('Código devolvido pela prévia.'),
    }, ['itens']),
    annotations: write,
    run: importarExtrato,
  },
  {
    name: 'lancar_despesa',
    title: 'Lançar despesa',
    description: 'Cria uma despesa. Use uma categoria existente e diga à pessoa qual foi usada. Não invente dados que ela não informou.',
    inputSchema: object({ ...ENTRY, ...EXPENSE, ...DUPLICATE }, ['descricao', 'valor', 'categoria']),
    annotations: write,
    run: (repo, args, now) => lancar(repo, args, now, 'expense'),
  },
  {
    name: 'lancar_receita',
    title: 'Lançar receita',
    description: 'Cria uma receita. Não invente dados que a pessoa não informou.',
    inputSchema: object({ ...ENTRY, ...DUPLICATE }, ['descricao', 'valor']),
    annotations: write,
    run: (repo, args, now) => lancar(repo, args, now, 'income'),
  },
  {
    name: 'lancar_investimento',
    title: 'Lançar compra ou venda',
    description: 'Aplicação (compra) ou resgate (venda) na carteira. Atualiza a posição e, na venda, o imposto, como o app. Não lance também como despesa.',
    inputSchema: object({
      operacao: oneOf(['compra', 'venda'], 'compra = aplicação; venda = resgate.'),
      ...TRADE,
      valor: num('Valor total em reais.'),
      data: str('AAAA-MM-DD. Padrão: hoje.'),
      observacao: str('Observação opcional.'),
    }, ['operacao', 'ativo', 'valor']),
    annotations: write,
    run: (repo, args, now) => lancarInvestimento(repo, args, now),
  },
  {
    name: 'marcar_como_pago',
    title: 'Marcar como pago',
    description: 'Marca uma conta recorrente ou gasto extra em aberto como Pago. Pegue o id em contas_a_pagar ou listar_lancamentos.',
    inputSchema: object({
      id: str('id do lançamento.'),
      data_pagamento: str('AAAA-MM-DD. Padrão: hoje.'),
      valor: num('Informe se o valor pago foi diferente do lançado.'),
    }, ['id']),
    annotations: write,
    run: marcarComoPago,
  },
  {
    name: 'editar_lancamento',
    title: 'Corrigir lançamento',
    description: 'Corrige um lançamento. Informe só o que muda.',
    inputSchema: object({
      id: str('id do lançamento.'),
      ...ENTRY,
      categoria: str('Categoria existente.'),
      dia_vencimento: num('1 a 31, só em conta recorrente.'),
      status: oneOf(['pago', 'pendente'], 'Novo status.'),
    }, ['id']),
    annotations: destructive,
    run: editarLancamento,
  },
  {
    name: 'apagar_lancamento',
    title: 'Apagar lançamento',
    description: 'Apaga um lançamento errado, guardando cópia. Chame sem confirmado para ver o que será apagado; use confirmado=true só depois do sim da pessoa para esse lançamento.',
    inputSchema: object({ id: str('id do lançamento.'), confirmado: bool('A pessoa confirmou.') }, ['id']),
    annotations: destructive,
    run: apagarLancamento,
  },
  {
    name: 'apagar_investimento',
    title: 'Desfazer compra ou venda',
    description: 'Desfaz uma operação lançada pelo conector, guardando cópia. Chame sem confirmado primeiro; confirmado=true só depois do sim da pessoa.',
    inputSchema: object({ id: str('id da operação (listar_investimentos).'), confirmado: bool('A pessoa confirmou.') }, ['id']),
    annotations: destructive,
    run: apagarInvestimento,
  },
  {
    name: 'listar_apagados',
    title: 'Lixeira',
    description: 'O que o conector apagou.',
    inputSchema: object({}),
    annotations: read,
    run: listarApagados,
  },
  {
    name: 'restaurar_apagado',
    title: 'Desfazer exclusão',
    description: 'Traz de volta um lançamento apagado pelo conector.',
    inputSchema: object({ id_na_lixeira: str('id em listar_apagados.') }, ['id_na_lixeira']),
    annotations: write,
    run: restaurarApagado,
  },
];
