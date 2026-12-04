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
`FRONTEND_ORIGIN` (origens liberadas no CORS, separadas por vírgula; padrão http://localhost:5173).

## Rotas

| Método | Rota | O que faz |
|---|---|---|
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
