# Modelo da planilha financeira

Este documento descreve o que a planilha de controle financeiro faz (abas, colunas,
fórmulas e regras implícitas) e como isso foi levado para o Financialize.
Ele descreve só a **estrutura e as regras**: nenhum dado da planilha foi trazido para o projeto.

Convenção: trechos marcados como **(inferido)** são interpretação do uso, não estão escritos em fórmula.

---

## 1. Visão geral

A planilha controla **um mês por vez** e responde a quatro perguntas:

1. Quanto ainda falta pagar este mês? (contas fixas + faturas de cartão)
2. Quanto ainda falta receber este mês?
3. Quanto sobra se eu receber e pagar tudo o que está pendente?
4. Quanto devo gastar no mês que vem, considerando que algumas compras acabam agora?

| Aba | Papel |
|---|---|
| **Geral** | Painel: contas fixas do mês, resumo de cada cartão, receitas e os indicadores finais |
| Uma aba por cartão | Lista de lançamentos do cartão (uma das abas tem dois cartões lado a lado) |
| **Por Categoria** | Resumo por categoria com valores digitados à mão. **Fora do escopo por enquanto** |

---

## 2. O bloco padrão: "lista de gastos"

As contas fixas (aba Geral) e cada cartão usam **o mesmo layout de 6 colunas**.

### Linhas de lançamento (linha 2 em diante)

| Coluna | Conteúdo | Significado |
|---|---|---|
| A | número | **Valor** do lançamento neste mês (valor da parcela, se parcelado) |
| B | texto | **Descrição** |
| C | número | **Parcelas restantes**, contando a do mês. `0` = recorrente sem fim; `1` = à vista ou última parcela; `n` = faltam n |
| D | `=A*C` | **Saldo parcelado**: quanto ainda falta pagar desse lançamento no total |
| E | data | Data (nenhuma fórmula usa) |
| F | texto | **Status**: vazio = pendente; qualquer texto = pago |

### Linha de cabeçalho (linha 1)

| Célula | Fórmula | Significado |
|---|---|---|
| A1 | texto | Nome da lista |
| B1 | `=SUMIF(F:F,"",A:A)` | **Pendente**: soma dos lançamentos não pagos |
| D1 | `=SUM(D:D)` | **Saldo parcelado total**, pagos ou não |
| E1 | data | Data de referência da lista |
| F1 | `=SUMIFS(D:D, C:C,"1", F:F,"")` | **Diminutivo**: pendentes com 1 parcela restante, ou seja, o que **não se repete** no mês seguinte |

---

## 3. Aba Geral

### 3.1 Contas fixas
Uma lista de gastos como a da seção 2, para contas pagas fora do cartão.

### 3.2 Resumo das listas (colunas G:I)
Cada linha puxa `B1` (pendente) e `A1` (nome) de uma lista, incluindo as contas fixas.
A coluna **I** é o status da fatura daquela lista (vazio = em aberto).

- **H1 "Gastos Total Mensais"** `=SUMIF(I:I,"",G:G)`: soma do pendente das listas com fatura em aberto.

### 3.3 Receitas (linha 16 em diante)
A = valor, B = descrição, C = status (vazio = a receber; `PG` = recebido).

- **B15** `=SUMIF(C:C,"",A:A)`: **a receber**. O rótulo ao lado diz "Recebidos", mas o valor é o que falta receber.
- **C15** `=SUMIF(C:C,"PG",A:A)`: **já recebido**.

### 3.4 Indicadores finais (linha 15)

| Rótulo | Fórmula | Regra |
|---|---|---|
| Resultante esperados para gastos mensais | `=B15-H1` | a receber − gastos totais |
| Diminutivos mensais | soma dos `F1` de todas as listas | o que termina este mês |
| Gastos futuros esperados | `=H1-(diminutivos)` | previsão do mês seguinte |

---

## 4. Ciclo mensal (inferido)

A planilha não tem histórico. A virada de mês é feita à mão:

1. Remover os lançamentos com 1 parcela restante (terminaram).
2. Diminuir em 1 as parcelas restantes dos demais parcelados.
3. Manter os recorrentes.
4. Limpar todos os status (lançamentos, faturas e receitas voltam a pendente).

---

## 5. Problemas da planilha (não copiados)

1. O saldo parcelado das contas fixas soma uma coluna vazia, então aparece sempre 0.
2. Um saldo parcelado está digitado à mão em vez de calculado.
3. "Já recebido" cobre só parte das linhas de receita, enquanto "a receber" cobre todas.
4. Status sem padrão (`PG`, `pg`); a regra efetiva é "qualquer texto = pago".
5. As datas dos lançamentos sobem um dia por linha (preenchimento arrastado), então não refletem a data real.
6. "Por Categoria" não é ligada ao resto, está desatualizada e conta um gasto duas vezes.
7. A aba de um banco contém cartões de outras bandeiras; o rótulo "Recebidos" mostra o valor a receber.

---

## 6. Decisões para o código

| # | Decisão |
|---|---|
| 1 | **Cada mês é guardado separadamente** (`competencias`). A virada cria o mês seguinte e o anterior fica intacto. |
| 2 | **Lista com fatura paga sai dos gastos totais e também dos diminutivos** (a planilha só a tirava dos gastos totais). |
| 3 | **Parcelas guardadas como "parcela atual / total"** (ex.: 3/10). Recorrente = as duas vazias; à vista = 1/1. Parcelas restantes = total − atual + 1. |
| 4 | **Receitas têm o campo `recorrente`**: só elas são copiadas na virada, como "a receber". |
| 5 | Os problemas da seção 5 foram corrigidos: saldo parcelado sempre calculado para todas as listas, totais de receita cobrem todas as receitas, status é booleano. |
| — | Valores em **centavos inteiros**. Totais **calculados**, nunca armazenados. |
| — | Categorias ficam para depois. Contas de usuário já existem: cada uma com os próprios dados (ver README). |

---

## 7. Regras de cálculo implementadas

Código: `src/domain/calculos.ts` (regras) e `src/domain/virada.ts` (virada de mês).

```
parcelasRestantes(i) = recorrente ? 0 : total − atual + 1
terminaNoMes(i)      = parcelasRestantes(i) = 1

pendente(L)          = Σ valor        dos lançamentos não pagos
saldoParcelado(L)    = Σ valor × parcelasRestantes
diminutivo(L)        = Σ valor        dos lançamentos não pagos que terminam no mês

gastosTotais         = Σ pendente(L)    das listas com fatura em aberto
diminutivos          = Σ diminutivo(L)  das listas com fatura em aberto
gastosFuturos        = gastosTotais − diminutivos
aReceber             = Σ valor das receitas não recebidas
recebido             = Σ valor das receitas recebidas
resultanteEsperado   = aReceber − gastosTotais
```

Virada de mês (`POST /competencias/:id/proxima`):
- toda lista ganha uma fatura em aberto no mês novo;
- recorrentes são copiados; parcelados avançam uma parcela; os que terminam no mês saem;
- tudo volta a pendente; só receitas recorrentes são copiadas, como a receber.

---

## 8. Modelo de dados

```
listas        (id, nome, tipo: 'fixas' | 'cartao')
competencias  (id, mes 'AAAA-MM' único)
faturas       (id, lista_id, competencia_id, paga)           -- uma por lista por mês
lancamentos   (id, fatura_id, descricao, valor_centavos,
               parcela_atual?, total_parcelas?, data?, pago)  -- ambos nulos = recorrente
receitas      (id, competencia_id, descricao, valor_centavos, recorrente, recebido)
```

A lista "Contas fixas" já nasce criada, vazia, como na planilha.
