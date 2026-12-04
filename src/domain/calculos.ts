// Regras de cálculo da planilha (docs/modelo-da-planilha.md, seção 6),
// com as decisões tomadas para o código:
// - parcelas guardadas como "parcela atual / total" (recorrente = ambos null);
// - listas com fatura paga ficam fora dos gastos totais E dos diminutivos;
// - todo valor em centavos inteiros.

export interface Lancamento {
  id: number;
  faturaId: number;
  descricao: string;
  valorCentavos: number;
  parcelaAtual: number | null;
  totalParcelas: number | null;
  data: string | null;
  pago: boolean;
  categoriaId: number | null;
}

export interface Receita {
  id: number;
  competenciaId: number;
  descricao: string;
  valorCentavos: number;
  recorrente: boolean;
  recebido: boolean;
}

export interface FaturaComLancamentos {
  id: number;
  listaId: number;
  paga: boolean;
  lancamentos: Lancamento[];
}

export function ehRecorrente(l: Pick<Lancamento, 'totalParcelas'>): boolean {
  return l.totalParcelas === null;
}

/** Parcelas que faltam pagar, contando a do mês (coluna C da planilha). Recorrente = 0. */
export function parcelasRestantes(l: Pick<Lancamento, 'parcelaAtual' | 'totalParcelas'>): number {
  if (l.totalParcelas === null || l.parcelaAtual === null) return 0;
  return l.totalParcelas - l.parcelaAtual + 1;
}

/** Lançamento que acaba neste mês: à vista ou última parcela (coluna C = 1 na planilha). */
export function terminaNoMes(l: Pick<Lancamento, 'parcelaAtual' | 'totalParcelas'>): boolean {
  return parcelasRestantes(l) === 1;
}

const soma = (valores: number[]) => valores.reduce((a, b) => a + b, 0);

/** Célula B1 de cada lista: soma do que ainda não foi pago. */
export function pendente(lancamentos: Lancamento[]): number {
  return soma(lancamentos.filter((l) => !l.pago).map((l) => l.valorCentavos));
}

/** Célula D1 de cada lista: valor × parcelas restantes, pagos ou não. */
export function saldoParcelado(lancamentos: Lancamento[]): number {
  return soma(lancamentos.map((l) => l.valorCentavos * parcelasRestantes(l)));
}

/** Célula F1 de cada lista: o que está pendente e não se repete no mês seguinte. */
export function diminutivo(lancamentos: Lancamento[]): number {
  return soma(lancamentos.filter((l) => !l.pago && terminaNoMes(l)).map((l) => l.valorCentavos));
}

export interface ResumoFatura {
  faturaId: number;
  listaId: number;
  paga: boolean;
  pendente: number;
  saldoParcelado: number;
  diminutivo: number;
}

export interface ResumoCompetencia {
  faturas: ResumoFatura[];
  /** Geral!H1 "Gastos Total Mensais" */
  gastosTotais: number;
  /** Geral!B15: receitas ainda não recebidas */
  aReceber: number;
  /** Geral!C15: receitas já recebidas */
  recebido: number;
  /** Geral!F15 "Resultante esperados para gastos mensais" */
  resultanteEsperado: number;
  /** Geral!H15 "Diminutivos mensais" */
  diminutivos: number;
  /** Geral!J15 "Gastos futuros esperados" */
  gastosFuturos: number;
}

export function resumir(faturas: FaturaComLancamentos[], receitas: Receita[]): ResumoCompetencia {
  const resumos: ResumoFatura[] = faturas.map((f) => ({
    faturaId: f.id,
    listaId: f.listaId,
    paga: f.paga,
    pendente: pendente(f.lancamentos),
    saldoParcelado: saldoParcelado(f.lancamentos),
    diminutivo: diminutivo(f.lancamentos),
  }));
  const abertas = resumos.filter((r) => !r.paga);
  const gastosTotais = soma(abertas.map((r) => r.pendente));
  const diminutivos = soma(abertas.map((r) => r.diminutivo));
  const aReceber = soma(receitas.filter((r) => !r.recebido).map((r) => r.valorCentavos));
  const recebido = soma(receitas.filter((r) => r.recebido).map((r) => r.valorCentavos));
  return {
    faturas: resumos,
    gastosTotais,
    aReceber,
    recebido,
    resultanteEsperado: aReceber - gastosTotais,
    diminutivos,
    gastosFuturos: gastosTotais - diminutivos,
  };
}
