import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lancamentosDoProximoMes, proximoMes, receitasDoProximoMes } from '../src/domain/virada.ts';
import type { Lancamento, Receita } from '../src/domain/calculos.ts';

const base = { faturaId: 1, data: '2026-01-10', categoriaId: null as number | null };

test('virada: recorrente fica, parcelado avança, o que termina sai, tudo volta a pendente', () => {
  const lancamentos: Lancamento[] = [
    { ...base, id: 1, descricao: 'assinatura', valorCentavos: 2990, parcelaAtual: null, totalParcelas: null, pago: true },
    { ...base, id: 2, descricao: 'à vista', valorCentavos: 5000, parcelaAtual: 1, totalParcelas: 1, pago: false },
    { ...base, categoriaId: 7, id: 3, descricao: 'parcelado', valorCentavos: 10000, parcelaAtual: 2, totalParcelas: 6, pago: true },
    { ...base, id: 4, descricao: 'última', valorCentavos: 7000, parcelaAtual: 3, totalParcelas: 3, pago: false },
  ];

  assert.deepEqual(lancamentosDoProximoMes(lancamentos), [
    { descricao: 'assinatura', valorCentavos: 2990, parcelaAtual: null, totalParcelas: null, data: '2026-01-10', pago: false, categoriaId: null },
    { descricao: 'parcelado', valorCentavos: 10000, parcelaAtual: 3, totalParcelas: 6, data: '2026-01-10', pago: false, categoriaId: 7 },
  ]);
});

test('virada: só receitas recorrentes passam, como a receber', () => {
  const receitas: Receita[] = [
    { id: 1, competenciaId: 1, descricao: 'salário', valorCentavos: 300000, recorrente: true, recebido: true },
    { id: 2, competenciaId: 1, descricao: 'extra', valorCentavos: 20000, recorrente: false, recebido: true },
  ];
  assert.deepEqual(receitasDoProximoMes(receitas), [
    { descricao: 'salário', valorCentavos: 300000, recorrente: true, recebido: false },
  ]);
});

test('próximo mês vira o ano em dezembro', () => {
  assert.equal(proximoMes('2025-12'), '2026-01');
  assert.equal(proximoMes('2026-01'), '2026-02');
  assert.equal(proximoMes('2026-09'), '2026-10');
});
