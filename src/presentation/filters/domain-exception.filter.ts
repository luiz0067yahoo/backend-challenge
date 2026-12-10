import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Inject,
} from '@nestjs/common';
import { Request, Response } from 'express';
import {
  ConflictDomainError,
  CurrencyMismatchError,
  DomainError,
  InsufficientBalanceError,
  InvalidLedgerEntryError,
  InvalidMoneyError,
  InvalidTransactionStateError,
  NotFoundDomainError,
  ValidationDomainError,
} from '../../domain/errors';
import { StructuredLogger } from '../../infrastructure/observability/logger.service';
import { getPgErrorCode } from '../../infrastructure/persistence/wagering.repository';

const TRANSIENT_PG_CODES = new Set(['08001', '08006', '57P01', '57P02', '57P03', '53300']);

@Catch()
export class DomainExceptionFilter implements ExceptionFilter {
  constructor(@Inject(StructuredLogger) private readonly logger: StructuredLogger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    const correlationId = (req.headers['x-correlation-id'] as string | undefined) ?? undefined;

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      res.status(status).json(
        typeof body === 'object' ? body : { code: 'HTTP_ERROR', message: body },
      );
      return;
    }

    if (
      exception instanceof InvalidMoneyError ||
      exception instanceof ValidationDomainError ||
      exception instanceof InvalidLedgerEntryError
    ) {
      res.status(HttpStatus.BAD_REQUEST).json({
        code: exception.code,
        message: exception.message,
      });
      return;
    }

    if (exception instanceof NotFoundDomainError) {
      res.status(HttpStatus.NOT_FOUND).json({
        code: exception.code,
        message: exception.message,
      });
      return;
    }

    if (exception instanceof ConflictDomainError) {
      res.status(HttpStatus.CONFLICT).json({
        code: exception.code,
        message: exception.message,
      });
      return;
    }

    if (
      exception instanceof InsufficientBalanceError ||
      exception instanceof CurrencyMismatchError ||
      exception instanceof InvalidTransactionStateError ||
      exception instanceof DomainError
    ) {
      res.status(HttpStatus.UNPROCESSABLE_ENTITY).json({
        code: exception.code,
        message: exception.message,
      });
      return;
    }

    const pgCode = getPgErrorCode(exception);
    const errCode = (exception as { code?: string })?.code;
    if ((pgCode && TRANSIENT_PG_CODES.has(pgCode)) || errCode === 'ECONNREFUSED') {
      this.logger.warn('Transient infrastructure error', {
        correlationId,
        path: req.url,
        error: exception instanceof Error ? exception.message : String(exception),
      });
      res.status(HttpStatus.SERVICE_UNAVAILABLE).json({
        code: 'TRANSIENT_INFRASTRUCTURE_ERROR',
        message: 'Service temporarily unavailable, please retry',
      });
      return;
    }

    this.logger.error('Unhandled exception in HTTP request', {
      correlationId,
      path: req.url,
      error: exception instanceof Error ? exception.message : String(exception),
    });
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
    });
  }
}
