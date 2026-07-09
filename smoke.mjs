/**
 * Smoke + E2E script for MoonPayTradeSwidgeProtocol.
 *
 * Prerequisites:
 *   1. Build the package:        pnpm build
 *   2. Start local box-api:      pnpm dev  (from monorepo root, runs on :4000)
 *   3. Set vars in packages/wdk-protocol-swidge-moonpay-trade/.env:
 *        BOX_API_KEY=<your-key>
 *        BOX_API_BASE_URL=http://localhost:4000   # or testnet URL
 *
 *      For the E2E section also set:
 *        TEST_WALLET_ADDRESS=0x<address>          # any valid address; no funds needed
 *        TEST_FROM_TOKEN=1:0xA0b...               # optional, defaults to USDC on ETH
 *        TEST_TO_TOKEN=10:0xdAC...                # optional, defaults to USDT on Optimism
 *        TEST_FROM_AMOUNT=1000000                 # optional, defaults to 1 USDC in base units
 *
 * Run:
 *   node packages/wdk-protocol-swidge-moonpay-trade/smoke.mjs
 *
 * Or from the package directory:
 *   node smoke.mjs
 *
 * The E2E section (quoteSwidge → swidge → getSwidgeStatus) only runs when
 * TEST_WALLET_ADDRESS is set. Discovery sections always run.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import MoonPayTradeSwidgeProtocol from './dist/index.js';

// ─── Load .env ────────────────────────────────────────────────────────────────

const packageDir = dirname(fileURLToPath(import.meta.url));
const envPath = join(packageDir, '.env');

if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

// ─── Config ───────────────────────────────────────────────────────────────────

const FROM_AMOUNT = BigInt(process.env.TEST_FROM_AMOUNT ?? '10000000'); // 10 USDC base units (min ~3 required by postQuote)

// Discovery-only protocol (no account required for getSupportedChains/Tokens/quoteSwidge)
const discoveryProtocol = new MoonPayTradeSwidgeProtocol(undefined, {
  apiKey: process.env.BOX_API_KEY ?? '',
  baseUrl: process.env.BOX_API_BASE_URL ?? 'http://localhost:4000',
});

let failed = false;
const fail = (msg) => {
  console.error(`  ✗ ${msg}`);
  failed = true;
};
const pass = (msg) => console.log(`  ✓ ${msg}`);

// ─── getSupportedChains ───────────────────────────────────────────────────────

console.log('\n── getSupportedChains ──────────────────────────────────────');
const chains = await discoveryProtocol.getSupportedChains();
console.log(`${chains.length} chains`);
console.log(
  '  sample:',
  chains.slice(0, 5).map((c) => `${c.id} ${c.name} (${c.nativeToken})`)
);

const eth = chains.find((c) => c.id === 1);
if (eth?.nativeToken === 'ETH') pass('Ethereum nativeToken = ETH');
else fail(`Ethereum nativeToken = ${eth?.nativeToken} (expected ETH)`);

// ─── getSupportedTokens ───────────────────────────────────────────────────────

console.log('\n── getSupportedTokens (all) ────────────────────────────────');
const all = await discoveryProtocol.getSupportedTokens();
console.log(`${all.length} tokens`);
console.log(
  '  sample:',
  all.slice(0, 5).map((t) => `${t.token} ${t.symbol}`)
);

if (all.length > 0) pass('non-empty token list');
else fail('token list is empty');

console.log('\n── getSupportedTokens({ fromChain: 1 }) ─────────────────────');
const ethTokens = await discoveryProtocol.getSupportedTokens({ fromChain: 1 });
console.log(`${ethTokens.length} ETH tokens`);

const wrongChain = ethTokens.filter((t) => t.chain !== 1);
if (wrongChain.length === 0) pass('all tokens scoped to chain 1');
else fail(`${wrongChain.length} tokens from wrong chains`);

const usdc = ethTokens.find((t) => t.symbol === 'USDC');
if (usdc?.token === '1:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48')
  pass('USDC token identifier correct');
else fail(`USDC token = ${usdc?.token}`);

// ─── Discover token pair from getSupportedTokens ─────────────────────────────

// Well-known mainnet chains to prefer when discovering a toToken.
// Excludes testnets (Goerli=5, Sepolia=11155111, Mumbai=80001, etc.) that have no active routes.
const PREFERRED_MAINNET_CHAINS = [10, 137, 42161, 8453, 56, 43114, 250, 100];

// Use env overrides if provided, otherwise pick USDC on ETH → USDT on a preferred mainnet.
let fromToken = process.env.TEST_FROM_TOKEN;
let toToken = process.env.TEST_TO_TOKEN;

if (!fromToken || !toToken) {
  const chain1Tokens = await discoveryProtocol.getSupportedTokens({ fromChain: 1 });
  if (!fromToken) {
    const discovered = chain1Tokens.find((t) => t.symbol === 'USDC');
    fromToken = discovered?.token;
    if (!fromToken) {
      fail('USDC not found on chain 1');
      process.exit(1);
    }
    console.log(`\n  discovered fromToken: ${fromToken}`);
  }
  if (!toToken) {
    // Prefer USDT on a known mainnet chain; fall back to any chain != fromChainId.
    const fromChainId = Number(fromToken.split(':')[0]);
    const allTokens = await discoveryProtocol.getSupportedTokens();
    const usdtTokens = allTokens.filter((t) => t.symbol === 'USDT' && t.chain !== fromChainId);
    const preferred = usdtTokens.find((t) => PREFERRED_MAINNET_CHAINS.includes(Number(t.chain)));
    const discovered = preferred ?? usdtTokens[0];
    toToken = discovered?.token;
    if (!toToken) {
      fail('USDT not found on any chain other than chain 1');
      process.exit(1);
    }
    console.log(`  discovered toToken:   ${toToken}`);
  }
}

// ─── quoteSwidge ──────────────────────────────────────────────────────────────

console.log('\n── quoteSwidge ──────────────────────────────────────────────');
console.log(`  from: ${fromToken}`);
console.log(`  to:   ${toToken}`);
const quote = await discoveryProtocol.quoteSwidge({
  fromToken,
  toToken,
  fromTokenAmount: FROM_AMOUNT,
});
console.log(`  fromAmount:  ${quote.fromTokenAmount}`);
console.log(`  toAmount:    ${quote.toTokenAmount}`);
console.log(`  toAmountMin: ${quote.toTokenAmountMin}`);
console.log(`  fees: [${quote.fees.map((f) => `${f.type}=${f.amount}`).join(', ')}]`);

if (quote.fees.length > 0) pass('non-empty fees');
else fail('fees array is empty');
if (quote.fromTokenAmount > 0n) pass('fromTokenAmount > 0');
else fail('fromTokenAmount is 0');

// ─── E2E: swidge + getSwidgeStatus (requires TEST_WALLET_ADDRESS) ─────────────

if (!process.env.TEST_WALLET_ADDRESS) {
  console.log('\n── E2E skipped — set TEST_WALLET_ADDRESS to enable ─────────');
} else {
  console.log(
    `\n── swidge (sender: ${process.env.TEST_WALLET_ADDRESS.slice(0, 10)}…) ──────────────`
  );

  // Minimal account: provides address so postQuote gets a real sender.
  // sendTransaction is never called — deposit-based flow doesn't submit on-chain.
  const testAccount = {
    getAddress: async () => process.env.TEST_WALLET_ADDRESS,
    sendTransaction: async () => {
      throw new Error('not required for deposit-based swaps');
    },
  };

  const e2eProtocol = new MoonPayTradeSwidgeProtocol(testAccount, {
    apiKey: process.env.BOX_API_KEY ?? '',
    baseUrl: process.env.BOX_API_BASE_URL ?? 'http://localhost:4000',
  });

  const result = await e2eProtocol.swidge({ fromToken, toToken, fromTokenAmount: FROM_AMOUNT });
  console.log(`  swapId:     ${result.id}`);
  console.log(`  fromAmount: ${result.fromTokenAmount}`);
  console.log(`  toAmount:   ${result.toTokenAmount}`);
  console.log(`  fees: [${result.fees.map((f) => `${f.type}=${f.amount}`).join(', ')}]`);

  if (result.id) pass(`swap created: ${result.id}`);
  else fail('swidge returned no id');

  console.log('\n── getSwidgeStatus ──────────────────────────────────────────');
  // The statusCheckQueue worker processes the registration asynchronously — retry on 404
  // until the TxsV2 record is created (usually within a few seconds of postSwap returning).
  let statusResult;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      statusResult = await e2eProtocol.getSwidgeStatus(result.id);
      break;
    } catch (err) {
      if (err?.status === 404 && attempt < 5) {
        console.log(`  not ready yet, retrying in 3s... (${attempt}/5)`);
        await new Promise((r) => setTimeout(r, 3000));
      } else {
        throw err;
      }
    }
  }

  console.log(`  status: ${statusResult.status}`);
  if (statusResult.transactions?.length) {
    console.log(
      '  txs:',
      statusResult.transactions.map((t) => `${t.type}:${t.hash}`)
    );
  }

  const VALID_STATUSES = [
    'pending',
    'action-required',
    'completed',
    'failed',
    'refund-pending',
    'refunded',
    'cancelled',
    'expired',
    'partial',
  ];
  if (VALID_STATUSES.includes(statusResult.status))
    pass(`status "${statusResult.status}" is a valid WDK SwidgeStatus`);
  else fail(`unknown status: ${statusResult.status}`);
}

// ─── Summary ──────────────────────────────────────────────────────────────────

console.log(`\n${'─'.repeat(60)}`);
if (failed) {
  console.error('SMOKE FAILED — see errors above');
  process.exit(1);
} else {
  console.log('SMOKE PASSED');
}
