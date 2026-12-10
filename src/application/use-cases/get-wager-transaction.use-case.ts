import { EntityManager } from '@mikro-orm/postgresql';
import { Inject, Injectable } from '@nestjs/common';
import { FailureCode, NotFoundDomainError } from '../../domain/errors';
import { MoneyProps } from '../../domain/money';
import {
  WagerTransaction,
  WagerTransactionKind,
  WagerTransactionStatus,
} from '../../domain/wager-transaction';
import { WageringRepository } from '../../infrastructure/persistence/wagering.repository';

export interface WagerTransactionView {
  id: string;
  providerId: string;
  externalTransactionId: string;
  idempotencyKey: string;
  walletId: string;
  playerId: string;
  roundId: string;
  gameId: string;
  kind: WagerTransactionKind;
  money: MoneyProps;
  status: WagerTransactionStatus;
  failureCode?: FailureCode;
  referenceExternalTransactionId?: string;
  referenceTransactionId?: string;
  observedBalance?: MoneyProps;
  createdAt: string;
  processedAt?: string;
}

@Injectable()
export class GetWagerTransactionUseCase {
  constructor(@Inject(EntityManager) private readonly em: EntityManager) {}

  async getById(transactionId: string): Promise<WagerTransactionView> {
    const tx = await WageringRepository.findTransactionById(this.em.getConnection(), transactionId);
    if (!tx) {
      throw new NotFoundDomainError(`Transaction ${transactionId} not found`, 'TRANSACTION_NOT_FOUND');
    }
    return this.toView(tx);
  }

  async getByProviderAndExternalId(
    providerId: string,
    externalTransactionId: string,
  ): Promise<WagerTransactionView> {
    const tx = await WageringRepository.findTransactionByProviderExt(
      this.em.getConnection(),
      providerId,
      externalTransactionId,
    );
    if (!tx) {
      throw new NotFoundDomainError(
        `Transaction ${providerId}:${externalTransactionId} not found`,
        'TRANSACTION_NOT_FOUND',
      );
    }
    return this.toView(tx);
  }

  private toView(tx: WagerTransaction): WagerTransactionView {
    return {
      id: tx.id,
      providerId: tx.providerId,
      externalTransactionId: tx.externalTransactionId,
      idempotencyKey: tx.idempotencyKey,
      walletId: tx.walletId,
      playerId: tx.playerId,
      roundId: tx.roundId,
      gameId: tx.gameId,
      kind: tx.kind,
      money: tx.money.toJSON(),
      status: tx.status,
      ...(tx.failureCode ? { failureCode: tx.failureCode } : {}),
      ...(tx.referenceExternalTransactionId
        ? { referenceExternalTransactionId: tx.referenceExternalTransactionId }
        : {}),
      ...(tx.referenceTransactionId ? { referenceTransactionId: tx.referenceTransactionId } : {}),
      ...(tx.observedBalance ? { observedBalance: tx.observedBalance.toJSON() } : {}),
      createdAt: tx.createdAt.toISOString(),
      ...(tx.processedAt ? { processedAt: tx.processedAt.toISOString() } : {}),
    };
  }
}
