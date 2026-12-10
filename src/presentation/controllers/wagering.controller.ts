import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import {
  type SubmitWagerTransactionInput,
  submitWagerTransactionSchema,
} from '../../application/dto/schemas';
import { GetWagerTransactionUseCase } from '../../application/use-cases/get-wager-transaction.use-case';
import { ProcessWagerTransactionUseCase } from '../../application/use-cases/process-wager-transaction.use-case';
import { WagerTransactionKind, WagerTransactionStatus } from '../../domain/wager-transaction';
import { ZodValidationPipe } from '../pipes/zod-validation.pipe';

@Controller()
export class WageringController {
  constructor(
    @Inject(ProcessWagerTransactionUseCase)
    private readonly processTransaction: ProcessWagerTransactionUseCase,
    @Inject(GetWagerTransactionUseCase)
    private readonly getTransaction: GetWagerTransactionUseCase,
  ) {}

  @Post('wagering/transactions')
  async submit(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Headers('x-correlation-id') correlationHeader: string | undefined,
    @Body(new ZodValidationPipe(submitWagerTransactionSchema)) body: SubmitWagerTransactionInput,
    @Res() res: Response,
  ): Promise<void> {
    const key = idempotencyKey?.trim();
    if (!key) {
      throw new BadRequestException({
        code: 'MISSING_IDEMPOTENCY_KEY',
        message: 'Idempotency-Key header is required',
      });
    }

    const correlationId = correlationHeader?.trim() || randomUUID();
    const result = await this.processTransaction.execute({
      providerId: body.providerId,
      externalTransactionId: body.externalTransactionId,
      idempotencyKey: key,
      playerId: body.playerId,
      walletId: body.walletId,
      roundId: body.roundId,
      gameId: body.gameId,
      kind: body.kind as WagerTransactionKind,
      money: body.money,
      referenceExternalTransactionId: body.referenceExternalTransactionId,
      correlationId,
    });

    let statusCode = HttpStatus.OK;
    if (result.status === WagerTransactionStatus.PendingReference) {
      statusCode = HttpStatus.ACCEPTED;
    } else if (result.status === WagerTransactionStatus.Rejected) {
      statusCode = HttpStatus.UNPROCESSABLE_ENTITY;
    } else if (result.status === WagerTransactionStatus.Processed && !result.idempotentReplay) {
      statusCode = HttpStatus.CREATED;
    }

    res.status(statusCode).json(result);
  }

  @Get('wagering/transactions/:transactionId')
  async getById(@Param('transactionId', new ParseUUIDPipe()) transactionId: string) {
    return this.getTransaction.getById(transactionId);
  }

  @Get('providers/:providerId/wagering/transactions/:externalTransactionId')
  async getByProviderAndExternalId(
    @Param('providerId') providerId: string,
    @Param('externalTransactionId') externalTransactionId: string,
  ) {
    return this.getTransaction.getByProviderAndExternalId(providerId, externalTransactionId);
  }
}
