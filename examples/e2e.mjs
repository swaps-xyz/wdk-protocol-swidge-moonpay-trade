/**
 * End-to-end example: discover tokens → quote → swidge → poll status.
 *
 * Discovery and quoting need only an API key. Executing a swidge submits the source
 * deposit ON-CHAIN, so it requires a real, writable WDK wallet account. This example
 * uses the EVM wallet; install it to run the execute path:
 *
 *   npm i @tetherto/wdk-wallet-evm
 *
 * Prerequisites:
 *   1. npm run build
 *   2. Set env vars in .env (or export them):
 *        SWAPS_XYZ_KEY=<your-key>
 *        SWAPS_XYZ_BASE_URL=http://localhost:4000   # or a testnet URL; omit for production
 *      To also run the execute + poll path (moves real funds):
 *        TEST_PRIVATE_KEY=0x<key funded on the source chain>
 *        TEST_RPC_URL=<source-chain RPC url>
 *
 * Run:
 *   node examples/e2e.mjs
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Import the built module, with a clear error if the build step was skipped.
const distUrl = new URL('../dist/index.mjs', import.meta.url);
if (!existsSync(fileURLToPath(distUrl))) {
  console.error('dist/index.mjs not found — run `npm run build` first, then re-run this example.');
  process.exit(1);
}
const { default: MoonPayTradeSwidgeProtocol } = await import(distUrl.href);

// Load .env from the package root if present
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

if (!process.env.SWAPS_XYZ_KEY) {
  console.error('SWAPS_XYZ_KEY is required');
  process.exit(1);
}

const config = {
  apiKey: process.env.SWAPS_XYZ_KEY,
  baseUrl: process.env.SWAPS_XYZ_BASE_URL,
};

// ─── Discovery + quote (no account required) ──────────────────────────────────

const protocol = new MoonPayTradeSwidgeProtocol(undefined, config);

console.log('\n── Supported chains (sample) ────────────────────────────────');
const chains = await protocol.getSupportedChains();
console.log(`${chains.length} chains`);
console.log(chains.slice(0, 3).map((c) => `  ${c.id} ${c.name} (${c.nativeToken})`).join('\n'));

console.log('\n── Supported tokens on Ethereum (sample) ────────────────────');
const ethTokens = await protocol.getSupportedTokens({ fromChain: 1 });
console.log(`${ethTokens.length} tokens`);
console.log(ethTokens.slice(0, 3).map((t) => `  ${t.token} ${t.symbol}`).join('\n'));

// USDC on Ethereum → USDC on Base as the example pair
const fromToken = '1:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';   // USDC on Ethereum
const toToken = '8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';  // USDC on Base
const fromTokenAmount = 10_000_000n; // 10 USDC (6 decimals)

console.log(`\n── Quote: ${fromToken} → ${toToken} ─────────────────────────`);
const quote = await protocol.quoteSwidge({ fromToken, toToken, fromTokenAmount });
console.log(`  from:       ${quote.fromTokenAmount}`);
console.log(`  to:         ${quote.toTokenAmount}`);
console.log(`  toMin:      ${quote.toTokenAmountMin}`);
console.log(`  fees:       [${quote.fees.map((f) => `${f.type}=${f.amount}`).join(', ')}]`);
console.log(`  duration:   ${quote.estimatedDuration}s`);

// ─── Execute + poll (requires a funded wallet — MOVES REAL FUNDS) ───────────────

if (!process.env.TEST_PRIVATE_KEY || !process.env.TEST_RPC_URL) {
  console.log('\n── Skipping swidge (set TEST_PRIVATE_KEY + TEST_RPC_URL to run) ──');
  process.exit(0);
}

// Concrete, writable account. Construct the account that matches your source chain;
// gasless variants (ERC-4337, Tron Gasfree, Solana Gasless) sponsor the deposit
// automatically once constructed with their policy — no change to the calls below.
//
//   import WalletAccountEvmErc4337 from '@tetherto/wdk-wallet-evm-erc-4337';
//   const account = new WalletAccountEvmErc4337(seed, "0'/0/0", {
//     provider: process.env.TEST_RPC_URL,
//     bundlerUrl: process.env.BUNDLER_URL,
//     sponsorshipPolicy: { /* ... */ },   // ← makes the deposit gasless
//   });
const { WalletAccountEvm } = await import('@tetherto/wdk-wallet-evm');
const account = WalletAccountEvm.fromPrivateKey(process.env.TEST_PRIVATE_KEY, {
  provider: process.env.TEST_RPC_URL,
});

const executor = new MoonPayTradeSwidgeProtocol(account, config);

console.log(`\n── Swidge (sender: ${(await account.getAddress()).slice(0, 10)}…) ──────`);
const result = await executor.swidge({ fromToken, toToken, fromTokenAmount });
console.log(`  swapId:     ${result.id}`);
console.log(`  sourceTx:   ${result.hash}`); // on-chain deposit transaction hash
console.log(`  fromAmount: ${result.fromTokenAmount}`);
console.log(`  toAmount:   ${result.toTokenAmount}`);

console.log('\n── Polling getSwidgeStatus ───────────────────────────────────');
const TERMINAL = ['completed', 'failed', 'refunded', 'cancelled', 'expired', 'partial'];
let status;
for (let i = 1; i <= 10; i++) {
  await new Promise((r) => setTimeout(r, 5000));
  try {
    status = await executor.getSwidgeStatus(result.id);
    console.log(`  (${i}) ${status.status}`);
    if (TERMINAL.includes(status.status)) break;
  } catch {
    console.log(`  (${i}) not indexed yet, retrying…`);
  }
}
console.log(`  final: ${status?.status ?? 'unavailable'}`);
