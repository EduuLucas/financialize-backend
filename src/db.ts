import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const TABELA_COMPETENCIAS = (nome: string) => `
CREATE TABLE ${nome} (
  id INTEGER PRIMARY KEY,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE CASCADE,
  mes TEXT NOT NULL CHECK (mes GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
  UNIQUE (usuario_id, mes)
);`;

// Versão 1: contas de usuário. Cada lista e cada mês pertence a um usuário; faturas, lançamentos e
// receitas herdam o dono por eles. (usuario_id só fica vazio em bancos antigos, até o 1º usuário ser criado.)
const USUARIOS_E_SESSOES = `
CREATE TABLE usuarios (
  id INTEGER PRIMARY KEY,
  nome TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  senha_hash TEXT NOT NULL,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE sessoes (
  token_hash TEXT PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  expira_em TEXT NOT NULL
);
`;

const TABELAS_DE_DADOS = `
CREATE TABLE listas (
  id INTEGER PRIMARY KEY,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE CASCADE,
  nome TEXT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('fixas', 'cartao'))
);

${TABELA_COMPETENCIAS('competencias')}

CREATE TABLE faturas (
  id INTEGER PRIMARY KEY,
  lista_id INTEGER NOT NULL REFERENCES listas(id) ON DELETE CASCADE,
  competencia_id INTEGER NOT NULL REFERENCES competencias(id) ON DELETE CASCADE,
  paga INTEGER NOT NULL DEFAULT 0,
  UNIQUE (lista_id, competencia_id)
);

CREATE TABLE lancamentos (
  id INTEGER PRIMARY KEY,
  fatura_id INTEGER NOT NULL REFERENCES faturas(id) ON DELETE CASCADE,
  descricao TEXT NOT NULL,
  valor_centavos INTEGER NOT NULL,
  parcela_atual INTEGER,
  total_parcelas INTEGER,
  data TEXT,
  pago INTEGER NOT NULL DEFAULT 0,
  CHECK (
    (parcela_atual IS NULL AND total_parcelas IS NULL)
    OR (parcela_atual >= 1 AND parcela_atual <= total_parcelas)
  )
);

CREATE TABLE receitas (
  id INTEGER PRIMARY KEY,
  competencia_id INTEGER NOT NULL REFERENCES competencias(id) ON DELETE CASCADE,
  descricao TEXT NOT NULL,
  valor_centavos INTEGER NOT NULL,
  recorrente INTEGER NOT NULL DEFAULT 0,
  recebido INTEGER NOT NULL DEFAULT 0
);
`;

// Versão 2: categorias de gasto (por usuário). Apagar uma categoria deixa os lançamentos sem categoria.
const CATEGORIAS = `
CREATE TABLE categorias (
  id INTEGER PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  nome TEXT NOT NULL,
  cor INTEGER NOT NULL,
  UNIQUE (usuario_id, nome)
);
ALTER TABLE lancamentos ADD COLUMN categoria_id INTEGER REFERENCES categorias(id) ON DELETE SET NULL;
`;

/** Categorias que todo usuário recebe ao começar; a cor é o número da posição na paleta do gráfico. */
export const CATEGORIAS_INICIAIS = ['Moradia', 'Mercado', 'Alimentação', 'Transporte', 'Saúde', 'Lazer', 'Assinaturas', 'Educação'];

export function semearCategorias(db: DatabaseSync, usuarioId: number) {
  const inserir = db.prepare('INSERT OR IGNORE INTO categorias (usuario_id, nome, cor) VALUES (?, ?, ?)');
  CATEGORIAS_INICIAIS.forEach((nome, cor) => inserir.run(usuarioId, nome, cor));
}

function versaoDoEsquema(db: DatabaseSync): number {
  return Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
}

/** Leva o banco até a versão atual, sem perder dados (banco novo, ou antigo de antes dos usuários). */
function migrar(db: DatabaseSync) {
  if (versaoDoEsquema(db) < 1) migrarParaV1(db);
  if (versaoDoEsquema(db) < 2) migrarParaV2(db);
}

function migrarParaV2(db: DatabaseSync) {
  db.exec('BEGIN');
  try {
    db.exec(CATEGORIAS);
    for (const u of db.prepare('SELECT id FROM usuarios').all() as { id: number }[]) semearCategorias(db, u.id);
    db.exec('PRAGMA user_version = 2');
    db.exec('COMMIT');
  } catch (erro) {
    db.exec('ROLLBACK');
    throw erro;
  }
}

function migrarParaV1(db: DatabaseSync) {
  const antigo = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'listas'").get() !== undefined;

  // Trocar a restrição UNIQUE de competencias exige recriar a tabela, e isso só é seguro com as chaves
  // estrangeiras desligadas (senão o DROP apagaria, em cascata, tudo que depende dela).
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN');
  try {
    db.exec(USUARIOS_E_SESSOES);
    if (!antigo) {
      db.exec(TABELAS_DE_DADOS);
    } else {
      db.exec('ALTER TABLE listas ADD COLUMN usuario_id INTEGER REFERENCES usuarios(id) ON DELETE CASCADE');
      db.exec(TABELA_COMPETENCIAS('competencias_nova'));
      db.exec('INSERT INTO competencias_nova (id, mes) SELECT id, mes FROM competencias');
      db.exec('DROP TABLE competencias');
      db.exec('ALTER TABLE competencias_nova RENAME TO competencias');
    }
    if (db.prepare('PRAGMA foreign_key_check').all().length > 0) throw new Error('Migração deixou referências inválidas.');
    db.exec('PRAGMA user_version = 1');
    db.exec('COMMIT');
  } catch (erro) {
    db.exec('ROLLBACK');
    throw erro;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

/** Abre (ou cria) o banco. Use ':memory:' nos testes. */
export function abrirBanco(caminho: string): DatabaseSync {
  if (caminho !== ':memory:') mkdirSync(dirname(caminho), { recursive: true });
  const db = new DatabaseSync(caminho);
  db.exec('PRAGMA foreign_keys = ON;');
  migrar(db);
  return db;
}
