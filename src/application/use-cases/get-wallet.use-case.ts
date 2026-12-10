import { EntityManager } from '@mikro-orm/postgresql';
import { Inject, Injectable } from '@nestjs/common';
import { FailureCode, NotFoundDomainError } from '../../domain/errors';
import { MoneyProps } from '../../domain/money';
import { WageringRepository } from '../../infrastructure/persistence/wagering.repository';

export interface WalletView {
  id: string;
  playerId: string;
  balance: MoneyProps;
  version: number;
  createdAt: string;
  updatedAt: string;
}

@Injectable()
export class GetWalletUseCase {
  constructor(@Inject(EntityManager) private readonly em: EntityManager) {}

  async execute(walletId: string): Promise<WalletView> {
    const wallet = await WageringRepository.findWalletById(this.em.getConnection(), walletId);
    if (!wallet) {
      throw new NotFoundDomainError(`Wallet ${walletId} not found`, FailureCode.WALLET_NOT_FOUND);
    }
    return {
      id: wallet.id,
      playerId: wallet.playerId,
      balance: wallet.balance.toJSON(),
      version: wallet.version,
      createdAt: wallet.createdAt.toISOString(),
      updatedAt: wallet.updatedAt.toISOString(),
    };
  }
}
