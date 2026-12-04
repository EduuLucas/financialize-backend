import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abrirBanco } from '../src/db.ts';
import { construirApp } from '../src/app.ts';
import type { InjectOptions } from 'fastify';

/** Cria um app, cadastra um usuário e devolve um cliente que já manda o token dele. */
async function novoApp() {
  const app = construirApp(abrirBanco(':memory:'), { permitirCadastro: true });
  const r = await app.inject({
    method: 'POST',
    url: '/cadastro',
    payload: { nome: 'Ana', email: 'ana@exemplo.com', senha: 'senha-da-ana' },
  });
  const token = JSON.parse(r.body).token as string;
  return {
    inject: (o: InjectOptions) => app.inject({ ...o, headers: { ...o.headers, authorization: `Bearer ${token}` } }),
    close: () => app.close(),
  };
}

test('fluxo completo: listas, mês, lançamentos, receitas, resumo e virada', async () => {
  const app = await novoApp();
  const json = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
    const r = await app.inject({ method, url, payload });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : undefined };
  };

  // A lista de contas fixas já existe; cria um cartão.
  const listas = await json('GET', '/listas');
  assert.deepEqual(listas.body, [{ id: 1, nome: 'Contas fixas', tipo: 'fixas' }]);
  const cartao = await json('POST', '/listas', { nome: 'Cartão X', tipo: 'cartao' });
  assert.equal(cartao.status, 201);

  const mes = await json('POST', '/competencias', { mes: '2026-01' });
  assert.equal(mes.status, 201);
  assert.equal((await json('POST', '/competencias', { mes: '2026-01' })).status, 409);

  let detalhe = await json('GET', `/competencias/${mes.body.id}`);
  const [faturaFixas, faturaCartao] = detalhe.body.faturas;
  assert.equal(faturaFixas.lista.nome, 'Contas fixas');
  assert.equal(faturaCartao.lista.nome, 'Cartão X');

  await json('POST', `/faturas/${faturaFixas.id}/lancamentos`, { descricao: 'aluguel', valorCentavos: 100000 });
  await json('POST', `/faturas/${faturaCartao.id}/lancamentos`, {
    descricao: 'compra', valorCentavos: 20000, parcelaAtual: 1, totalParcelas: 1,
  });
  const parcelado = await json('POST', `/faturas/${faturaCartao.id}/lancamentos`, {
    descricao: 'tv', valorCentavos: 15000, parcelaAtual: 2, totalParcelas: 4, data: '2026-01-15',
  });
  assert.equal(parcelado.status, 201);
  await json('POST', `/competencias/${mes.body.id}/receitas`, { descricao: 'salário', valorCentavos: 400000, recorrente: true });
  await json('POST', `/competencias/${mes.body.id}/receitas`, { descricao: 'bico', valorCentavos: 30000 });

  detalhe = await json('GET', `/competencias/${mes.body.id}`);
  assert.deepEqual(detalhe.body.resumo.faturas.map((f: { pendente: number }) => f.pendente), [100000, 35000]);
  assert.equal(detalhe.body.resumo.gastosTotais, 135000);
  assert.equal(detalhe.body.resumo.aReceber, 430000);
  assert.equal(detalhe.body.resumo.resultanteEsperado, 295000);
  assert.equal(detalhe.body.resumo.diminutivos, 20000);
  assert.equal(detalhe.body.resumo.gastosFuturos, 115000);

  // Marcar coisas como pagas/recebidas muda os totais.
  const salario = detalhe.body.receitas[0];
  assert.equal((await json('PATCH', `/receitas/${salario.id}`, { recebido: true })).status, 204);
  assert.equal((await json('PATCH', `/faturas/${faturaCartao.id}`, { paga: true })).status, 204);
  detalhe = await json('GET', `/competencias/${mes.body.id}`);
  assert.equal(detalhe.body.resumo.recebido, 400000);
  assert.equal(detalhe.body.resumo.aReceber, 30000);
  assert.equal(detalhe.body.resumo.gastosTotais, 100000);
  assert.equal(detalhe.body.resumo.diminutivos, 0);

  // Virada de mês.
  const proximo = await json('POST', `/competencias/${mes.body.id}/proxima`);
  assert.equal(proximo.status, 201);
  assert.equal(proximo.body.mes, '2026-02');
  assert.equal((await json('POST', `/competencias/${mes.body.id}/proxima`)).status, 409);

  const fev = await json('GET', `/competencias/${proximo.body.id}`);
  const nomes = fev.body.faturas.map((f: { lista: { nome: string }; paga: boolean; lancamentos: { descricao: string; parcelaAtual: number | null }[] }) => ({
    lista: f.lista.nome,
    paga: f.paga,
    itens: f.lancamentos.map((l) => [l.descricao, l.parcelaAtual]),
  }));
  assert.deepEqual(nomes, [
    { lista: 'Contas fixas', paga: false, itens: [['aluguel', null]] },
    { lista: 'Cartão X', paga: false, itens: [['tv', 3]] },
  ]);
  assert.deepEqual(fev.body.receitas.map((r: { descricao: string; recebido: boolean }) => [r.descricao, r.recebido]), [['salário', false]]);

  // O mês anterior fica intacto (histórico).
  const jan = await json('GET', `/competencias/${mes.body.id}`);
  assert.equal(jan.body.faturas[1].lancamentos.length, 2);
  assert.equal(jan.body.faturas[1].paga, true);

  // Lista criada depois aparece com fatura vazia nos meses existentes.
  await json('POST', '/listas', { nome: 'Cartão Y' });
  const comNova = await json('GET', `/competencias/${proximo.body.id}`);
  assert.equal(comNova.body.faturas.length, 3);

  await app.close();
});

test('validação de parcelas e dados', async () => {
  const app = await novoApp();
  const mes = JSON.parse((await app.inject({ method: 'POST', url: '/competencias', payload: { mes: '2026-03' } })).body);
  const detalhe = JSON.parse((await app.inject({ method: 'GET', url: `/competencias/${mes.id}` })).body);
  const fatura = detalhe.faturas[0].id;
  const post = (payload: object) => app.inject({ method: 'POST', url: `/faturas/${fatura}/lancamentos`, payload });

  assert.equal((await post({ descricao: 'x', valorCentavos: 100, parcelaAtual: 2 })).statusCode, 400);
  assert.equal((await post({ descricao: 'x', valorCentavos: 100, parcelaAtual: 5, totalParcelas: 3 })).statusCode, 400);
  assert.equal((await post({ descricao: 'x', valorCentavos: 1.5 })).statusCode, 400);
  assert.equal((await post({ descricao: '', valorCentavos: 100 })).statusCode, 400);
  assert.equal((await post({ descricao: 'x', valorCentavos: 100, data: 'ontem' })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/competencias', payload: { mes: '2026-13' } })).statusCode, 400);

  const ok = JSON.parse((await post({ descricao: 'x', valorCentavos: 100, parcelaAtual: 1, totalParcelas: 3 })).body);
  // Mudar só a parcela atual para além do total é recusado.
  assert.equal((await app.inject({ method: 'PATCH', url: `/lancamentos/${ok.id}`, payload: { parcelaAtual: 4 } })).statusCode, 400);
  // Virar recorrente (as duas nulas) é aceito.
  assert.equal(
    (await app.inject({ method: 'PATCH', url: `/lancamentos/${ok.id}`, payload: { parcelaAtual: null, totalParcelas: null } })).statusCode,
    204,
  );
  assert.equal((await app.inject({ method: 'PATCH', url: '/lancamentos/999', payload: { pago: true } })).statusCode, 404);
  await app.close();
});
