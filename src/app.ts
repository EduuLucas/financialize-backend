import Fastify from 'fastify';
import cors from '@fastify/cors';
import type { DatabaseSync } from 'node:sqlite';
import { criarRepositorio } from './repositorio.ts';
import type { Repositorio } from './repositorio.ts';
import {
  autenticar,
  criarLimitador,
  criarSessao,
  criarUsuario,
  EmailJaCadastrado,
  encerrarSessao,
  normalizarEmail,
  usuarioDoToken,
} from './auth.ts';
import type { Usuario } from './auth.ts';
import { proximoMes } from './domain/virada.ts';

const id = { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } as const;
const texto = { type: 'string', minLength: 1, maxLength: 200 } as const;
const centavos = { type: 'integer' } as const;
const parcela = { type: ['integer', 'null'], minimum: 1 } as const;
const data = { type: ['string', 'null'], format: 'date' } as const;
const mes = { type: 'string', pattern: '^[0-9]{4}-(0[1-9]|1[0-2])$' } as const;

const camposLancamento = {
  descricao: texto,
  valorCentavos: centavos,
  parcelaAtual: parcela,
  totalParcelas: parcela,
  data,
  pago: { type: 'boolean' },
  categoriaId: { type: ['integer', 'null'], minimum: 1 },
} as const;

const camposReceita = {
  descricao: texto,
  valorCentavos: centavos,
  recorrente: { type: 'boolean' },
  recebido: { type: 'boolean' },
} as const;

type Params = { id: number };

declare module 'fastify' {
  interface FastifyRequest {
    usuario: Usuario;
    repo: Repositorio;
  }
}

const ROTAS_PUBLICAS = new Set(['/login', '/cadastro', '/saude']);
const senha = { type: 'string', minLength: 8, maxLength: 200 } as const;
const email = { type: 'string', format: 'email', maxLength: 200 } as const;

/** Recorrente: as duas nulas. Parcelado: 1 <= atual <= total. */
function parcelasValidas(atual: number | null, total: number | null): boolean {
  if (atual === null || total === null) return atual === null && total === null;
  return atual >= 1 && atual <= total;
}

const ERRO_PARCELAS = 'Informe parcela atual e total juntos (1 ≤ atual ≤ total), ou nenhum dos dois para gasto recorrente.';

export function construirApp(
  db: DatabaseSync,
  opcoes: { origemFrontend?: string | string[]; permitirCadastro?: boolean } = {},
) {
  const app = Fastify({ logger: false });
  const limiteDeLogin = criarLimitador();
  app.decorateRequest('usuario');
  app.decorateRequest('repo');

  app.register(cors, {
    origin: opcoes.origemFrontend ?? ['http://localhost:5173', 'http://127.0.0.1:5173'],
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  });

  const naoEncontrado = (reply: { code: (c: number) => { send: (b: unknown) => unknown } }, oque: string) =>
    reply.code(404).send({ erro: `${oque} não encontrado(a).` });

  // ---------- autenticação ----------
  // Tudo, menos login, cadastro e /saude, exige "Authorization: Bearer <token>".
  const tokenDe = (autorizacao: string | undefined) => /^Bearer (\S+)$/.exec(autorizacao ?? '')?.[1];

  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'OPTIONS' || ROTAS_PUBLICAS.has(req.url.split('?')[0])) return;
    const token = tokenDe(req.headers.authorization);
    const usuario = token ? usuarioDoToken(db, token) : undefined;
    if (!usuario) return reply.code(401).send({ erro: 'Faça login para continuar.' });
    req.usuario = usuario;
    req.repo = criarRepositorio(db, usuario.id);
  });

  app.get('/saude', async () => ({ ok: true }));

  app.post<{ Body: { nome: string; email: string; senha: string } }>(
    '/cadastro',
    {
      schema: {
        body: {
          type: 'object',
          required: ['nome', 'email', 'senha'],
          additionalProperties: false,
          properties: { nome: texto, email, senha },
        },
      },
    },
    async (req, reply) => {
      if (!opcoes.permitirCadastro) return reply.code(403).send({ erro: 'O cadastro de novos usuários está desativado.' });
      try {
        const usuario = await criarUsuario(db, req.body);
        return reply.code(201).send({ token: criarSessao(db, usuario.id), usuario });
      } catch (erro) {
        if (erro instanceof EmailJaCadastrado) return reply.code(409).send({ erro: 'Este e-mail já está cadastrado.' });
        throw erro;
      }
    },
  );

  app.post<{ Body: { email: string; senha: string } }>(
    '/login',
    {
      schema: {
        body: {
          type: 'object',
          required: ['email', 'senha'],
          additionalProperties: false,
          properties: { email: { type: 'string', maxLength: 200 }, senha: { type: 'string', maxLength: 200 } },
        },
      },
    },
    async (req, reply) => {
      const chave = normalizarEmail(req.body.email);
      if (limiteDeLogin.bloqueado(chave)) {
        return reply.code(429).send({ erro: 'Muitas tentativas. Tente de novo em alguns minutos.' });
      }
      const usuario = await autenticar(db, req.body.email, req.body.senha);
      if (!usuario) {
        limiteDeLogin.falhou(chave);
        return reply.code(401).send({ erro: 'E-mail ou senha incorretos.' });
      }
      limiteDeLogin.acertou(chave);
      return { token: criarSessao(db, usuario.id), usuario };
    },
  );

  app.get('/eu', async (req) => req.usuario);

  app.post('/logout', async (req, reply) => {
    const token = tokenDe(req.headers.authorization);
    if (token) encerrarSessao(db, token);
    return reply.code(204).send();
  });

  // ---------- listas (contas fixas e cartões) ----------
  app.get('/listas', async (req) => req.repo.listarListas());

  app.post<{ Body: { nome: string; tipo: 'fixas' | 'cartao' } }>(
    '/listas',
    {
      schema: {
        body: {
          type: 'object',
          required: ['nome'],
          additionalProperties: false,
          properties: { nome: texto, tipo: { type: 'string', enum: ['fixas', 'cartao'], default: 'cartao' } },
        },
      },
    },
    async (req, reply) => reply.code(201).send(req.repo.criarLista(req.body.nome.trim(), req.body.tipo)),
  );

  app.patch<{ Params: Params; Body: { nome: string } }>(
    '/listas/:id',
    {
      schema: {
        params: id,
        body: { type: 'object', required: ['nome'], additionalProperties: false, properties: { nome: texto } },
      },
    },
    async (req, reply) =>
      req.repo.renomearLista(req.params.id, req.body.nome.trim()) ? reply.code(204).send() : naoEncontrado(reply, 'Lista'),
  );

  app.delete<{ Params: Params }>('/listas/:id', { schema: { params: id } }, async (req, reply) =>
    req.repo.excluirLista(req.params.id) ? reply.code(204).send() : naoEncontrado(reply, 'Lista'),
  );

  // ---------- categorias ----------
  app.get('/categorias', async (req) => req.repo.listarCategorias());

  app.post<{ Body: { nome: string } }>(
    '/categorias',
    { schema: { body: { type: 'object', required: ['nome'], additionalProperties: false, properties: { nome: texto } } } },
    async (req, reply) => {
      const nome = req.body.nome.trim();
      if (!nome) return reply.code(400).send({ erro: 'Informe o nome da categoria.' });
      const existente = req.repo.buscarCategoriaPorNome(nome);
      if (existente) return reply.code(409).send({ erro: `A categoria "${existente.nome}" já existe.` });
      return reply.code(201).send(req.repo.criarCategoria(nome));
    },
  );

  app.patch<{ Params: Params; Body: { nome: string } }>(
    '/categorias/:id',
    {
      schema: {
        params: id,
        body: { type: 'object', required: ['nome'], additionalProperties: false, properties: { nome: texto } },
      },
    },
    async (req, reply) => {
      const nome = req.body.nome.trim();
      if (!nome) return reply.code(400).send({ erro: 'Informe o nome da categoria.' });
      const igual = req.repo.buscarCategoriaPorNome(nome);
      if (igual && igual.id !== req.params.id) return reply.code(409).send({ erro: `A categoria "${igual.nome}" já existe.` });
      return req.repo.renomearCategoria(req.params.id, nome) ? reply.code(204).send() : naoEncontrado(reply, 'Categoria');
    },
  );

  app.delete<{ Params: Params }>('/categorias/:id', { schema: { params: id } }, async (req, reply) =>
    req.repo.excluirCategoria(req.params.id) ? reply.code(204).send() : naoEncontrado(reply, 'Categoria'),
  );

  // Gastos, receitas e gastos por categoria de todos os meses: alimenta os gráficos.
  app.get('/relatorio', async (req) => req.repo.relatorio());

  // ---------- competências (meses) ----------
  app.get('/competencias', async (req) => req.repo.listarCompetencias());

  app.post<{ Body: { mes: string } }>(
    '/competencias',
    {
      schema: {
        body: { type: 'object', required: ['mes'], additionalProperties: false, properties: { mes } },
      },
    },
    async (req, reply) => {
      if (req.repo.buscarCompetenciaPorMes(req.body.mes)) {
        return reply.code(409).send({ erro: `O mês ${req.body.mes} já existe.` });
      }
      return reply.code(201).send(req.repo.criarCompetencia(req.body.mes));
    },
  );

  app.get<{ Params: Params }>('/competencias/:id', { schema: { params: id } }, async (req, reply) => {
    const detalhe = req.repo.detalharCompetencia(req.params.id);
    return detalhe ?? naoEncontrado(reply, 'Mês');
  });

  app.post<{ Params: Params }>('/competencias/:id/proxima', { schema: { params: id } }, async (req, reply) => {
    const origem = req.repo.detalharCompetencia(req.params.id);
    if (!origem) return naoEncontrado(reply, 'Mês');
    const mesSeguinte = proximoMes(origem.competencia.mes);
    if (req.repo.buscarCompetenciaPorMes(mesSeguinte)) {
      return reply.code(409).send({ erro: `O mês ${mesSeguinte} já existe.` });
    }
    return reply.code(201).send(req.repo.criarProximaCompetencia(origem));
  });

  app.delete<{ Params: Params }>('/competencias/:id', { schema: { params: id } }, async (req, reply) =>
    req.repo.excluirCompetencia(req.params.id) ? reply.code(204).send() : naoEncontrado(reply, 'Mês'),
  );

  // ---------- faturas ----------
  app.patch<{ Params: Params; Body: { paga: boolean } }>(
    '/faturas/:id',
    {
      schema: {
        params: id,
        body: {
          type: 'object',
          required: ['paga'],
          additionalProperties: false,
          properties: { paga: { type: 'boolean' } },
        },
      },
    },
    async (req, reply) =>
      req.repo.marcarFatura(req.params.id, req.body.paga) ? reply.code(204).send() : naoEncontrado(reply, 'Fatura'),
  );

  // ---------- lançamentos ----------
  type CorpoLancamento = {
    descricao: string;
    valorCentavos: number;
    parcelaAtual?: number | null;
    totalParcelas?: number | null;
    data?: string | null;
    pago?: boolean;
    categoriaId?: number | null;
  };

  app.post<{ Params: Params; Body: CorpoLancamento }>(
    '/faturas/:id/lancamentos',
    {
      schema: {
        params: id,
        body: {
          type: 'object',
          required: ['descricao', 'valorCentavos'],
          additionalProperties: false,
          properties: camposLancamento,
        },
      },
    },
    async (req, reply) => {
      if (!req.repo.existeFatura(req.params.id)) return naoEncontrado(reply, 'Fatura');
      const b = req.body;
      const parcelaAtual = b.parcelaAtual ?? null;
      const totalParcelas = b.totalParcelas ?? null;
      if (!parcelasValidas(parcelaAtual, totalParcelas)) return reply.code(400).send({ erro: ERRO_PARCELAS });
      if (b.categoriaId && !req.repo.existeCategoria(b.categoriaId)) return naoEncontrado(reply, 'Categoria');
      const criado = req.repo.criarLancamento(req.params.id, {
        descricao: b.descricao.trim(),
        valorCentavos: b.valorCentavos,
        parcelaAtual,
        totalParcelas,
        data: b.data ?? null,
        pago: b.pago ?? false,
        categoriaId: b.categoriaId ?? null,
      });
      return reply.code(201).send(criado);
    },
  );

  app.patch<{ Params: Params; Body: Partial<CorpoLancamento> }>(
    '/lancamentos/:id',
    {
      schema: {
        params: id,
        body: { type: 'object', additionalProperties: false, properties: camposLancamento },
      },
    },
    async (req, reply) => {
      const atual = req.repo.buscarLancamento(req.params.id);
      if (!atual) return naoEncontrado(reply, 'Lançamento');
      const b = req.body;
      const parcelaAtual = b.parcelaAtual === undefined ? atual.parcelaAtual : b.parcelaAtual;
      const totalParcelas = b.totalParcelas === undefined ? atual.totalParcelas : b.totalParcelas;
      if (!parcelasValidas(parcelaAtual, totalParcelas)) return reply.code(400).send({ erro: ERRO_PARCELAS });
      if (b.categoriaId && !req.repo.existeCategoria(b.categoriaId)) return naoEncontrado(reply, 'Categoria');
      req.repo.atualizarLancamento(req.params.id, { ...b, descricao: b.descricao?.trim() });
      return reply.code(204).send();
    },
  );

  app.delete<{ Params: Params }>('/lancamentos/:id', { schema: { params: id } }, async (req, reply) =>
    req.repo.excluirLancamento(req.params.id) ? reply.code(204).send() : naoEncontrado(reply, 'Lançamento'),
  );

  // ---------- receitas ----------
  type CorpoReceita = { descricao: string; valorCentavos: number; recorrente?: boolean; recebido?: boolean };

  app.post<{ Params: Params; Body: CorpoReceita }>(
    '/competencias/:id/receitas',
    {
      schema: {
        params: id,
        body: {
          type: 'object',
          required: ['descricao', 'valorCentavos'],
          additionalProperties: false,
          properties: camposReceita,
        },
      },
    },
    async (req, reply) => {
      if (!req.repo.detalharCompetencia(req.params.id)) return naoEncontrado(reply, 'Mês');
      const b = req.body;
      const criada = req.repo.criarReceita(req.params.id, {
        descricao: b.descricao.trim(),
        valorCentavos: b.valorCentavos,
        recorrente: b.recorrente ?? false,
        recebido: b.recebido ?? false,
      });
      return reply.code(201).send(criada);
    },
  );

  app.patch<{ Params: Params; Body: Partial<CorpoReceita> }>(
    '/receitas/:id',
    {
      schema: { params: id, body: { type: 'object', additionalProperties: false, properties: camposReceita } },
    },
    async (req, reply) =>
      req.repo.atualizarReceita(req.params.id, { ...req.body, descricao: req.body.descricao?.trim() })
        ? reply.code(204).send()
        : naoEncontrado(reply, 'Receita'),
  );

  app.delete<{ Params: Params }>('/receitas/:id', { schema: { params: id } }, async (req, reply) =>
    req.repo.excluirReceita(req.params.id) ? reply.code(204).send() : naoEncontrado(reply, 'Receita'),
  );

  // Erros de validação do schema viram 400 com mensagem em português simples.
  app.setErrorHandler((erro: { validation?: unknown; statusCode?: number; message: string }, _req, reply) => {
    if (erro.validation) return reply.code(400).send({ erro: `Dados inválidos: ${erro.message}` });
    const status = erro.statusCode && erro.statusCode >= 400 ? erro.statusCode : 500;
    return reply.code(status).send({ erro: status === 500 ? 'Erro interno.' : erro.message });
  });

  return app;
}
