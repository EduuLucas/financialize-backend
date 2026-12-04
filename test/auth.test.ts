import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { abrirBanco } from '../src/db.ts';
import { construirApp } from '../src/app.ts';
import { criarUsuario } from '../src/auth.ts';

type Metodo = 'GET' | 'POST' | 'PATCH' | 'DELETE';

function novoServidor(permitirCadastro = true) {
  const app = construirApp(abrirBanco(':memory:'), { permitirCadastro });
  const chamar = async (metodo: Metodo, url: string, payload?: object, token?: string) => {
    const r = await app.inject({ method: metodo, url, payload, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : undefined };
  };
  const cadastrar = async (nome: string, email: string, senha = 'uma-senha-boa') => {
    const r = await chamar('POST', '/cadastro', { nome, email, senha });
    assert.equal(r.status, 201);
    return r.body.token as string;
  };
  return { app, chamar, cadastrar };
}

test('rotas exigem login; /saude, /login e /cadastro são públicas', async () => {
  const { app, chamar } = novoServidor();
  assert.equal((await chamar('GET', '/saude')).status, 200);
  assert.equal((await chamar('GET', '/listas')).status, 401);
  assert.equal((await chamar('GET', '/competencias')).status, 401);
  assert.equal((await chamar('GET', '/listas', undefined, 'token-inventado')).status, 401);
  assert.equal((await app.inject({ method: 'GET', url: '/listas', headers: { authorization: 'Basic abc' } })).statusCode, 401);
  await app.close();
});

test('cadastro: desativado por padrão, valida dados e não repete e-mail', async () => {
  const fechado = novoServidor(false);
  assert.equal((await fechado.chamar('POST', '/cadastro', { nome: 'Ana', email: 'ana@exemplo.com', senha: 'senha-longa' })).status, 403);
  await fechado.app.close();

  const { app, chamar, cadastrar } = novoServidor();
  assert.equal((await chamar('POST', '/cadastro', { nome: 'Ana', email: 'ana@exemplo.com', senha: 'curta' })).status, 400);
  assert.equal((await chamar('POST', '/cadastro', { nome: 'Ana', email: 'não-é-email', senha: 'senha-longa' })).status, 400);
  await cadastrar('Ana', 'ana@exemplo.com');
  assert.equal((await chamar('POST', '/cadastro', { nome: 'Outra', email: 'ANA@exemplo.com', senha: 'senha-longa' })).status, 409);
  await app.close();
});

test('login, sessão e logout', async () => {
  const { app, chamar, cadastrar } = novoServidor();
  await cadastrar('Ana', 'Ana@Exemplo.com', 'senha-da-ana');

  const errada = await chamar('POST', '/login', { email: 'ana@exemplo.com', senha: 'senha-errada' });
  const inexistente = await chamar('POST', '/login', { email: 'ninguem@exemplo.com', senha: 'senha-da-ana' });
  assert.equal(errada.status, 401);
  assert.deepEqual(errada.body, inexistente.body); // não revela se o e-mail existe

  const ok = await chamar('POST', '/login', { email: ' ana@exemplo.com', senha: 'senha-da-ana' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.usuario.nome, 'Ana');
  assert.equal('senhaHash' in ok.body.usuario || 'senha_hash' in ok.body.usuario, false);

  const eu = await chamar('GET', '/eu', undefined, ok.body.token);
  assert.equal(eu.body.email, 'ana@exemplo.com');
  assert.equal((await chamar('GET', '/listas', undefined, ok.body.token)).status, 200);

  assert.equal((await chamar('POST', '/logout', undefined, ok.body.token)).status, 204);
  assert.equal((await chamar('GET', '/listas', undefined, ok.body.token)).status, 401);
  await app.close();
});

test('muitas senhas erradas bloqueiam o login daquele e-mail', async () => {
  const { app, chamar, cadastrar } = novoServidor();
  await cadastrar('Ana', 'ana@exemplo.com', 'senha-da-ana');
  for (let i = 0; i < 10; i++) {
    assert.equal((await chamar('POST', '/login', { email: 'ana@exemplo.com', senha: 'errada' + i })).status, 401);
  }
  assert.equal((await chamar('POST', '/login', { email: 'ana@exemplo.com', senha: 'senha-da-ana' })).status, 429);
  await app.close();
});

test('cada usuário só vê e altera os próprios dados', async () => {
  const { app, chamar, cadastrar } = novoServidor();
  const ana = await cadastrar('Ana', 'ana@exemplo.com');
  const beto = await cadastrar('Beto', 'beto@exemplo.com');

  // Ana monta um mês completo.
  const mes = (await chamar('POST', '/competencias', { mes: '2026-01' }, ana)).body;
  const listaAna = (await chamar('POST', '/listas', { nome: 'Cartão da Ana' }, ana)).body;
  const detalhe = (await chamar('GET', `/competencias/${mes.id}`, undefined, ana)).body;
  const fatura = detalhe.faturas[0];
  const lanc = (await chamar('POST', `/faturas/${fatura.id}/lancamentos`, { descricao: 'aluguel', valorCentavos: 100000 }, ana)).body;
  const rec = (await chamar('POST', `/competencias/${mes.id}/receitas`, { descricao: 'salário', valorCentavos: 300000 }, ana)).body;

  // Beto começa do zero: só a lista padrão dele, nenhum mês.
  const listasBeto = (await chamar('GET', '/listas', undefined, beto)).body;
  assert.deepEqual(listasBeto.map((l: { nome: string }) => l.nome), ['Contas fixas']);
  assert.notEqual(listasBeto[0].id, fatura.listaId);
  assert.deepEqual((await chamar('GET', '/competencias', undefined, beto)).body, []);

  // Tudo que é da Ana responde 404 para o Beto, e nada muda.
  const como404 = async (m: Metodo, url: string, payload?: object) => assert.equal((await chamar(m, url, payload, beto)).status, 404, `${m} ${url}`);
  await como404('GET', `/competencias/${mes.id}`);
  await como404('DELETE', `/competencias/${mes.id}`);
  await como404('POST', `/competencias/${mes.id}/proxima`);
  await como404('POST', `/competencias/${mes.id}/receitas`, { descricao: 'x', valorCentavos: 1 });
  await como404('POST', `/faturas/${fatura.id}/lancamentos`, { descricao: 'x', valorCentavos: 1 });
  await como404('PATCH', `/faturas/${fatura.id}`, { paga: true });
  await como404('PATCH', `/lancamentos/${lanc.id}`, { pago: true });
  await como404('DELETE', `/lancamentos/${lanc.id}`);
  await como404('PATCH', `/receitas/${rec.id}`, { recebido: true });
  await como404('DELETE', `/receitas/${rec.id}`);
  await como404('PATCH', `/listas/${listaAna.id}`, { nome: 'roubada' });
  await como404('DELETE', `/listas/${listaAna.id}`);

  const depois = (await chamar('GET', `/competencias/${mes.id}`, undefined, ana)).body;
  assert.equal(depois.faturas.length, 2);
  assert.equal(depois.faturas[0].lancamentos[0].pago, false);
  assert.equal(depois.receitas[0].recebido, false);
  assert.equal(depois.faturas[1].lista.nome, 'Cartão da Ana');

  // O mesmo mês pode existir para os dois.
  assert.equal((await chamar('POST', '/competencias', { mes: '2026-01' }, beto)).status, 201);
  await app.close();
});

test('banco antigo (sem usuários) migra sem perder dados e o 1º usuário fica com eles', async () => {
  const caminho = join(mkdtempSync(join(tmpdir(), 'fin-')), 'antigo.db');
  const antigo = new DatabaseSync(caminho);
  antigo.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE listas (id INTEGER PRIMARY KEY, nome TEXT NOT NULL, tipo TEXT NOT NULL CHECK (tipo IN ('fixas','cartao')));
    CREATE TABLE competencias (id INTEGER PRIMARY KEY, mes TEXT NOT NULL UNIQUE CHECK (mes GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'));
    CREATE TABLE faturas (id INTEGER PRIMARY KEY, lista_id INTEGER NOT NULL REFERENCES listas(id) ON DELETE CASCADE,
      competencia_id INTEGER NOT NULL REFERENCES competencias(id) ON DELETE CASCADE, paga INTEGER NOT NULL DEFAULT 0, UNIQUE (lista_id, competencia_id));
    CREATE TABLE lancamentos (id INTEGER PRIMARY KEY, fatura_id INTEGER NOT NULL REFERENCES faturas(id) ON DELETE CASCADE, descricao TEXT NOT NULL,
      valor_centavos INTEGER NOT NULL, parcela_atual INTEGER, total_parcelas INTEGER, data TEXT, pago INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE receitas (id INTEGER PRIMARY KEY, competencia_id INTEGER NOT NULL REFERENCES competencias(id) ON DELETE CASCADE,
      descricao TEXT NOT NULL, valor_centavos INTEGER NOT NULL, recorrente INTEGER NOT NULL DEFAULT 0, recebido INTEGER NOT NULL DEFAULT 0);
    INSERT INTO listas VALUES (1, 'Contas fixas', 'fixas'), (2, 'Cartão Z', 'cartao');
    INSERT INTO competencias VALUES (1, '2026-11');
    INSERT INTO faturas VALUES (1, 1, 1, 0), (2, 2, 1, 1);
    INSERT INTO lancamentos VALUES (1, 1, 'aluguel', 100000, NULL, NULL, NULL, 0), (2, 2, 'tv', 20000, 1, 3, NULL, 0);
    INSERT INTO receitas VALUES (1, 1, 'salário', 500000, 1, 0);
  `);
  antigo.close();

  const db = abrirBanco(caminho); // migra
  const contar = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
  assert.deepEqual(['listas', 'competencias', 'faturas', 'lancamentos', 'receitas'].map(contar), [2, 1, 2, 2, 1]);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 1);

  const ana = await criarUsuario(db, { nome: 'Ana', email: 'ana@exemplo.com', senha: 'senha-da-ana' });
  const beto = await criarUsuario(db, { nome: 'Beto', email: 'beto@exemplo.com', senha: 'senha-do-beto' });
  const donos = (t: string, id: number) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE usuario_id = ?`).get(id) as { n: number }).n;
  assert.deepEqual([donos('listas', ana.id), donos('competencias', ana.id)], [2, 1]); // a Ana herdou tudo
  assert.deepEqual([donos('listas', beto.id), donos('competencias', beto.id)], [1, 0]); // o Beto só tem a lista padrão
  db.close();

  // Abrir de novo não migra outra vez nem mexe em nada.
  const de_novo = abrirBanco(caminho);
  assert.equal((de_novo.prepare('SELECT COUNT(*) AS n FROM lancamentos').get() as { n: number }).n, 2);
  de_novo.close();
});
