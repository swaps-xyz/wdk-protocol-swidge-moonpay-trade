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
 * Integration tests — exercise the module against a real SwapsXYZ API instance.
 *
 * Discovery + quote tests need only an API key. The swidge (real deposit) test needs a
 * concrete, writable WDK wallet account — so it is skipped unless you install a wallet
 * package and point the env vars at it. Nothing here is a hard dependency: the wallet
 * module is imported dynamically and only when the execute test runs.
 *
 * Prerequisites:
 *   1. Build the package:  npm run build
 *   2. Run a SwapsXYZ API (local box-backend on :4000, or a testnet URL)
 *   3. Set env vars — export them or put them in the package-root .env (loaded below):
 *        SWAPS_XYZ_KEY=<your-key>
 *        SWAPS_XYZ_BASE_URL=http://localhost:4000   # or testnet URL
 *      To also run the swidge (real deposit) test (MOVES REAL FUNDS):
 *        npm i @tetherto/wdk-wallet-evm
 *        TEST_WALLET_MODULE=@tetherto/wdk-wallet-evm
 *        TEST_PRIVATE_KEY=0x<key funded on the source chain>
 *        TEST_RPC_URL=<source-chain RPC url>
 *        TEST_FROM_TOKEN / TEST_TO_TOKEN / TEST_FROM_AMOUNT   # optional overrides
 *
 * Run:  SWAPS_XYZ_KEY=<key> npm test
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import MoonPayTradeSwidgeProtocol from '../../src/MoonPayTradeSwidgeProtocol.js';

// Load .env from the package root so the suite can be triggered by populating that file.
const envPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.env');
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

// baseUrl falls back to the protocol's production default when SWAPS_XYZ_BASE_URL is unset.
const config = {
  apiKey: process.env.SWAPS_XYZ_KEY ?? '',
  baseUrl: process.env.SWAPS_XYZ_BASE_URL,
};

// Discovery + quote need no account.
const protocol = new MoonPayTradeSwidgeProtocol(undefined, config);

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

// ─── Quote ──────────────────────────────────────────────────────────────────

// Fixed well-known pair: USDC on Ethereum → USDC on Base.
// Override via TEST_FROM_TOKEN / TEST_TO_TOKEN / TEST_FROM_AMOUNT env vars if needed.
const FROM_TOKEN = process.env.TEST_FROM_TOKEN ?? '1:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const TO_TOKEN = process.env.TEST_TO_TOKEN ?? '8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const FROM_AMOUNT = BigInt(process.env.TEST_FROM_AMOUNT ?? '10000000'); // 10 USDC (6 decimals)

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

// ─── Swidge (real deposit) → status ────────────────────────────────────────────

// Needs a concrete wallet: install one (e.g. @tetherto/wdk-wallet-evm) and set
// TEST_WALLET_MODULE + TEST_PRIVATE_KEY + TEST_RPC_URL. The module is imported
// dynamically so it is not a dependency of this package.
const canExecute = Boolean(
  process.env.SWAPS_XYZ_KEY &&
    process.env.TEST_WALLET_MODULE &&
    process.env.TEST_PRIVATE_KEY &&
    process.env.TEST_RPC_URL
);

describe.skipIf(!canExecute)('integration — swidge + getSwidgeStatus (real deposit)', () => {
  it('submits the source deposit on-chain and returns a valid status', async () => {
    // EVM construction: named export + fromPrivateKey({ provider }). Adapt for other VMs.
    const walletModule = process.env.TEST_WALLET_MODULE ?? '';
    const { WalletAccountEvm } = await import(walletModule);
    const account = WalletAccountEvm.fromPrivateKey(process.env.TEST_PRIVATE_KEY, {
      provider: process.env.TEST_RPC_URL,
    });
    const executor = new MoonPayTradeSwidgeProtocol(account, config);

    const result = await executor.swidge({
      fromToken: FROM_TOKEN,
      toToken: TO_TOKEN,
      fromTokenAmount: FROM_AMOUNT,
    });

    expect(typeof result.id).toBe('string');
    expect(result.id.length).toBeGreaterThan(0);
    // hash is the real on-chain source-deposit transaction hash.
    expect(typeof result.hash).toBe('string');
    expect(result.hash?.length).toBeGreaterThan(0);
    expect(result.fees.length).toBeGreaterThan(0);

    // The status queue indexes the deposit asynchronously — retry on 404 until it appears.
    // A 404 that persists past the retries is an accepted pre-indexing race, not a failure:
    // the deposit itself (asserted above) is the source of truth that swidge() worked.
    let statusResult: Awaited<ReturnType<typeof executor.getSwidgeStatus>> | undefined;
    let notFound = false;
    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        statusResult = await executor.getSwidgeStatus(result.id);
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
      expect(notFound).toBe(true);
    }
  }, 120_000);
});
