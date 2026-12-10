import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type CreateWalletInput, createWalletSchema } from '../../application/dto/schemas';
import { CreateWalletUseCase } from '../../application/use-cases/create-wallet.use-case';
import { GetWalletLedgerUseCase } from '../../application/use-cases/get-wallet-ledger.use-case';
import { GetWalletUseCase } from '../../application/use-cases/get-wallet.use-case';
import { ReconcileWalletUseCase } from '../../application/use-cases/reconcile-wallet.use-case';
import { ValidationDomainError } from '../../domain/errors';
import { ZodValidationPipe } from '../pipes/zod-validation.pipe';

@Controller('wallets')
export class WalletsController {
  constructor(
    @Inject(CreateWalletUseCase) private readonly createWallet: CreateWalletUseCase,
    @Inject(GetWalletUseCase) private readonly getWallet: GetWalletUseCase,
    @Inject(GetWalletLedgerUseCase) private readonly getWalletLedger: GetWalletLedgerUseCase,
    @Inject(ReconcileWalletUseCase) private readonly reconcileWallet: ReconcileWalletUseCase,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body(new ZodValidationPipe(createWalletSchema)) body: CreateWalletInput,
    @Headers('x-correlation-id') correlationHeader?: string,
  ) {
    const correlationId = correlationHeader?.trim() || randomUUID();
    return this.createWallet.execute(body, correlationId);
  }

  @Get(':walletId')
  async getById(@Param('walletId', new ParseUUIDPipe()) walletId: string) {
    return this.getWallet.execute(walletId);
  }

  @Get(':walletId/ledger')
  async getLedger(
    @Param('walletId', new ParseUUIDPipe()) walletId: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limitRaw?: string,
  ) {
    let limit = 50;
    if (limitRaw !== undefined) {
      if (!/^\d+$/.test(limitRaw)) {
        throw new ValidationDomainError('limit must be a positive integer');
      }
      limit = Number.parseInt(limitRaw, 10);
    }
    return this.getWalletLedger.execute(walletId, cursor, limit);
  }

  @Post(':walletId/reconciliation')
  @HttpCode(HttpStatus.OK)
  async reconcile(
    @Param('walletId', new ParseUUIDPipe()) walletId: string,
    @Headers('x-correlation-id') correlationHeader?: string,
  ) {
    const correlationId = correlationHeader?.trim() || randomUUID();
    return this.reconcileWallet.execute(walletId, correlationId);
  }
}
