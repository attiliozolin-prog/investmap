import { describe, expect, it, vi } from 'vitest';
import { fetchAllRows } from './fetchAllRows';

/** Simula a API: respeita o intervalo pedido e o teto de linhas do servidor. */
function fakeServer(total: number, maxRows = 1000) {
  const table = Array.from({ length: total }, (_, i) => i);
  return vi.fn(async (from: number, to: number) => ({
    data: table.slice(from, Math.min(to + 1, from + maxRows)),
    error: null,
  }));
}

describe('fetchAllRows', () => {
  it('traz todas as linhas além do limite de 1.000', async () => {
    const { data, error } = await fetchAllRows(fakeServer(1084));
    expect(error).toBeNull();
    expect(data).toEqual(Array.from({ length: 1084 }, (_, i) => i));
  });

  it('não corta quando o limite do servidor é menor que a página', async () => {
    const { data } = await fetchAllRows(fakeServer(1200, 500));
    expect(data).toHaveLength(1200);
  });

  it('devolve lista vazia para tabela vazia', async () => {
    const server = fakeServer(0);
    expect(await fetchAllRows(server)).toEqual({ data: [], error: null });
    expect(server).toHaveBeenCalledTimes(1);
  });

  it('falha por inteiro se uma página falhar', async () => {
    const server = vi.fn(async (from: number) =>
      from === 0
        ? { data: [1, 2, 3], error: null }
        : { data: null, error: 'sem conexão' },
    );
    expect(await fetchAllRows(server)).toEqual({ data: null, error: 'sem conexão' });
  });
});
