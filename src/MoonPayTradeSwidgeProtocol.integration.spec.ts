// Copyright 2024 MoonPay Ltd.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * Integration tests — exercise the full API against a real SwapsXYZ API instance.
 *
 * Prerequisites:
 *   1. Set env vars — either export them in the shell or put them in .env at the
 *      package root (this file loads .env itself; vitest does not auto-load it):
 *        SWAPS_XYZ_KEY=<your-key>
 *        SWAPS_XYZ_BASE_URL=http://localhost:4000   # optional; defaults to production
 *        TEST_WALLET_ADDRESS=0x<address>          # any valid address; no funds needed
 *
 * Run:
 *   SWAPS_XYZ_KEY=<key> pnpm test
 *   (or set vars in .env — loaded below at module evaluation time)
 *
 * The entire suite is skipped when SWAPS_XYZ_KEY is not set.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import MoonPayTradeSwidgeProtocol from './MoonPayTradeSwidgeProtocol.js';

// Load .env from the package root so the suite can be triggered by populating
// that file rather than requiring shell-level exports.
const envPath = join(dirname(fileURLToPath(import.meta.url)), '..', '.env');
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

const VALID_SWIDGE_STATUSES = new Set([
  'pending',
  'action-required',
  'completed',
  'failed',
  'refund-pending',
  'refunded',
  'cancelled',
  'expired',
  'partial',
]);

// Minimal account — provides an address so swidge() can build the postQuote request.
// sendTransaction is not called in the deposit-based flow.
const TEST_ADDRESS =
  process.env.TEST_WALLET_ADDRESS ?? '0x000000000000000000000000000000000000dead';

const testAccount = {
  getAddress: async () => TEST_ADDRESS,
  sendTransaction: async () => {
    throw new Error('sendTransaction not required for deposit-based swaps');
  },
};

// baseUrl falls back to the protocol's production default when SWAPS_XYZ_BASE_URL is unset.
const protocol = new MoonPayTradeSwidgeProtocol(testAccount as never, {
  apiKey: process.env.SWAPS_XYZ_KEY ?? '',
  baseUrl: process.env.SWAPS_XYZ_BASE_URL,
});

// ─── Discovery ────────────────────────────────────────────────────────────────

describe.skipIf(!process.env.SWAPS_XYZ_KEY)(
  'integration — getSupportedChains',
  { timeout: 30_000 },
  () => {
    it('returns a non-empty list with correct WDK shape', async () => {
      const chains = await protocol.getSupportedChains();
      expect(chains.length).toBeGreaterThan(0);
      for (const chain of chains.slice(0, 5)) {
        expect(typeof chain.id).toMatch(/string|number/);
        expect(typeof chain.name).toBe('string');
        expect(typeof chain.type).toBe('string');
        expect(chain.nativeToken).toBeTruthy();
      }
    });

    it('Ethereum entry has expected shape', async () => {
      const chains = await protocol.getSupportedChains();
      const eth = chains.find((c) => c.id === 1);
      expect(eth).toMatchObject({ id: 1, type: 'evm', nativeToken: 'ETH' });
    });
  }
);

describe.skipIf(!process.env.SWAPS_XYZ_KEY)(
  'integration — getSupportedTokens',
  { timeout: 30_000 },
  () => {
    it('returns a non-empty list of tokens with required WDK fields', async () => {
      const tokens = await protocol.getSupportedTokens();
      expect(tokens.length).toBeGreaterThan(0);
      for (const token of tokens.slice(0, 10)) {
        expect(token.token).toMatch(/^\d+:0x/);
        expect(typeof token.chain).toMatch(/string|number/);
        expect(typeof token.symbol).toBe('string');
        expect(typeof token.decimals).toBe('number');
      }
    });

    it('respects fromChain filter — all results scoped to chain 1', async () => {
      const tokens = await protocol.getSupportedTokens({ fromChain: 1 });
      expect(tokens.length).toBeGreaterThan(0);
      expect(tokens.every((t) => t.chain === 1)).toBe(true);
    });

    it('USDC on Ethereum has expected token identifier', async () => {
      const tokens = await protocol.getSupportedTokens({ fromChain: 1 });
      const usdc = tokens.find((t) => t.symbol === 'USDC');
      expect(usdc).toBeDefined();
      expect(usdc?.token).toBe('1:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
      expect(usdc?.decimals).toBe(6);
    });
  }
);

// ─── Quote → Swidge → Status ──────────────────────────────────────────────────

// Fixed well-known pair: USDT on Ethereum → USDC on Base.
// Override via TEST_FROM_TOKEN / TEST_TO_TOKEN / TEST_FROM_AMOUNT env vars if needed.
const DEFAULT_FROM_TOKEN = '1:0xdAC17F958D2ee523a2206206994597C13D831ec7'; // USDT on Ethereum
const DEFAULT_TO_TOKEN = '8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'; // USDC on Base
const DEFAULT_FROM_AMOUNT = '10000000'; // 10 USDT (6 decimals; above postQuote minimum)

const FROM_TOKEN = process.env.TEST_FROM_TOKEN ?? DEFAULT_FROM_TOKEN;
const TO_TOKEN = process.env.TEST_TO_TOKEN ?? DEFAULT_TO_TOKEN;
const FROM_AMOUNT = BigInt(process.env.TEST_FROM_AMOUNT ?? DEFAULT_FROM_AMOUNT);

describe.skipIf(!process.env.SWAPS_XYZ_KEY)('integration — quoteSwidge', { timeout: 30_000 }, () => {
  it('returns a valid SwidgeQuote with non-empty fees and bigint amounts', async () => {
    const quote = await protocol.quoteSwidge({
      fromToken: FROM_TOKEN,
      toToken: TO_TOKEN,
      fromTokenAmount: FROM_AMOUNT,
    });

    expect(typeof quote.fromTokenAmount).toBe('bigint');
    expect(typeof quote.toTokenAmount).toBe('bigint');
    expect(typeof quote.toTokenAmountMin).toBe('bigint');
    expect(quote.fromTokenAmount).toBeGreaterThan(0n);
    expect(quote.toTokenAmount).toBeGreaterThan(0n);
    expect(quote.fees.length).toBeGreaterThan(0);
    for (const fee of quote.fees) {
      expect(['protocol', 'network', 'affiliate', 'other']).toContain(fee.type);
      expect(typeof fee.amount).toBe('bigint');
      // Fee token is the plain contract address; the chain is carried separately.
      expect(fee.token).toMatch(/^0x/);
      expect(fee.chain).toBeDefined();
    }
  });
});

describe.skipIf(!process.env.SWAPS_XYZ_KEY)('integration — swidge + getSwidgeStatus', () => {
  // Allow up to 60s: postSwap + up to 5 retries × 3s delay + network latency
  it('creates a tracked swap and returns a valid status', async () => {
    const fromTokenAmount = FROM_AMOUNT;

    const result = await protocol.swidge({
      fromToken: FROM_TOKEN,
      toToken: TO_TOKEN,
      fromTokenAmount,
    });

    expect(typeof result.id).toBe('string');
    expect(result.id.length).toBeGreaterThan(0);
    expect(result.fees.length).toBeGreaterThan(0);
    expect(typeof result.fromTokenAmount).toBe('bigint');
    expect(typeof result.toTokenAmount).toBe('bigint');

    // getStatus tracks on-chain transactions. A deposit-flow swap has no on-chain
    // transaction until funds are sent to the deposit address, so against production
    // the status stays 404 until a real deposit lands. Retry briefly (dev environments
    // index faster), then accept a persistent 404 as the expected pre-deposit state.
    let statusResult: Awaited<ReturnType<typeof protocol.getSwidgeStatus>> | undefined;
    let notFound = false;
    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        statusResult = await protocol.getSwidgeStatus(result.id);
        break;
      } catch (err: unknown) {
        const isNotFound = err instanceof Error && err.message.includes('404');
        if (!isNotFound) throw err;
        notFound = true;
        if (attempt < 5) await new Promise((r) => setTimeout(r, 3000));
      }
    }

    if (statusResult) {
      expect(VALID_SWIDGE_STATUSES.has(statusResult.status)).toBe(true);
    } else {
      expect(notFound).toBe(true); // swap created; status pending an on-chain deposit
    }
  }, 60_000);
});
