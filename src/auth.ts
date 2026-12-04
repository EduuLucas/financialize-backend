import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import { transacao } from './repositorio.ts';
import { semearCategorias } from './db.ts';

const scryptAsync = promisify(scrypt) as (senha: string, sal: Buffer, tamanho: number) => Promise<Buffer>;

export interface Usuario {
  id: number;
  nome: string;
  email: string;
}

export const DIAS_DE_SESSAO = 30;

// ---------- senhas ----------

export async function hashSenha(senha: string): Promise<string> {
  const sal = randomBytes(16);
  const hash = await scryptAsync(senha, sal, 64);
  return `scrypt$${sal.toString('base64')}$${hash.toString('base64')}`;
}

export async function senhaConfere(senha: string, armazenado: string): Promise<boolean> {
  const [algoritmo, sal, hash] = armazenado.split('$');
  if (algoritmo !== 'scrypt' || !sal || !hash) return false;
  const esperado = Buffer.from(hash, 'base64');
  const calculado = await scryptAsync(senha, Buffer.from(sal, 'base64'), esperado.length);
  return timingSafeEqual(calculado, esperado);
}

/** Usado quando o e-mail não existe, para o login levar o mesmo tempo e não revelar quem tem conta. */
const HASH_FALSO = await hashSenha(randomBytes(8).toString('hex'));

// ---------- usuários ----------

export const normalizarEmail = (email: string) => email.trim().toLowerCase();

export class EmailJaCadastrado extends Error {}

/**
 * Cria o usuário com a lista "Contas fixas", que a planilha sempre teve. Se o banco é antigo e ainda tem
 * listas e meses sem dono, o primeiro usuário criado fica com eles.
 */
export async function criarUsuario(db: DatabaseSync, dados: { nome: string; email: string; senha: string }): Promise<Usuario> {
  const email = normalizarEmail(dados.email);
  const nome = dados.nome.trim();
  const senhaHash = await hashSenha(dados.senha);
  return transacao(db, () => {
    if (db.prepare('SELECT 1 FROM usuarios WHERE email = ?').get(email)) throw new EmailJaCadastrado();
    const primeiro = (db.prepare('SELECT COUNT(*) AS n FROM usuarios').get() as { n: number }).n === 0;
    const id = Number(
      db.prepare('INSERT INTO usuarios (nome, email, senha_hash) VALUES (?, ?, ?)').run(nome, email, senhaHash).lastInsertRowid,
    );
    if (primeiro) {
      db.prepare('UPDATE listas SET usuario_id = ? WHERE usuario_id IS NULL').run(id);
      db.prepare('UPDATE competencias SET usuario_id = ? WHERE usuario_id IS NULL').run(id);
    }
    const temFixas = db.prepare("SELECT 1 FROM listas WHERE usuario_id = ? AND tipo = 'fixas'").get(id);
    if (!temFixas) db.prepare("INSERT INTO listas (usuario_id, nome, tipo) VALUES (?, 'Contas fixas', 'fixas')").run(id);
    semearCategorias(db, id);
    return { id, nome, email };
  });
}

/** Confere e-mail e senha. Devolve o usuário, ou undefined se não bater. */
export async function autenticar(db: DatabaseSync, emailInformado: string, senha: string): Promise<Usuario | undefined> {
  const linha = db
    .prepare('SELECT id, nome, email, senha_hash FROM usuarios WHERE email = ?')
    .get(normalizarEmail(emailInformado)) as (Usuario & { senha_hash: string }) | undefined;
  const confere = await senhaConfere(senha, linha?.senha_hash ?? HASH_FALSO);
  return linha && confere ? { id: linha.id, nome: linha.nome, email: linha.email } : undefined;
}

// ---------- sessões ----------

const hashDoToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** Cria uma sessão e devolve o token. No banco fica só o hash dele. */
export function criarSessao(db: DatabaseSync, usuarioId: number): string {
  const token = randomBytes(32).toString('base64url');
  db.prepare("DELETE FROM sessoes WHERE expira_em <= datetime('now')").run();
  db.prepare(`INSERT INTO sessoes (token_hash, usuario_id, expira_em) VALUES (?, ?, datetime('now', '+${DIAS_DE_SESSAO} days'))`).run(
    hashDoToken(token),
    usuarioId,
  );
  return token;
}

export function usuarioDoToken(db: DatabaseSync, token: string): Usuario | undefined {
  return db
    .prepare(
      `SELECT u.id, u.nome, u.email FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
       WHERE s.token_hash = ? AND s.expira_em > datetime('now')`,
    )
    .get(hashDoToken(token)) as Usuario | undefined;
}

export function encerrarSessao(db: DatabaseSync, token: string) {
  db.prepare('DELETE FROM sessoes WHERE token_hash = ?').run(hashDoToken(token));
}

// ---------- limite de tentativas de login ----------

/** Barra quem erra a senha demais: 10 erros por e-mail em 15 minutos. Fica em memória. */
export function criarLimitador(maximo = 10, janelaMs = 15 * 60 * 1000) {
  const erros = new Map<string, { n: number; ate: number }>();
  return {
    bloqueado(chave: string): boolean {
      const e = erros.get(chave);
      if (e && e.ate <= Date.now()) erros.delete(chave);
      return (erros.get(chave)?.n ?? 0) >= maximo;
    },
    falhou(chave: string) {
      const e = erros.get(chave);
      erros.set(chave, { n: (e && e.ate > Date.now() ? e.n : 0) + 1, ate: e && e.ate > Date.now() ? e.ate : Date.now() + janelaMs });
    },
    acertou(chave: string) {
      erros.delete(chave);
    },
  };
}
