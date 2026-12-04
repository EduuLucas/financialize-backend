import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { abrirBanco, CATEGORIAS_INICIAIS } from '../src/db.ts';
import { criarUsuario } from '../src/auth.ts';
import { construirApp } from '../src/app.ts';

async function cadastrar(app: ReturnType<typeof construirApp>, nome: string) {
  const r = await app.inject({
    method: 'POST', url: '/cadastro', payload: { nome, email: `${nome}@exemplo.com`, senha: `senha-${nome}-123` },
  });
  const token = JSON.parse(r.body).token as string;
  return async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
    const res = await app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
  };
}

test('categorias: padrão, criar, duplicada, renomear, excluir (lançamentos ficam sem categoria)', async () => {
  const app = construirApp(abrirBanco(':memory:'), { permitirCadastro: true });
  const ana = await cadastrar(app, 'ana');

  const padrao = (await ana('GET', '/categorias')).body;
  assert.deepEqual(padrao.map((c: { nome: string }) => c.nome), CATEGORIAS_INICIAIS);
  assert.deepEqual(padrao.map((c: { cor: number }) => c.cor), [0, 1, 2, 3, 4, 5, 6, 7]);

  const nova = await ana('POST', '/categorias', { nome: '  Pets ' });
  assert.equal(nova.status, 201);
  assert.deepEqual([nova.body.nome, nova.body.cor], ['Pets', 8]); // paleta esgotada: sem cor própria
  assert.equal((await ana('POST', '/categorias', { nome: 'pets' })).status, 409); // sem diferenciar maiúsculas
  assert.equal((await ana('POST', '/categorias', { nome: '   ' })).status, 400);
  assert.equal((await ana('PATCH', `/categorias/${nova.body.id}`, { nome: 'Mercado' })).status, 409);
  assert.equal((await ana('PATCH', `/categorias/${nova.body.id}`, { nome: 'Bichos' })).status, 204);

  // Libera uma cor ao excluir; a próxima categoria a reaproveita.
  const moradia = padrao[0];
  const mes = (await ana('POST', '/competencias', { mes: '2026-03' })).body;
  const fatura = (await ana('GET', `/competencias/${mes.id}`)).body.faturas[0];
  const l = await ana('POST', `/faturas/${fatura.id}/lancamentos`, { descricao: 'aluguel', valorCentavos: 100000, categoriaId: moradia.id });
  assert.equal(l.body.categoriaId, moradia.id);
  assert.equal((await ana('DELETE', `/categorias/${moradia.id}`)).status, 204);
  assert.equal((await ana('GET', `/competencias/${mes.id}`)).body.faturas[0].lancamentos[0].categoriaId, null);
  assert.equal((await ana('POST', '/categorias', { nome: 'Casa' })).body.cor, 0);
  await app.close();
});

test('categorias são de cada usuário: ninguém usa nem mexe nas dos outros', async () => {
  const app = construirApp(abrirBanco(':memory:'), { permitirCadastro: true });
  const ana = await cadastrar(app, 'ana');
  const beto = await cadastrar(app, 'beto');
  const catAna = (await ana('GET', '/categorias')).body[0];
  const mesBeto = (await beto('POST', '/competencias', { mes: '2026-03' })).body;
  const faturaBeto = (await beto('GET', `/competencias/${mesBeto.id}`)).body.faturas[0];

  assert.equal((await beto('POST', `/faturas/${faturaBeto.id}/lancamentos`, { descricao: 'x', valorCentavos: 1, categoriaId: catAna.id })).status, 404);
  const ok = (await beto('POST', `/faturas/${faturaBeto.id}/lancamentos`, { descricao: 'x', valorCentavos: 1 })).body;
  assert.equal((await beto('PATCH', `/lancamentos/${ok.id}`, { categoriaId: catAna.id })).status, 404);
  assert.equal((await beto('PATCH', `/categorias/${catAna.id}`, { nome: 'roubada' })).status, 404);
  assert.equal((await beto('DELETE', `/categorias/${catAna.id}`)).status, 404);
  assert.equal((await ana('GET', '/categorias')).body[0].nome, catAna.nome);
  await app.close();
});

test('relatório: gastos e receitas por mês, gastos por categoria; a virada mantém a categoria', async () => {
  const app = construirApp(abrirBanco(':memory:'), { permitirCadastro: true });
  const ana = await cadastrar(app, 'ana');
  const [moradia, mercado] = (await ana('GET', '/categorias')).body;
  const mes = (await ana('POST', '/competencias', { mes: '2026-03' })).body;
  const fatura = (await ana('GET', `/competencias/${mes.id}`)).body.faturas[0];
  const lancar = (d: object) => ana('POST', `/faturas/${fatura.id}/lancamentos`, d);
  await lancar({ descricao: 'aluguel', valorCentavos: 100000, categoriaId: moradia.id }); // recorrente
  await lancar({ descricao: 'feira', valorCentavos: 20000, categoriaId: mercado.id, parcelaAtual: 1, totalParcelas: 1, pago: true });
  await lancar({ descricao: 'mercado', valorCentavos: 5000, categoriaId: mercado.id });
  await lancar({ descricao: 'avulso', valorCentavos: 700 });
  await ana('POST', `/competencias/${mes.id}/receitas`, { descricao: 'salário', valorCentavos: 400000, recorrente: true });

  const prox = (await ana('POST', `/competencias/${mes.id}/proxima`)).body;
  const rel = (await ana('GET', '/relatorio')).body;
  assert.deepEqual(rel.map((m: { mes: string }) => m.mes), ['2026-03', '2026-04']);
  assert.deepEqual(rel[0], {
    mes: '2026-03', competenciaId: mes.id, gastos: 125700, receitas: 400000,
    porCategoria: [
      { categoriaId: moradia.id, total: 100000 },
      { categoriaId: mercado.id, total: 25000 },
      { categoriaId: null, total: 700 },
    ],
  });
  // Abril: sem a compra à vista; recorrentes continuam com a categoria.
  assert.equal(rel[1].competenciaId, prox.id);
  assert.deepEqual(rel[1].porCategoria, [
    { categoriaId: moradia.id, total: 100000 },
    { categoriaId: mercado.id, total: 5000 },
    { categoriaId: null, total: 700 },
  ]);
  await app.close();
});

test('banco na v1 migra para a v2: categorias padrão para quem já existia, nada se perde', async () => {
  const caminho = join(mkdtempSync(join(tmpdir(), 'fin-')), 'v1.db');
  const v1 = abrirBanco(caminho);
  const ana = await criarUsuario(v1, { nome: 'Ana', email: 'ana@exemplo.com', senha: 'senha-da-ana' });
  v1.exec('DROP TABLE categorias; ALTER TABLE lancamentos DROP COLUMN categoria_id; PRAGMA user_version = 1;');
  v1.close();

  const db = abrirBanco(caminho);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 2);
  const nomes = (db.prepare('SELECT nome FROM categorias WHERE usuario_id = ? ORDER BY id').all(ana.id) as { nome: string }[]).map((c) => c.nome);
  assert.deepEqual(nomes, CATEGORIAS_INICIAIS);
  db.close();
  new DatabaseSync(caminho).close();
});
