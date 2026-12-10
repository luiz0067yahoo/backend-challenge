import { EntityManager } from '@mikro-orm/postgresql';
import { Inject, Injectable } from '@nestjs/common';
import { FailureCode, NotFoundDomainError, ValidationDomainError } from '../../domain/errors';
import { MoneyProps } from '../../domain/money';
import { LedgerDirection } from '../../domain/wallet-ledger-entry';
import { WageringRepository } from '../../infrastructure/persistence/wagering.repository';

export interface LedgerEntryView {
  id: string;
  walletId: string;
  transactionId: string;
  direction: LedgerDirection;
  money: MoneyProps;
  balanceBefore: MoneyProps;
  balanceAfter: MoneyProps;
  createdAt: string;
}

export interface WalletLedgerPageView {
  walletId: string;
  entries: LedgerEntryView[];
  nextCursor: string | null;
}

@Injectable()
export class GetWalletLedgerUseCase {
  constructor(@Inject(EntityManager) private readonly em: EntityManager) {}

  async execute(walletId: string, cursor?: string, limit = 50): Promise<WalletLedgerPageView> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new ValidationDomainError('limit must be an integer between 1 and 200');
    }

    const conn = this.em.getConnection();
    const wallet = await WageringRepository.findWalletById(conn, walletId);
    if (!wallet) {
      throw new NotFoundDomainError(`Wallet ${walletId} not found`, FailureCode.WALLET_NOT_FOUND);
    }

    const page = await WageringRepository.getLedgerPage(conn, walletId, limit, cursor);
    return {
      walletId,
      entries: page.entries.map((entry) => ({
        id: entry.id,
        walletId: entry.walletId,
        transactionId: entry.transactionId,
        direction: entry.direction,
        money: entry.money.toJSON(),
        balanceBefore: entry.balanceBefore.toJSON(),
        balanceAfter: entry.balanceAfter.toJSON(),
        createdAt: entry.createdAt.toISOString(),
      })),
      nextCursor: page.nextCursor,
    };
  }
}
