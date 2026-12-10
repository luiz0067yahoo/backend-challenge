import { EntityManager } from '@mikro-orm/postgresql';
import { Inject, Injectable } from '@nestjs/common';
import { FailureCode, NotFoundDomainError } from '../../domain/errors';
import { MoneyProps } from '../../domain/money';
import { StructuredLogger } from '../../infrastructure/observability/logger.service';
import { MetricsService } from '../../infrastructure/observability/metrics.service';
import { WageringRepository } from '../../infrastructure/persistence/wagering.repository';

export interface ReconciliationResult {
  walletId: string;
  storedBalance: MoneyProps;
  calculatedBalance: MoneyProps;
  difference: MoneyProps;
  consistent: boolean;
  checkedEntries: number;
}

@Injectable()
export class ReconcileWalletUseCase {
  constructor(
    @Inject(EntityManager) private readonly em: EntityManager,
    @Inject(MetricsService) private readonly metrics: MetricsService,
    @Inject(StructuredLogger) private readonly logger: StructuredLogger,
  ) {}

  async execute(walletId: string, correlationId: string): Promise<ReconciliationResult> {
    const conn = this.em.getConnection();
    const wallet = await WageringRepository.findWalletById(conn, walletId);
    if (!wallet) {
      throw new NotFoundDomainError(`Wallet ${walletId} not found`, FailureCode.WALLET_NOT_FOUND);
    }

    const { calculatedBalance, checkedEntries } = await WageringRepository.computeLedgerSum(
      conn,
      wallet.id,
      wallet.currency,
    );

    const difference = wallet.balance.subtract(calculatedBalance);
    const consistent = difference.isZero();

    if (!consistent) {
      this.metrics.recordReconciliationDivergence();
      this.logger.error('Wallet reconciliation divergence detected', {
        correlationId,
        walletId: wallet.id,
        storedAmount: wallet.balance.toAmountString(),
        calculatedAmount: calculatedBalance.toAmountString(),
        differenceAmount: difference.toAmountString(),
        checkedEntries,
      });
    }

    return {
      walletId: wallet.id,
      storedBalance: wallet.balance.toJSON(),
      calculatedBalance: calculatedBalance.toJSON(),
      difference: difference.toJSON(),
      consistent,
      checkedEntries,
    };
  }
}
