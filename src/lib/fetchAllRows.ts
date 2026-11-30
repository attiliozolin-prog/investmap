/**
 * Lê uma consulta inteira do Supabase, página por página.
 *
 * A API devolve no máximo 1.000 linhas por requisição e não avisa quando
 * corta: o que passa disso simplesmente não chega. Foi assim que lançamentos
 * recentes "sumiram" da tela mesmo estando salvos no banco.
 *
 * A consulta passada precisa ter ordem estável (terminando em uma coluna
 * única, como `id`), senão páginas diferentes podem repetir ou pular linhas.
 */

const PAGE_SIZE = 1000;

type PageResult<T, E> = { data: T[] | null; error: E | null };

export async function fetchAllRows<T, E>(
  fetchPage: (from: number, to: number) => PromiseLike<PageResult<T, E>>,
): Promise<PageResult<T, E>> {
  const rows: T[] = [];

  while (true) {
    const { data, error } = await fetchPage(rows.length, rows.length + PAGE_SIZE - 1);
    // Resultado parcial seria o mesmo problema de novo: ou vem tudo, ou é erro.
    if (error) return { data: null, error };
    // Só para na página vazia: se o limite do servidor for menor que PAGE_SIZE,
    // uma página "curta" não significa que acabou.
    if (!data || data.length === 0) return { data: rows, error: null };
    rows.push(...data);
  }
}
