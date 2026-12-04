import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  diminutivo,
  parcelasRestantes,
  pendente,
  resumir,
  saldoParcelado,
  terminaNoMes,
} from '../src/domain/calculos.ts';
import type { Lancamento, Receita } from '../src/domain/calculos.ts';

let seq = 0;
function lanc(valorCentavos: number, parcelas: [number, number] | null, pago = false, faturaId = 1): Lancamento {
  return {
    id: ++seq,
    faturaId,
    descricao: `item ${seq}`,
    valorCentavos,
    parcelaAtual: parcelas ? parcelas[0] : null,
    totalParcelas: parcelas ? parcelas[1] : null,
    data: null,
    categoriaId: null,
    pago,
  };
}

function rec(valorCentavos: number, recebido = false, recorrente = false): Receita {
  return { id: ++seq, competenciaId: 1, descricao: `receita ${seq}`, valorCentavos, recorrente, recebido };
}

test('parcelas restantes contam a do mês; recorrente = 0', () => {
  assert.equal(parcelasRestantes(lanc(100, null)), 0);
  assert.equal(parcelasRestantes(lanc(100, [1, 1])), 1);
  assert.equal(parcelasRestantes(lanc(100, [3, 10])), 8);
  assert.equal(parcelasRestantes(lanc(100, [10, 10])), 1);
});

test('termina no mês: à vista ou última parcela, nunca recorrente', () => {
  assert.equal(terminaNoMes(lanc(100, [1, 1])), true);
  assert.equal(terminaNoMes(lanc(100, [6, 6])), true);
  assert.equal(terminaNoMes(lanc(100, [5, 6])), false);
  assert.equal(terminaNoMes(lanc(100, null)), false);
});

test('pendente soma só o que não foi pago (B1)', () => {
  assert.equal(pendente([lanc(1000, null), lanc(500, [1, 1], true), lanc(250, [2, 3])]), 1250);
});

test('saldo parcelado = valor × parcelas restantes, pagos inclusive (D1)', () => {
  // 1000×0 + 500×1 + 250×2
  assert.equal(saldoParcelado([lanc(1000, null), lanc(500, [1, 1], true), lanc(250, [2, 3])]), 1000);
});

test('diminutivo = pendentes que terminam no mês (F1)', () => {
  const itens = [lanc(1000, null), lanc(500, [1, 1]), lanc(300, [4, 4]), lanc(200, [1, 1], true), lanc(250, [2, 3])];
  assert.equal(diminutivo(itens), 800);
});

test('resumo reproduz os indicadores da aba Geral', () => {
  const fixas = { id: 1, listaId: 1, paga: false, lancamentos: [lanc(15000, null), lanc(4000, null, true)] };
  const cartaoA = { id: 2, listaId: 2, paga: false, lancamentos: [lanc(10000, [1, 1]), lanc(5000, [2, 6]), lanc(990, null)] };
  const cartaoB = { id: 3, listaId: 3, paga: false, lancamentos: [lanc(2000, [1, 1], true)] };
  const receitas = [rec(300000), rec(50000), rec(200000, true)];

  const r = resumir([fixas, cartaoA, cartaoB], receitas);

  assert.deepEqual(
    r.faturas.map((f) => [f.pendente, f.saldoParcelado, f.diminutivo]),
    [
      [15000, 0, 0],
      [15990, 10000 + 5000 * 5, 10000],
      [0, 2000, 0],
    ],
  );
  assert.equal(r.gastosTotais, 30990); // H1
  assert.equal(r.aReceber, 350000); // B15
  assert.equal(r.recebido, 200000); // C15
  assert.equal(r.resultanteEsperado, 350000 - 30990); // F15
  assert.equal(r.diminutivos, 10000); // H15
  assert.equal(r.gastosFuturos, 30990 - 10000); // J15
});

test('fatura paga sai dos gastos totais e também dos diminutivos', () => {
  const aberta = { id: 1, listaId: 1, paga: false, lancamentos: [lanc(1000, [1, 1])] };
  const paga = { id: 2, listaId: 2, paga: true, lancamentos: [lanc(5000, [1, 1])] };

  const r = resumir([aberta, paga], []);

  assert.equal(r.gastosTotais, 1000);
  assert.equal(r.diminutivos, 1000);
  assert.equal(r.gastosFuturos, 0);
  // o resumo da própria lista continua mostrando os valores dela
  assert.equal(r.faturas[1].pendente, 5000);
});

test('recebido e a receber cobrem todas as receitas, sem limite de linhas', () => {
  const receitas = Array.from({ length: 100 }, (_, i) => rec(100, i % 2 === 0));
  const r = resumir([], receitas);
  assert.equal(r.recebido, 5000);
  assert.equal(r.aReceber, 5000);
});
