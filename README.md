# Distributed Wagering Processor

Serviço financeiro distribuído para processamento de transações de apostas (`BET`, `WIN`, `LOSS`, `REFUND`, `ROLLBACK`) com controle de concorrência por wallet, ledger imutável, idempotência persistente, inbox/outbox transacional e consumo via SQS FIFO.

---

## Stack

- **Runtime / Package Manager / Tests**: Bun 1.x
- **Linguagem**: TypeScript (strict)
- **Framework**: NestJS
- **ORM / Migrations**: MikroORM + PostgreSQL 16
- **Mensageria**: AWS SQS via LocalStack (`wager-transactions.fifo`, `wager-transactions-dlq.fifo`, `wager-events.fifo`)
- **Precisão Monetária**: `decimal.js` + `NUMERIC(20, 2)`

---

## Subindo o Ambiente Local

### 1. Subir PostgreSQL, LocalStack e Aplicação via Docker Compose

```bash
docker compose up --build -d
```

Para subir com **3 instâncias** simultâneas (`3000`, `3001`, `3002`):

```bash
docker compose --profile cluster up --build -d
```

### 2. Executar Localmente com Bun (com Postgres e LocalStack no Docker)

```bash
cp .env.example .env
docker compose up -d postgres localstack
bun install
bun run migrate:up
bun run start
```

### Migrations

```bash
bun run migrate:up
bun run migrate:down
```

---

## Testes

### Testes Unitários

```bash
bun run test:unit
```

### Testes de Integração e Concorrência (requer PostgreSQL e LocalStack rodando)

```bash
bun run test:integration
bun run test:concurrency
```

Ou executar toda a suíte:

```bash
bun run test:all
```

### Teste de Carga (`test:load`)

Com a aplicação e dependências rodando:

```bash
bun run test:load
```

Variáveis opcionais: `LOAD_TEST_BASE_URL` (default `http://127.0.0.1:3000`), `LOAD_WALLETS`, `LOAD_TX_PER_WALLET`, `LOAD_CONCURRENCY`.

---

## Endpoints Principais

| Método | Rota | Descrição |
|---|---|---|
| `POST` | `/wallets` | Cria wallet (e transação interna `OPENING` se saldo inicial > 0) |
| `GET` | `/wallets/:walletId` | Consulta saldo e versão da wallet |
| `GET` | `/wallets/:walletId/ledger?cursor=...&limit=50` | Consulta paginada por cursor opaco |
| `POST` | `/wallets/:walletId/reconciliation` | Compara saldo armazenado com a soma do ledger |
| `POST` | `/wagering/transactions` | Processa transação (requer header `Idempotency-Key`) |
| `GET` | `/wagering/transactions/:transactionId` | Consulta transação por ID |
| `GET` | `/providers/:providerId/wagering/transactions/:externalTransactionId` | Consulta por provedor e ID externo |
| `GET` | `/health/live` | Liveness check |
| `GET` | `/health/ready` | Readiness check (PostgreSQL + SQS) |
| `GET` | `/metrics` | Métricas no formato Prometheus |

---

## Documentação de Arquitetura

Consulte [`ARCHITECTURE.md`](./ARCHITECTURE.md) para decisões técnicas, mapeamento de `Money`, estratégia de concorrência, taxonomia de `FailureCode`, modelo de idempotência, outbox/inbox e trade-offs.
