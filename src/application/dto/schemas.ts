import { z } from 'zod';
import { WagerTransactionKind } from '../../domain/wager-transaction';

export const moneyPropsSchema = z.object({
  amount: z.string().min(1),
  currency: z.string().regex(/^[A-Z]{3}$/, 'currency must be a 3-letter ISO-4217 code'),
});

export const createWalletSchema = z.object({
  playerId: z.string().min(1).max(128),
  initialBalance: moneyPropsSchema,
});

export type CreateWalletInput = z.infer<typeof createWalletSchema>;

export const submitWagerTransactionSchema = z.object({
  providerId: z.string().min(1).max(128),
  externalTransactionId: z.string().min(1).max(255),
  playerId: z.string().min(1).max(128),
  walletId: z.string().uuid(),
  roundId: z.string().min(1).max(255),
  gameId: z.string().min(1).max(255),
  kind: z.enum([
    WagerTransactionKind.Bet,
    WagerTransactionKind.Win,
    WagerTransactionKind.Loss,
    WagerTransactionKind.Refund,
    WagerTransactionKind.Rollback,
  ]),
  money: moneyPropsSchema,
  referenceExternalTransactionId: z.string().min(1).max(255).optional(),
});

export type SubmitWagerTransactionInput = z.infer<typeof submitWagerTransactionSchema>;

export const sqsWagerMessageSchema = z.object({
  messageId: z.string().min(1).max(255),
  type: z.literal('WagerTransactionRequested'),
  occurredAt: z.string().min(1),
  data: submitWagerTransactionSchema.extend({
    idempotencyKey: z.string().min(1).max(255).optional(),
  }),
});

export type SqsWagerMessageInput = z.infer<typeof sqsWagerMessageSchema>;
