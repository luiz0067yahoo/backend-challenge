import { describe, expect, it } from 'bun:test';
import { computeWagerPayloadHash } from '../../src/domain/idempotency';

describe('Canonical Payload Hash (Idempotency)', () => {
  it('produces identical SHA-256 hash regardless of key order', () => {
    const h1 = computeWagerPayloadHash({
      providerId: 'provider-a',
      externalTransactionId: 'tx-1',
      playerId: 'player-1',
      walletId: 'wallet-1',
      roundId: 'round-1',
      gameId: 'fortune-chimp',
      kind: 'BET',
      money: { amount: '25.00', currency: 'BRL' },
    });

    const h2 = computeWagerPayloadHash({
      kind: 'BET',
      money: { currency: 'BRL', amount: '25.00' },
      gameId: 'fortune-chimp',
      roundId: 'round-1',
      walletId: 'wallet-1',
      playerId: 'player-1',
      externalTransactionId: 'tx-1',
      providerId: 'provider-a',
    });

    expect(h1).toBe(h2);
    expect(h1).toHaveLength(64);
  });

  it('produces a different hash when any business field diverges', () => {
    const base = {
      providerId: 'provider-a',
      externalTransactionId: 'tx-1',
      playerId: 'player-1',
      walletId: 'wallet-1',
      roundId: 'round-1',
      gameId: 'fortune-chimp',
      kind: 'BET',
      money: { amount: '25.00', currency: 'BRL' },
    };

    const alteredAmount = computeWagerPayloadHash({
      ...base,
      money: { amount: '25.01', currency: 'BRL' },
    });

    expect(computeWagerPayloadHash(base)).not.toBe(alteredAmount);
  });
});
