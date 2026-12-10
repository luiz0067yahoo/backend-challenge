# Architecture — Distributed Wagering Processor

## 1. Visão Geral e Camadas

O serviço segue uma separação direta em quatro camadas para isolar regras financeiras de detalhes de transporte e persistência:

- `src/domain`: entidades e objetos de valor em TypeScript puro (`Money`, `Wallet`, `WagerTransaction`, `WalletLedgerEntry`, `InboxMessage`, `OutboxMessage`, `IntegrationEvent`). Não há importações de NestJS ou MikroORM.
- `src/application`: casos de uso (`CreateWalletUseCase`, `ProcessWagerTransactionUseCase`, `ProcessPendingReferencesUseCase`, `ReconcileWalletUseCase`, consultas), portas (`EventPublisherPort`, `ProviderIdentityPort`), DTOs (`zod`) e workers (`SqsWagerConsumer`, `OutboxPublisherWorker`, `PendingReferenceWorker`).
- `src/infrastructure`: integração com PostgreSQL via MikroORM (`EntitySchema`, migrations reversíveis, consultas transacionais), cliente SQS, logger JSON estruturado e registro de métricas em formato Prometheus.
- `src/presentation`: controllers HTTP, `ZodValidationPipe`, `DomainExceptionFilter` e `ProviderAuthGuard`.

---

## 2. Autenticação e Ponto de Extensão (`ProviderIdentityPort`)

Conforme especificado no desafio, autenticação não foi implementada de forma artesanal nem acoplada ao domínio. O ponto de extensão está explícito em:

- `src/application/ports/provider-identity.port.ts` (`ProviderIdentityPort` e `NoopProviderIdentityAdapter`)
- `src/presentation/guards/provider-auth.guard.ts` (`ProviderAuthGuard`, global via `APP_GUARD`, com decorator `@Public()` nos endpoints `/health/live`, `/health/ready` e `/metrics`)

### Desenho para Produção com IdP Externo (Keycloak / Zitadel)

1. Cada provedor recebe um `client_id` OIDC (fluxo `client_credentials`) com claim `provider_id` e scopes específicos (ex.: `wagering:write`, `wallets:read`).
2. Um adapter `OidcProviderIdentityAdapter` implementa `ProviderIdentityPort` validando a assinatura RS256/ES256 via JWKS do IdP, `iss`, `aud` e `exp`.
3. Com `AUTH_ENABLED=true`, requisições sem token válido recebem `401 Unauthorized`, e o controller pode verificar se `identity.providerId` corresponde ao `providerId` do payload (`403 Forbidden` em caso de divergência).

---

## 3. ORM, Mapeamento de `Money` e Estratégia Transacional

### Escolha do MikroORM

Foi adotado **MikroORM 6** com `@mikro-orm/postgresql` e `@mikro-orm/migrations`:

- Suporta `EntitySchema` desacoplado das classes de domínio (preservando construtores `private`, factories estáticas e `rehydrate()`).
- Oferece `em.transactional()` com escopo explícito de conexão e rollback automático.
- Migrations versionadas e reversíveis (`up()` e `down()`) registradas explicitamente via `migrationsList`, evitando problemas de resolução de glob em Bun.

### Mapeamento de `Money`

- No domínio, `Money` usa `decimal.js` com precisão 28 e arredondamento `ROUND_HALF_UP`, aceitando e serializando apenas strings decimais com escala fixa de 2 casas (`"25.00"`).
- No PostgreSQL, saldo e valores monetários usam `NUMERIC(20, 2)` e `CHAR(3)` para moeda ISO-4217. O driver `pg` retorna `NUMERIC` como `string`, permitindo reidratação direta via `Money.from({ amount, currency })` sem nunca passar por `number`.

### Transação Única (Wallet + Transação + Ledger + Inbox + Outbox)

Todas as gravações financeiras ocorrem dentro de uma única transação SQL (`em.transactional`). Caso qualquer etapa falhe (ex.: erro de inserção na outbox ou violação de constraint), toda a transação sofre rollback.

---

## 4. Concorrência, Locks e Múltiplas Instâncias

- **Unidade de concorrência**: `walletId`. Não existe lock global.
- **Estratégia combinada**:
  1. **Pessimistic row lock por wallet**: `SELECT ... FROM wallets WHERE id = ? FOR UPDATE`. Serializa apenas operações sobre a mesma wallet, permitindo paralelismo total entre wallets distintas e segurança entre 3 ou mais instâncias da aplicação.
  2. **Check otimista complementar**: `UPDATE wallets SET balance = ?, version = ?, updated_at = ? WHERE id = ? AND version = ?`. `version` inicia em `1` na abertura da wallet e incrementa exclusivamente quando o saldo é alterado (`LOSS` e `REJECTED` não alteram `version`).
  3. **Ordem fixa de locks**: tanto o fluxo HTTP/SQS quanto o worker `PENDING_REFERENCE` bloqueiam primeiro `wallets` e depois `wager_transactions`, eliminando deadlocks cruzados.
  4. **Retry transitório**: erros `40001` (serialization) e `40P01` (deadlock) são contabilizados em `wallet_lock_conflicts_total` e reexecutados até 3 vezes.

### Garantias no Schema do PostgreSQL

- `uq_wallets_player_currency`: `UNIQUE (player_id, currency)`
- `chk_wallets_balance_non_negative`: `CHECK (balance >= 0)`
- `uq_wager_tx_idempotency_key`: `UNIQUE (idempotency_key)`
- `uq_wager_tx_provider_ext`: `UNIQUE (provider_id, external_transaction_id)`
- `uq_wager_tx_single_reversal_per_kind`: índice único parcial em `(reference_transaction_id, kind)` quando `status = 'PROCESSED'` e `kind IN ('REFUND', 'ROLLBACK')`
- `uq_ledger_tx_id`: `UNIQUE (transaction_id)`
- `chk_ledger_arithmetic`: valida `balance_after = balance_before ± amount` no banco
- `trg_wallet_ledger_immutable`: trigger `BEFORE UPDATE OR DELETE` que lança exceção tornando `wallet_ledger_entries` estritamente append-only
- `uq_inbox_consumer_message`: `UNIQUE (consumer_name, message_id)`

---

## 5. Máquina de Estados de `WagerTransaction`

```
PENDING ──► PROCESSED          (terminal)
   │   ├──► REJECTED           (terminal)
   │   ├──► FAILED             (terminal)
   │   └──► PENDING_REFERENCE ──► PROCESSED (terminal)
                       │     ├──► REJECTED  (terminal)
                       │     └──► FAILED    (terminal)
```

Transições a partir de `PROCESSED`, `REJECTED` ou `FAILED` lançam `InvalidTransactionStateError`.

---

## 6. Idempotência e `payloadHash`

- O header `Idempotency-Key` é obrigatório no endpoint `POST /wagering/transactions` (padrão recomendado: `"{providerId}:{externalTransactionId}"`).
- **Algoritmo do `payloadHash`**:
  1. Extrai apenas o subconjunto de campos de negócio (`providerId`, `externalTransactionId`, `playerId`, `walletId`, `roundId`, `gameId`, `kind`, `money: { amount, currency }`, e `referenceExternalTransactionId` se presente). Headers e metadados de transporte não entram no hash.
  2. Gera JSON canônico ordenando recursivamente as chaves dos objetos em ordem lexicográfica (`canonicalJson`).
  3. Calcula `SHA-256` em hexadecimal (64 caracteres).
- **Replay fiel**: o campo `observed_balance` grava o saldo da wallet no instante em que a transação foi resolvida (`PROCESSED`, `REJECTED` ou `PENDING_REFERENCE`), garantindo que replays retornem exatamente o resultado original mesmo após outras apostas modificarem o saldo posteriormente.
- Reutilizar a mesma `Idempotency-Key` com `payloadHash` divergente retorna `409 Conflict`.

---

## 7. Referências Fora de Ordem (`PENDING_REFERENCE`)

Quando `REFUND`, `ROLLBACK` (ou `WIN` com `referenceExternalTransactionId` informado) chega antes da transação referenciada ou enquanto a referência ainda está `PENDING` / `PENDING_REFERENCE`:

1. A transação é persistida em `PENDING_REFERENCE` com `next_attempt_at` inicializado para `now + PENDING_REF_BASE_DELAY_MS` (padrão `500ms`) e evento `WagerTransactionPendingReference` gravado na outbox.
2. O `PendingReferenceWorker` reavalia periodicamente lotes vencidos usando backoff exponencial (`min(maxDelayMs, baseDelayMs * 2^(attempts - 1))`).
3. **Limites configuráveis**:
   - `PENDING_REF_MAX_ATTEMPTS = 8`
   - `PENDING_REF_TTL_MS = 120000` (2 minutos)
   Esgotado qualquer um dos dois limites, a transação transiciona para `REJECTED` com `failureCode = REFERENCE_NOT_FOUND` e publica `WagerTransactionRejected`.

---

## 8. Taxonomia de `FailureCode` e Mapeamento HTTP

| `FailureCode` | Significado | Ação esperada do provedor |
|---|---|---|
| `INSUFFICIENT_BALANCE` | Saldo insuficiente para `BET` | Não reenviar sem novo saldo |
| `REVERSAL_NEGATIVE_BALANCE` | `ROLLBACK` de `WIN`/`REFUND` deixaria saldo negativo | Tratar operacionalmente (disputa/ajuste manual) |
| `WALLET_NOT_FOUND` | Wallet inexistente | Verificar `walletId` / criar wallet |
| `CURRENCY_MISMATCH` | Moeda difere da wallet | Corrigir payload |
| `PLAYER_MISMATCH` | `playerId` difere do dono da wallet | Corrigir payload |
| `REFERENCE_NOT_FOUND` | Referência não encontrada após TTL/tentativas | Verificar se transação original foi enviada |
| `REFERENCE_NOT_PROCESSED` | Referência terminou `REJECTED` ou `FAILED` | Não é possível reverter operação não aplicada |
| `INVALID_REFERENCE_KIND` | `REFUND` fora de `BET` ou `ROLLBACK` em tipo inválido | Corrigir `kind` / referência |
| `REFERENCE_MISMATCH` | Divergência de `playerId`, `walletId`, `currency` ou `roundId` | Corrigir payload |
| `REFERENCE_AMOUNT_MISMATCH` | Valor da reversão difere da referência | Corrigir `money.amount` |
| `ALREADY_REVERSED` | Referência já revertida por operação do mesmo tipo | Ignorar / já revertida |
| `INTERNAL_ERROR` | Falha permanente inesperada | Acionar suporte |

### Status HTTP

- `201 Created`: transação `PROCESSED` na primeira execução (ou wallet criada)
- `200 OK`: consultas (`GET`), reconciliação (`POST /reconciliation`) ou replay idempotente de transação `PROCESSED`
- `202 Accepted`: transação aceita em `PENDING_REFERENCE` (primeira execução ou replay)
- `400 Bad Request`: payload inválido, `Money` inválido, `OPENING` submetido externamente ou `Idempotency-Key` ausente
- `404 Not Found`: wallet ou transação não encontrada
- `409 Conflict`: `Idempotency-Key` com payload divergente, `externalTransactionId` duplicado com outra key ou wallet duplicada para `(playerId, currency)`
- `422 Unprocessable Entity`: rejeição por regra de negócio (`REJECTED` com `failureCode`)
- `503 Service Unavailable`: falha transitória de banco/SQS (`/health/ready` ou erro transitório de infraestrutura) — seguro para retry pelo provedor

---

## 9. Mensageria SQS e Transactional Outbox

- **Filas FIFO**: `wager-transactions.fifo` (com `RedrivePolicy` `maxReceiveCount=3` para `wager-transactions-dlq.fifo`) e `wager-events.fifo`.
- **Inbox persistente**: tabela `inbox_messages` com chave única `(consumer_name, message_id)` gravada na mesma transação SQL. O `DeleteMessage` (ack) só ocorre após o commit do PostgreSQL.
- **Classificação de erros no consumidor**:
  - Rejeições de domínio persistidas (`PROCESSED`, `REJECTED`, `PENDING_REFERENCE`): commit + ack.
  - Payload inválido (`INVALID_JSON`, `INVALID_SCHEMA`), `WALLET_NOT_FOUND`, `IDEMPOTENCY_CONFLICT`: enviado para DLQ + ack para não travar o grupo FIFO.
  - Erros transitórios de infraestrutura: sem ack, com `ChangeMessageVisibility` em backoff exponencial até o limite de tentativas, movendo para DLQ ao atingir `SQS_MAX_RECEIVE_COUNT`.
- **Outbox com múltiplos publishers**: `OutboxPublisherWorker` utiliza `SELECT ... FOR UPDATE SKIP LOCKED` para que múltiplas instâncias publiquem lotes disjuntos simultaneamente sem bloqueio mútuo.
- **Shutdown gracioso**: em `SIGTERM`/`SIGINT`, o app para de iniciar novos polls e aguarda drenagem dos workers antes de fechar conexões.

---

## 10. Trade-offs e Limitações Conhecidas

1. **Lock pessimista na wallet (`FOR UPDATE`)**: garante correção simples e previsível para hot wallets, mas serializa transações da mesma wallet. Para cargas extremas por único jogador, seria possível particionar em sub-contas ou aplicar batching.
2. **Publicação de outbox em lote dentro da transação de claim**: mantém múltiplos publishers seguros via `SKIP LOCKED` e evita estado intermediário de "in-flight", ao custo de manter a transação de leitura aberta durante o envio ao SQS (mitigado por `OUTBOX_BATCH_SIZE=50`).
3. **Métricas em memória por instância**: o endpoint `/metrics` expõe métricas no formato Prometheus por processo; em cluster, o Prometheus realiza scrape de cada instância.
