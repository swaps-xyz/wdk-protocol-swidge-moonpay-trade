/**
 * End-to-end example: discover tokens → quote → swidge → poll status.
 *
 * Prerequisites:
 *   1. npm run build
 *   2. Set env vars in .env (or export them):
 *        SWAPS_XYZ_KEY=<your-key>
 *        SWAPS_XYZ_BASE_URL=http://localhost:4000   # or omit for production
 *        TEST_WALLET_ADDRESS=0x<address>          # required for swidge
 *
 * Run:
 *   node examples/e2e.mjs
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Import the built module, with a clear error if the build step was skipped.
const distUrl = new URL('../dist/index.js', import.meta.url);
if (!existsSync(fileURLToPath(distUrl))) {
  console.error('dist/index.js not found — run `npm run build` first, then re-run this example.');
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

// ─── Discovery-only protocol (no account required for quotes) ─────────────────

const protocol = new MoonPayTradeSwidgeProtocol(undefined, {
  apiKey: process.env.SWAPS_XYZ_KEY,
  baseUrl: process.env.SWAPS_XYZ_BASE_URL,
});

console.log('\n── Supported chains (sample) ────────────────────────────────');
const chains = await protocol.getSupportedChains();
console.log(`${chains.length} chains`);
console.log(chains.slice(0, 3).map((c) => `  ${c.id} ${c.name} (${c.nativeToken})`).join('\n'));

console.log('\n── Supported tokens on Ethereum (sample) ────────────────────');
const ethTokens = await protocol.getSupportedTokens({ fromChain: 1 });
console.log(`${ethTokens.length} tokens`);
console.log(ethTokens.slice(0, 3).map((t) => `  ${t.token} ${t.symbol}`).join('\n'));

// Use USDT on Ethereum → USDC on Base as the example pair
const fromToken = '1:0xdAC17F958D2ee523a2206206994597C13D831ec7';  // USDT on Ethereum
const toToken   = '8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'; // USDC on Base
const fromTokenAmount = 10_000_000n; // 10 USDT (6 decimals)

console.log(`\n── Quote: ${fromToken} → ${toToken} ─────────────────────────`);
const quote = await protocol.quoteSwidge({ fromToken, toToken, fromTokenAmount });
console.log(`  from:       ${quote.fromTokenAmount}`);
console.log(`  to:         ${quote.toTokenAmount}`);
console.log(`  toMin:      ${quote.toTokenAmountMin}`);
console.log(`  fees:       [${quote.fees.map((f) => `${f.type}=${f.amount}`).join(', ')}]`);
console.log(`  duration:   ${quote.estimatedDuration}s`);

// ─── E2E: swidge + poll status (requires TEST_WALLET_ADDRESS) ─────────────────

if (!process.env.TEST_WALLET_ADDRESS) {
  console.log('\n── Skipping swidge (set TEST_WALLET_ADDRESS to run) ─────────');
  process.exit(0);
}

// Minimal account — provides address only; sendTransaction not called in deposit flow
const account = {
  getAddress: async () => process.env.TEST_WALLET_ADDRESS,
  sendTransaction: async () => { throw new Error('not required for deposit-based swaps'); },
};

const e2eProtocol = new MoonPayTradeSwidgeProtocol(account, {
  apiKey: process.env.SWAPS_XYZ_KEY,
  baseUrl: process.env.SWAPS_XYZ_BASE_URL,
});

console.log(`\n── Swidge (sender: ${process.env.TEST_WALLET_ADDRESS.slice(0, 10)}…) ────────────────────`);
const result = await e2eProtocol.swidge({ fromToken, toToken, fromTokenAmount });
console.log(`  swapId:     ${result.id}`);
console.log(`  fromAmount: ${result.fromTokenAmount}`);
console.log(`  toAmount:   ${result.toTokenAmount}`);

console.log('\n── Polling getSwidgeStatus ───────────────────────────────────');
let statusResult;
for (let i = 1; i <= 5; i++) {
  try {
    statusResult = await e2eProtocol.getSwidgeStatus(result.id);
    break;
  } catch {
    if (i < 5) {
      console.log(`  not ready yet, retrying in 3s... (${i}/5)`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}
console.log(
  `  status: ${statusResult?.status ?? 'not yet available — deposit-flow swaps have no status until funds are sent to the deposit address'}`
);
