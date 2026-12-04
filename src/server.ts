import { abrirBanco } from './db.ts';
import { construirApp } from './app.ts';

const porta = Number(process.env.PORT ?? 3000);
const caminhoBanco = process.env.DB_PATH ?? 'data/financialize.db';
const host = process.env.HOST ?? '127.0.0.1';
const origem = process.env.FRONTEND_ORIGIN?.split(',');

const permitirCadastro = process.env.PERMITIR_CADASTRO === 'true';

const app = construirApp(abrirBanco(caminhoBanco), { origemFrontend: origem, permitirCadastro });

app.listen({ port: porta, host }).then(() => {
  console.log(`Financialize backend em http://${host}:${porta} (banco: ${caminhoBanco})`);
});
