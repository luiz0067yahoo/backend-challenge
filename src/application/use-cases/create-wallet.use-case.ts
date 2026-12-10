import { randomUUID } from 'node:crypto';
import { EntityManager } from '@mikro-orm/postgresql';
import { Inject, Injectable } from '@nestjs/common';
import { ConflictDomainError } from '../../domain/errors';
import { WagerTransactionProcessed } from '../../domain/events/wager-transaction-processed.event';
import { WalletBalanceChanged } from '../../domain/events/wallet-balance-changed.event';
import { Money, MoneyProps } from '../../domain/money';
import { OutboxMessage } from '../../domain/outbox-message';
import { WagerTransaction } from '../../domain/wager-transaction';
import { Wallet } from '../../domain/wallet';
import { LedgerDirection, WalletLedgerEntry } from '../../domain/wallet-ledger-entry';
import {
  getPgErrorCode,
  WageringRepository,
} from '../../infrastructure/persistence/wagering.repository';
import { CreateWalletInput } from '../dto/schemas';

export interface CreateWalletResult {
  id: string;
  playerId: string;
  balance: MoneyProps;
  version: number;
}

@Injectable()
export class CreateWalletUseCase {
  constructor(@Inject(EntityManager) private readonly em: EntityManager) {}

  async execute(input: CreateWalletInput, correlationId: string): Promise<CreateWalletResult> {
    const initialBalance = Money.from(input.initialBalance);
    const now = new Date();
    const wallet = Wallet.open({
      id: randomUUID(),
      playerId: input.playerId,
      initialBalance,
      createdAt: now,
    });

    try {
      await this.em.transactional(async (txEm) => {
        const conn = txEm.getConnection();
        await WageringRepository.insertWallet(conn, wallet);

        if (initialBalance.isPositive()) {
          const openingTx = WagerTransaction.createOpening({
            id: randomUUID(),
            walletId: wallet.id,
            playerId: wallet.playerId,
            money: initialBalance,
            observedBalance: wallet.balance,
            createdAt: now,
          });
          const entry = WalletLedgerEntry.create({
            id: randomUUID(),
            walletId: wallet.id,
            transactionId: openingTx.id,
            direction: LedgerDirection.Credit,
            money: initialBalance,
            balanceBefore: Money.zero(initialBalance.currency),
            balanceAfter: wallet.balance,
            createdAt: now,
          });

          await WageringRepository.insertTransaction(conn, openingTx);
          await WageringRepository.insertLedgerEntry(conn, entry);

          const outbox = [
            OutboxMessage.enqueue(
              WagerTransactionProcessed.from(openingTx, {
                eventId: randomUUID(),
                correlationId,
                occurredAt: now,
              }),
            ),
            OutboxMessage.enqueue(
              WalletBalanceChanged.from(wallet, entry, {
                eventId: randomUUID(),
                correlationId,
                occurredAt: now,
              }),
            ),
          ];
          await WageringRepository.insertOutboxMessages(conn, outbox);
        }
      });
    } catch (err) {
      if (getPgErrorCode(err) === '23505') {
        throw new ConflictDomainError(
          `Wallet already exists for player ${input.playerId} and currency ${initialBalance.currency}`,
          'WALLET_ALREADY_EXISTS',
        );
      }
      throw err;
    }

    return {
      id: wallet.id,
      playerId: wallet.playerId,
      balance: wallet.balance.toJSON(),
      version: wallet.version,
    };
  }
}
