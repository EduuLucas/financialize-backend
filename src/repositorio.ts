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
});

const paraReceita = (r: Linha): Receita => ({
  id: Number(r.id),
  competenciaId: Number(r.competencia_id),
  descricao: String(r.descricao),
  valorCentavos: Number(r.valor_centavos),
  recorrente: r.recorrente === 1,
  recebido: r.recebido === 1,
});

/** Monta o SET de um UPDATE só com os campos enviados. */
function atualizar(db: DatabaseSync, tabela: string, id: number, campos: Record<string, SQLInputValue | undefined>): boolean {
  const definidos = Object.entries(campos).filter(([, v]) => v !== undefined) as [string, SQLInputValue][];
  if (definidos.length === 0) return existe(db, tabela, id);
  const set = definidos.map(([c]) => `${c} = ?`).join(', ');
  const r = db.prepare(`UPDATE ${tabela} SET ${set} WHERE id = ?`).run(...definidos.map(([, v]) => v), id);
  return r.changes > 0;
}

function existe(db: DatabaseSync, tabela: string, id: number): boolean {
  return db.prepare(`SELECT 1 FROM ${tabela} WHERE id = ?`).get(id) !== undefined;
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

export function criarRepositorio(db: DatabaseSync) {
  /** Toda lista tem uma fatura em cada mês; cria as que faltam (ex.: lista criada depois do mês). */
  function garantirFaturas(competenciaId: number) {
    db.prepare(
      `INSERT OR IGNORE INTO faturas (lista_id, competencia_id) SELECT id, ? FROM listas`,
    ).run(competenciaId);
  }

  function inserirLancamento(faturaId: number, l: Omit<Lancamento, 'id' | 'faturaId'>): number {
    const r = db
      .prepare(
        `INSERT INTO lancamentos (fatura_id, descricao, valor_centavos, parcela_atual, total_parcelas, data, pago)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(faturaId, l.descricao, l.valorCentavos, l.parcelaAtual, l.totalParcelas, l.data, l.pago ? 1 : 0);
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
      return db.prepare(`SELECT id, nome, tipo FROM listas ORDER BY tipo DESC, id`).all() as unknown as Lista[];
    },
    criarLista(nome: string, tipo: TipoLista): Lista {
      const r = db.prepare(`INSERT INTO listas (nome, tipo) VALUES (?, ?)`).run(nome, tipo);
      return { id: Number(r.lastInsertRowid), nome, tipo };
    },
    renomearLista(id: number, nome: string): boolean {
      return atualizar(db, 'listas', id, { nome });
    },
    excluirLista(id: number): boolean {
      return db.prepare(`DELETE FROM listas WHERE id = ?`).run(id).changes > 0;
    },

    // ---------- competências (meses) ----------
    listarCompetencias(): Competencia[] {
      return db.prepare(`SELECT id, mes FROM competencias ORDER BY mes`).all() as unknown as Competencia[];
    },
    buscarCompetenciaPorMes(mes: string): Competencia | undefined {
      return db.prepare(`SELECT id, mes FROM competencias WHERE mes = ?`).get(mes) as Competencia | undefined;
    },
    criarCompetencia(mes: string): Competencia {
      return transacao(db, () => {
        const r = db.prepare(`INSERT INTO competencias (mes) VALUES (?)`).run(mes);
        const id = Number(r.lastInsertRowid);
        garantirFaturas(id);
        return { id, mes };
      });
    },
    excluirCompetencia(id: number): boolean {
      return db.prepare(`DELETE FROM competencias WHERE id = ?`).run(id).changes > 0;
    },

    /** Cria o mês seguinte a partir deste, aplicando a virada de mês. */
    criarProximaCompetencia(origem: CompetenciaDetalhada): Competencia {
      const mes = proximoMes(origem.competencia.mes);
      return transacao(db, () => {
        const r = db.prepare(`INSERT INTO competencias (mes) VALUES (?)`).run(mes);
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
      const competencia = db.prepare(`SELECT id, mes FROM competencias WHERE id = ?`).get(id) as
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
      return atualizar(db, 'faturas', id, { paga: bool(paga) });
    },
    existeFatura(id: number): boolean {
      return existe(db, 'faturas', id);
    },

    // ---------- lançamentos ----------
    criarLancamento(faturaId: number, l: Omit<Lancamento, 'id' | 'faturaId'>): Lancamento {
      const id = inserirLancamento(faturaId, l);
      return { id, faturaId, ...l };
    },
    buscarLancamento(id: number): Lancamento | undefined {
      const r = db.prepare(`SELECT * FROM lancamentos WHERE id = ?`).get(id) as Linha | undefined;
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
      });
    },
    excluirLancamento(id: number): boolean {
      return db.prepare(`DELETE FROM lancamentos WHERE id = ?`).run(id).changes > 0;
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
      });
    },
    excluirReceita(id: number): boolean {
      return db.prepare(`DELETE FROM receitas WHERE id = ?`).run(id).changes > 0;
    },
  };
  return repo;
}

export type Repositorio = ReturnType<typeof criarRepositorio>;
