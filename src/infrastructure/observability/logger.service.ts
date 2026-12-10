import { Injectable } from '@nestjs/common';

export interface LogContext {
  correlationId?: string;
  messageId?: string;
  transactionId?: string;
  walletId?: string;
  providerId?: string;
  [key: string]: unknown;
}

const REDACTED_KEYS = new Set([
  'payload',
  'money',
  'amount',
  'balance',
  'initialBalance',
  'authorization',
  'token',
  'password',
]);

@Injectable()
export class StructuredLogger {
  private readonly instanceId = process.env.INSTANCE_ID ?? `instance-${process.pid}`;
  private readonly silent = process.env.LOG_SILENT === 'true';

  info(message: string, context: LogContext = {}): void {
    this.write('info', message, context);
  }

  warn(message: string, context: LogContext = {}): void {
    this.write('warn', message, context);
  }

  error(message: string, context: LogContext = {}): void {
    this.write('error', message, context);
  }

  private write(level: 'info' | 'warn' | 'error', message: string, context: LogContext): void {
    if (this.silent) return;

    const sanitized: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(context)) {
      if (v === undefined) continue;
      sanitized[k] = REDACTED_KEYS.has(k) ? '[REDACTED]' : v;
    }

    const line = JSON.stringify({
      timestamp: new Date().toISOString(),
      level,
      instanceId: this.instanceId,
      message,
      ...sanitized,
    });

    if (level === 'error') {
      console.error(line);
    } else {
      console.log(line);
    }
  }
}
