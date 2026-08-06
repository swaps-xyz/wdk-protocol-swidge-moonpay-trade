/**
 * Bare runtime smoke test: verifies the full module graph loads under Bare
 * (https://bare.pears.com) and that the protocol works end-to-end there.
 *
 * Prerequisites:
 *   1. npm install
 *   2. npm run build
 *
 * Run:
 *   npm run test:bare
 *
 * Offline by default. Set SWAPS_XYZ_KEY (and optionally SWAPS_XYZ_BASE_URL)
 * to also exercise live discovery + quote calls over the network.
 */

// Importing the wdk-wallet root under Bare resolves its "bare" export condition,
// which installs the Node-compatible globals (fetch, process, etc.).
import '@tetherto/wdk-wallet';

const { default: MoonPayTradeSwidgeProtocol, InvalidTokenIdError } = await import(
  new URL('../dist/index.js', import.meta.url).href
);

console.log('module loaded OK');

// ─── Offline checks: construction + input validation ─────────────────────────

const protocol = new MoonPayTradeSwidgeProtocol(undefined, { apiKey: 'smoke-test' });

try {
  await protocol.quoteSwidge({ fromToken: 'not-a-token-id', toToken: '1:0x0', fromTokenAmount: 1n });
  throw new Error('expected InvalidTokenIdError');
} catch (err) {
  if (!(err instanceof InvalidTokenIdError)) throw err;
}
console.log('offline checks OK (construction, token-id validation)');

// ─── Live checks (optional, requires SWAPS_XYZ_KEY) ──────────────────────────

if (!process.env.SWAPS_XYZ_KEY) {
  console.log('SWAPS_XYZ_KEY not set — skipping live API checks');
  console.log('\nbare smoke test PASSED');
} else {
  const live = new MoonPayTradeSwidgeProtocol(undefined, {
    apiKey: process.env.SWAPS_XYZ_KEY,
    baseUrl: process.env.SWAPS_XYZ_BASE_URL,
  });

  const chains = await live.getSupportedChains();
  console.log(`getSupportedChains OK — ${chains.length} chains`);

  const quote = await live.quoteSwidge({
    fromToken: '1:0xdAC17F958D2ee523a2206206994597C13D831ec7', // USDT on Ethereum
    toToken: '8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', // USDC on Base
    fromTokenAmount: 10_000_000n,
  });
  console.log(`quoteSwidge OK — out: ${quote.toTokenAmount}, fees: ${quote.fees.length}`);
  console.log('\nbare smoke test PASSED (including live API)');
}
