# financialize-backend

Backend do projeto Financialize: a lógica da planilha de controle financeiro como API.
O modelo e as regras estão em [docs/modelo-da-planilha.md](docs/modelo-da-planilha.md).

Node 24+ (roda TypeScript direto e usa o SQLite embutido do Node; não há build nem banco externo).

```bash
npm install
npm run dev      # http://localhost:3000, banco em data/financialize.db
npm test         # regras de cálculo, virada de mês e API
npm run check    # checagem de tipos
```

Variáveis opcionais: `PORT` (3000), `DB_PATH` (data/financialize.db),
`FRONTEND_ORIGIN` (origens liberadas no CORS, separadas por vírgula; padrão http://localhost:5173),
`HOST` (127.0.0.1; no Docker é 0.0.0.0), `PERMITIR_CADASTRO` (`true` deixa qualquer pessoa criar conta; padrão `false`).

## Contas de usuário

Cada usuário tem os próprios dados: listas, meses, lançamentos e receitas nunca aparecem para outra conta
(o que é de outro usuário responde 404). As senhas ficam com hash scrypt. O login devolve um token de sessão
(30 dias), que vai no cabeçalho `Authorization: Bearer <token>`; no banco fica só o hash dele.
Mais de 10 senhas erradas para o mesmo e-mail em 15 minutos bloqueiam o login dele por um tempo.

Quem cria contas: com `PERMITIR_CADASTRO=true` qualquer um cria a sua pela tela de cadastro. Deixe `false` depois
de criar as contas que precisa.

Banco criado antes das contas existirem é migrado sozinho ao abrir (`PRAGMA user_version`), sem perder nada:
as listas e os meses antigos ficam com o **primeiro usuário que for criado**.

## Rotas

Todas exigem login, exceto `/cadastro`, `/login` e `/saude`.

| Método | Rota | O que faz |
|---|---|---|
| POST | `/cadastro` | `{ nome, email, senha }` (senha de 8+ caracteres); só se `PERMITIR_CADASTRO=true` |
| POST | `/login` | `{ email, senha }` → `{ token, usuario }` |
| GET | `/saude` | `{ ok: true }`, para monitoramento |
| GET | `/eu` | Usuário da sessão |
| POST | `/logout` | Encerra a sessão |
| GET/POST | `/listas` | Listas de gastos (contas fixas e cartões) |
| PATCH/DELETE | `/listas/:id` | Renomear / excluir (apaga os lançamentos em todos os meses) |
| GET/POST | `/competencias` | Meses (`{ "mes": "2026-12" }`) |
| GET | `/competencias/:id` | Mês completo: faturas, lançamentos, receitas e todos os indicadores |
| POST | `/competencias/:id/proxima` | Virada de mês |
| DELETE | `/competencias/:id` | Excluir o mês |
| PATCH | `/faturas/:id` | `{ "paga": true }` |
| POST | `/faturas/:id/lancamentos` | Novo lançamento na lista daquele mês |
| PATCH/DELETE | `/lancamentos/:id` | Editar / excluir |
| POST | `/competencias/:id/receitas` | Nova receita |
| PATCH/DELETE | `/receitas/:id` | Editar / excluir |

Valores sempre em centavos (`valorCentavos`).
