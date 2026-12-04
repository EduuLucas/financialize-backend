import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { resumir } from './domain/calculos.ts';
import type { FaturaComLancamentos, Lancamento, Receita, ResumoCompetencia } from './domain/calculos.ts';
import { lancamentosDoProximoMes, proximoMes, receitasDoProximoMes } from './domain/virada.ts';

export type TipoLista = 'fixas' | 'cartao';

export interface Lista {
  id: number;
  nome: string;
  tipo: TipoLista;
}

export interface Categoria {
  id: number;
  nome: string;
  /** Posição na paleta do gráfico (0 a 7); 8 = sem cor própria. */
  cor: number;
}

export const SEM_COR = 8;

/** Gastos e receitas de um mês, para os gráficos. */
export interface MesNoRelatorio {
  mes: string;
  competenciaId: number;
  /** Tudo que foi lançado no mês, pago ou não. */
  gastos: number;
  receitas: number;
  /** Gasto por categoria; categoriaId null = sem categoria. Só as que têm gasto. */
  porCategoria: { categoriaId: number | null; total: number }[];
}

export interface Competencia {
  id: number;
  mes: string;
}

export interface FaturaDetalhada extends FaturaComLancamentos {
  lista: Lista;
}

export interface CompetenciaDetalhada {
  competencia: Competencia;
  faturas: FaturaDetalhada[];
  receitas: Receita[];
  resumo: ResumoCompetencia;
}

type Linha = Record<string, SQLInputValue>;

const paraLancamento = (r: Linha): Lancamento => ({
  id: Number(r.id),
  faturaId: Number(r.fatura_id),
  descricao: String(r.descricao),
  valorCentavos: Number(r.valor_centavos),
  parcelaAtual: r.parcela_atual === null ? null : Number(r.parcela_atual),
  totalParcelas: r.total_parcelas === null ? null : Number(r.total_parcelas),
  data: r.data === null ? null : String(r.data),
  pago: r.pago === 1,
  categoriaId: r.categoria_id === null ? null : Number(r.categoria_id),
});

const paraReceita = (r: Linha): Receita => ({
  id: Number(r.id),
  competenciaId: Number(r.competencia_id),
  descricao: String(r.descricao),
  valorCentavos: Number(r.valor_centavos),
  recorrente: r.recorrente === 1,
  recebido: r.recebido === 1,
});

/** Condição SQL que limita uma tabela às linhas do usuário, com o valor do parâmetro. */
interface Escopo {
  sql: string;
  param: number;
}

function existe(db: DatabaseSync, tabela: string, id: number, escopo: Escopo): boolean {
  return db.prepare(`SELECT 1 FROM ${tabela} WHERE id = ? AND ${escopo.sql}`).get(id, escopo.param) !== undefined;
}

/** Monta o SET de um UPDATE só com os campos enviados. */
function atualizar(
  db: DatabaseSync,
  tabela: string,
  id: number,
  campos: Record<string, SQLInputValue | undefined>,
  escopo: Escopo,
): boolean {
  const definidos = Object.entries(campos).filter(([, v]) => v !== undefined) as [string, SQLInputValue][];
  if (definidos.length === 0) return existe(db, tabela, id, escopo);
  const set = definidos.map(([c]) => `${c} = ?`).join(', ');
  const r = db
    .prepare(`UPDATE ${tabela} SET ${set} WHERE id = ? AND ${escopo.sql}`)
    .run(...definidos.map(([, v]) => v), id, escopo.param);
  return r.changes > 0;
}

const bool = (v: boolean | undefined) => (v === undefined ? undefined : v ? 1 : 0);

export function transacao<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** Repositório de um usuário: só enxerga e altera listas, meses, faturas, lançamentos e receitas dele. */
export function criarRepositorio(db: DatabaseSync, usuarioId: number) {
  const dela: Escopo = { sql: 'usuario_id = ?', param: usuarioId }; // listas e competencias
  const daFatura: Escopo = { sql: 'lista_id IN (SELECT id FROM listas WHERE usuario_id = ?)', param: usuarioId };
  const doLancamento: Escopo = {
    sql: 'fatura_id IN (SELECT f.id FROM faturas f JOIN listas l ON l.id = f.lista_id WHERE l.usuario_id = ?)',
    param: usuarioId,
  };
  const daReceita: Escopo = {
    sql: 'competencia_id IN (SELECT id FROM competencias WHERE usuario_id = ?)',
    param: usuarioId,
  };

  /** Toda lista tem uma fatura em cada mês; cria as que faltam (ex.: lista criada depois do mês). */
  function garantirFaturas(competenciaId: number) {
    db.prepare(
      `INSERT OR IGNORE INTO faturas (lista_id, competencia_id) SELECT id, ? FROM listas WHERE usuario_id = ?`,
    ).run(competenciaId, usuarioId);
  }

  function inserirLancamento(faturaId: number, l: Omit<Lancamento, 'id' | 'faturaId'>): number {
    const r = db
      .prepare(
        `INSERT INTO lancamentos (fatura_id, descricao, valor_centavos, parcela_atual, total_parcelas, data, pago, categoria_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(faturaId, l.descricao, l.valorCentavos, l.parcelaAtual, l.totalParcelas, l.data, l.pago ? 1 : 0, l.categoriaId);
    return Number(r.lastInsertRowid);
  }

  function inserirReceita(competenciaId: number, r: Omit<Receita, 'id' | 'competenciaId'>): number {
    const res = db
      .prepare(
        `INSERT INTO receitas (competencia_id, descricao, valor_centavos, recorrente, recebido) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(competenciaId, r.descricao, r.valorCentavos, r.recorrente ? 1 : 0, r.recebido ? 1 : 0);
    return Number(res.lastInsertRowid);
  }

  const repo = {
    // ---------- listas ----------
    listarListas(): Lista[] {
      return db.prepare(`SELECT id, nome, tipo FROM listas WHERE usuario_id = ? ORDER BY tipo DESC, id`).all(usuarioId) as unknown as Lista[];
    },
    criarLista(nome: string, tipo: TipoLista): Lista {
      const r = db.prepare(`INSERT INTO listas (usuario_id, nome, tipo) VALUES (?, ?, ?)`).run(usuarioId, nome, tipo);
      return { id: Number(r.lastInsertRowid), nome, tipo };
    },
    renomearLista(id: number, nome: string): boolean {
      return atualizar(db, 'listas', id, { nome }, dela);
    },
    excluirLista(id: number): boolean {
      return db.prepare(`DELETE FROM listas WHERE id = ? AND usuario_id = ?`).run(id, usuarioId).changes > 0;
    },

    // ---------- categorias ----------
    listarCategorias(): Categoria[] {
      return db.prepare(`SELECT id, nome, cor FROM categorias WHERE usuario_id = ? ORDER BY id`).all(usuarioId) as unknown as Categoria[];
    },
    existeCategoria(id: number): boolean {
      return existe(db, 'categorias', id, dela);
    },
    /** Quem já tem nome igual (sem diferenciar maiúsculas) devolve a existente em vez de duplicar. */
    buscarCategoriaPorNome(nome: string): Categoria | undefined {
      return db.prepare(`SELECT id, nome, cor FROM categorias WHERE usuario_id = ? AND nome = ? COLLATE NOCASE`).get(usuarioId, nome) as
        | Categoria
        | undefined;
    },
    /** A cor é a primeira posição livre da paleta; acabando as oito, a categoria fica sem cor própria. */
    criarCategoria(nome: string): Categoria {
      const usadas = new Set(repo.listarCategorias().map((c) => c.cor));
      const cor = [0, 1, 2, 3, 4, 5, 6, 7].find((c) => !usadas.has(c)) ?? SEM_COR;
      const r = db.prepare(`INSERT INTO categorias (usuario_id, nome, cor) VALUES (?, ?, ?)`).run(usuarioId, nome, cor);
      return { id: Number(r.lastInsertRowid), nome, cor };
    },
    renomearCategoria(id: number, nome: string): boolean {
      return atualizar(db, 'categorias', id, { nome }, dela);
    },
    excluirCategoria(id: number): boolean {
      return db.prepare(`DELETE FROM categorias WHERE id = ? AND usuario_id = ?`).run(id, usuarioId).changes > 0;
    },

    /** Um item por mês (do mais antigo ao mais recente): gastos, receitas e gastos por categoria. */
    relatorio(): MesNoRelatorio[] {
      const meses = new Map<number, MesNoRelatorio>(
        repo.listarCompetencias().map((c) => [c.id, { mes: c.mes, competenciaId: c.id, gastos: 0, receitas: 0, porCategoria: [] }]),
      );
      const gastos = db
        .prepare(
          `SELECT f.competencia_id AS comp, l.categoria_id AS cat, SUM(l.valor_centavos) AS total
           FROM lancamentos l JOIN faturas f ON f.id = l.fatura_id
           WHERE f.competencia_id IN (SELECT id FROM competencias WHERE usuario_id = ?)
           GROUP BY f.competencia_id, l.categoria_id ORDER BY total DESC`,
        )
        .all(usuarioId) as Linha[];
      for (const g of gastos) {
        const m = meses.get(Number(g.comp))!;
        m.gastos += Number(g.total);
        m.porCategoria.push({ categoriaId: g.cat === null ? null : Number(g.cat), total: Number(g.total) });
      }
      const receitas = db
        .prepare(
          `SELECT competencia_id AS comp, SUM(valor_centavos) AS total FROM receitas
           WHERE competencia_id IN (SELECT id FROM competencias WHERE usuario_id = ?) GROUP BY competencia_id`,
        )
        .all(usuarioId) as Linha[];
      for (const r of receitas) meses.get(Number(r.comp))!.receitas = Number(r.total);
      return [...meses.values()];
    },

    // ---------- competências (meses) ----------
    listarCompetencias(): Competencia[] {
      return db.prepare(`SELECT id, mes FROM competencias WHERE usuario_id = ? ORDER BY mes`).all(usuarioId) as unknown as Competencia[];
    },
    buscarCompetenciaPorMes(mes: string): Competencia | undefined {
      return db.prepare(`SELECT id, mes FROM competencias WHERE mes = ? AND usuario_id = ?`).get(mes, usuarioId) as Competencia | undefined;
    },
    criarCompetencia(mes: string): Competencia {
      return transacao(db, () => {
        const r = db.prepare(`INSERT INTO competencias (usuario_id, mes) VALUES (?, ?)`).run(usuarioId, mes);
        const id = Number(r.lastInsertRowid);
        garantirFaturas(id);
        return { id, mes };
      });
    },
    excluirCompetencia(id: number): boolean {
      return db.prepare(`DELETE FROM competencias WHERE id = ? AND usuario_id = ?`).run(id, usuarioId).changes > 0;
    },

    /** Cria o mês seguinte a partir deste, aplicando a virada de mês. */
    criarProximaCompetencia(origem: CompetenciaDetalhada): Competencia {
      const mes = proximoMes(origem.competencia.mes);
      return transacao(db, () => {
        const r = db.prepare(`INSERT INTO competencias (usuario_id, mes) VALUES (?, ?)`).run(usuarioId, mes);
        const id = Number(r.lastInsertRowid);
        garantirFaturas(id);
        const faturaPorLista = new Map(
          (db.prepare(`SELECT id, lista_id FROM faturas WHERE competencia_id = ?`).all(id) as Linha[]).map((f) => [
            Number(f.lista_id),
            Number(f.id),
          ]),
        );
        for (const f of origem.faturas) {
          const destino = faturaPorLista.get(f.listaId)!;
          for (const l of lancamentosDoProximoMes(f.lancamentos)) inserirLancamento(destino, l);
        }
        for (const rec of receitasDoProximoMes(origem.receitas)) inserirReceita(id, rec);
        return { id, mes };
      });
    },

    detalharCompetencia(id: number): CompetenciaDetalhada | undefined {
      const competencia = db.prepare(`SELECT id, mes FROM competencias WHERE id = ? AND usuario_id = ?`).get(id, usuarioId) as
        | Competencia
        | undefined;
      if (!competencia) return undefined;
      garantirFaturas(id);
      const listas = new Map(repo.listarListas().map((l) => [l.id, l]));
      const lancamentos = (
        db
          .prepare(
            `SELECT l.* FROM lancamentos l JOIN faturas f ON f.id = l.fatura_id
             WHERE f.competencia_id = ? ORDER BY l.id`,
          )
          .all(id) as Linha[]
      ).map(paraLancamento);
      const faturas: FaturaDetalhada[] = (
        db.prepare(`SELECT id, lista_id, paga FROM faturas WHERE competencia_id = ?`).all(id) as Linha[]
      )
        .map((f) => ({
          id: Number(f.id),
          listaId: Number(f.lista_id),
          paga: f.paga === 1,
          lista: listas.get(Number(f.lista_id))!,
          lancamentos: lancamentos.filter((l) => l.faturaId === Number(f.id)),
        }))
        .sort((a, b) => [...listas.keys()].indexOf(a.listaId) - [...listas.keys()].indexOf(b.listaId));
      const receitas = (
        db.prepare(`SELECT * FROM receitas WHERE competencia_id = ? ORDER BY id`).all(id) as Linha[]
      ).map(paraReceita);
      return { competencia, faturas, receitas, resumo: resumir(faturas, receitas) };
    },

    // ---------- faturas ----------
    marcarFatura(id: number, paga: boolean): boolean {
      return atualizar(db, 'faturas', id, { paga: bool(paga) }, daFatura);
    },
    existeFatura(id: number): boolean {
      return existe(db, 'faturas', id, daFatura);
    },

    // ---------- lançamentos ----------
    criarLancamento(faturaId: number, l: Omit<Lancamento, 'id' | 'faturaId'>): Lancamento {
      const id = inserirLancamento(faturaId, l);
      return { id, faturaId, ...l };
    },
    buscarLancamento(id: number): Lancamento | undefined {
      const r = db.prepare(`SELECT * FROM lancamentos WHERE id = ? AND ${doLancamento.sql}`).get(id, doLancamento.param) as Linha | undefined;
      return r && paraLancamento(r);
    },
    atualizarLancamento(id: number, l: Partial<Omit<Lancamento, 'id' | 'faturaId'>>): boolean {
      return atualizar(db, 'lancamentos', id, {
        descricao: l.descricao,
        valor_centavos: l.valorCentavos,
        parcela_atual: l.parcelaAtual,
        total_parcelas: l.totalParcelas,
        data: l.data,
        pago: bool(l.pago),
        categoria_id: l.categoriaId,
      }, doLancamento);
    },
    excluirLancamento(id: number): boolean {
      return db.prepare(`DELETE FROM lancamentos WHERE id = ? AND ${doLancamento.sql}`).run(id, doLancamento.param).changes > 0;
    },

    // ---------- receitas ----------
    criarReceita(competenciaId: number, r: Omit<Receita, 'id' | 'competenciaId'>): Receita {
      const id = inserirReceita(competenciaId, r);
      return { id, competenciaId, ...r };
    },
    atualizarReceita(id: number, r: Partial<Omit<Receita, 'id' | 'competenciaId'>>): boolean {
      return atualizar(db, 'receitas', id, {
        descricao: r.descricao,
        valor_centavos: r.valorCentavos,
        recorrente: bool(r.recorrente),
        recebido: bool(r.recebido),
      }, daReceita);
    },
    excluirReceita(id: number): boolean {
      return db.prepare(`DELETE FROM receitas WHERE id = ? AND ${daReceita.sql}`).run(id, daReceita.param).changes > 0;
    },
  };
  return repo;
}

export type Repositorio = ReturnType<typeof criarRepositorio>;
