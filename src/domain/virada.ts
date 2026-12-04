// Virada de mês (docs/modelo-da-planilha.md, seção 5), que na planilha é feita à mão.
import { ehRecorrente, terminaNoMes } from './calculos.ts';
import type { Lancamento, Receita } from './calculos.ts';

export type NovoLancamento = Omit<Lancamento, 'id' | 'faturaId'>;
export type NovaReceita = Omit<Receita, 'id' | 'competenciaId'>;

/**
 * Lançamentos que passam para o mês seguinte:
 * recorrentes continuam, parcelados avançam uma parcela, os que terminam saem.
 * Tudo volta a pendente.
 */
export function lancamentosDoProximoMes(lancamentos: Lancamento[]): NovoLancamento[] {
  return lancamentos
    .filter((l) => !terminaNoMes(l))
    .map((l) => ({
      descricao: l.descricao,
      valorCentavos: l.valorCentavos,
      parcelaAtual: ehRecorrente(l) ? null : l.parcelaAtual! + 1,
      totalParcelas: l.totalParcelas,
      data: l.data,
      pago: false,
      categoriaId: l.categoriaId,
    }));
}

/** Só as receitas recorrentes passam para o mês seguinte, como "a receber". */
export function receitasDoProximoMes(receitas: Receita[]): NovaReceita[] {
  return receitas
    .filter((r) => r.recorrente)
    .map((r) => ({
      descricao: r.descricao,
      valorCentavos: r.valorCentavos,
      recorrente: true,
      recebido: false,
    }));
}

/** "2025-12" -> "2026-01" */
export function proximoMes(mes: string): string {
  const [ano, m] = mes.split('-').map(Number);
  return m === 12 ? `${ano + 1}-01` : `${ano}-${String(m + 1).padStart(2, '0')}`;
}
