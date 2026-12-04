import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const ESQUEMA = `
CREATE TABLE IF NOT EXISTS listas (
  id INTEGER PRIMARY KEY,
  nome TEXT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('fixas', 'cartao'))
);

CREATE TABLE IF NOT EXISTS competencias (
  id INTEGER PRIMARY KEY,
  mes TEXT NOT NULL UNIQUE CHECK (mes GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]')
);

CREATE TABLE IF NOT EXISTS faturas (
  id INTEGER PRIMARY KEY,
  lista_id INTEGER NOT NULL REFERENCES listas(id) ON DELETE CASCADE,
  competencia_id INTEGER NOT NULL REFERENCES competencias(id) ON DELETE CASCADE,
  paga INTEGER NOT NULL DEFAULT 0,
  UNIQUE (lista_id, competencia_id)
);

CREATE TABLE IF NOT EXISTS lancamentos (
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

CREATE TABLE IF NOT EXISTS receitas (
  id INTEGER PRIMARY KEY,
  competencia_id INTEGER NOT NULL REFERENCES competencias(id) ON DELETE CASCADE,
  descricao TEXT NOT NULL,
  valor_centavos INTEGER NOT NULL,
  recorrente INTEGER NOT NULL DEFAULT 0,
  recebido INTEGER NOT NULL DEFAULT 0
);
`;

/** Abre (ou cria) o banco. Use ':memory:' nos testes. */
export function abrirBanco(caminho: string): DatabaseSync {
  if (caminho !== ':memory:') mkdirSync(dirname(caminho), { recursive: true });
  const db = new DatabaseSync(caminho);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(ESQUEMA);
  // A planilha sempre tem a lista de contas fixas ("Mensais"); ela já nasce criada, vazia.
  const { total } = db.prepare('SELECT COUNT(*) AS total FROM listas').get() as { total: number };
  if (total === 0) {
    db.prepare("INSERT INTO listas (nome, tipo) VALUES ('Contas fixas', 'fixas')").run();
  }
  return db;
}
