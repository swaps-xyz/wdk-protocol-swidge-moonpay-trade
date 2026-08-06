import { describe, expect, it } from 'vitest';
import { InvalidTokenIdError, UnknownStatusError } from './errors.js';
import {
  formatBaseUnitsToDecimal,
  parseDecimalFeeToBaseUnits,
  parseTokenId,
  toSwidgeQuote,
  toSwidgeResult,
  toSwidgeStatusResult,
  toSwidgeSupportedChain,
  toSwidgeSupportedToken,
} from './mappers.js';

// ─── decimal ↔ base-unit conversions ─────────────────────────────────────────

describe('formatBaseUnitsToDecimal', () => {
  it('formats with fractional part', () => {
    expect(formatBaseUnitsToDecimal(1500000n, 6)).toBe('1.5');
  });

  it('formats amounts smaller than one unit', () => {
    expect(formatBaseUnitsToDecimal(3000n, 6)).toBe('0.003');
  });

  it('formats whole amounts without a trailing dot', () => {
    expect(formatBaseUnitsToDecimal(1000000n, 6)).toBe('1');
  });

  it('formats zero', () => {
    expect(formatBaseUnitsToDecimal(0n, 6)).toBe('0');
  });

  it('handles zero decimals', () => {
    expect(formatBaseUnitsToDecimal(42n, 0)).toBe('42');
  });

  it('accepts string input', () => {
    expect(formatBaseUnitsToDecimal('1000000000000000000', 18)).toBe('1');
  });

  it('formats negative values', () => {
    expect(formatBaseUnitsToDecimal(-1500000n, 6)).toBe('-1.5');
  });
});

describe('parseDecimalFeeToBaseUnits', () => {
  it('parses a fractional amount', () => {
    expect(parseDecimalFeeToBaseUnits('0.003', 6)).toStrictEqual(3000n);
  });

  it('parses zero', () => {
    expect(parseDecimalFeeToBaseUnits('0', 6)).toStrictEqual(0n);
  });

  it('parses whole amounts', () => {
    expect(parseDecimalFeeToBaseUnits('1', 6)).toStrictEqual(1000000n);
  });

  it('parses amounts without a leading zero', () => {
    expect(parseDecimalFeeToBaseUnits('.5', 6)).toStrictEqual(500000n);
  });

  it('round-trips with formatBaseUnitsToDecimal', () => {
    expect(parseDecimalFeeToBaseUnits(formatBaseUnitsToDecimal(123456789n, 8), 8)).toStrictEqual(
      123456789n
    );
  });

  it('rounds half-up beyond the token precision', () => {
    expect(parseDecimalFeeToBaseUnits('0.0000015', 6)).toStrictEqual(2n);
    expect(parseDecimalFeeToBaseUnits('0.0000014', 6)).toStrictEqual(1n);
  });

  it('handles zero decimals', () => {
    expect(parseDecimalFeeToBaseUnits('42', 0)).toStrictEqual(42n);
  });

  it('throws on malformed input', () => {
    expect(() => parseDecimalFeeToBaseUnits('', 6)).toThrow();
    expect(() => parseDecimalFeeToBaseUnits('abc', 6)).toThrow();
    expect(() => parseDecimalFeeToBaseUnits('1.2.3', 6)).toThrow();
    expect(() => parseDecimalFeeToBaseUnits('-1', 6)).toThrow();
    expect(() => parseDecimalFeeToBaseUnits('1e5', 6)).toThrow();
  });
});

// ─── parseTokenId ─────────────────────────────────────────────────────────────

describe('parseTokenId', () => {
  it('parses valid EVM token id', () => {
    const result = parseTokenId('1:0xdAC17F958D2ee523a2206206994597C13D831ec7');
    expect(result).toStrictEqual({
      chainId: 1,
      address: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    });
  });

  it('parses non-EVM chain id', () => {
    const result = parseTokenId('501:native');
    expect(result).toStrictEqual({ chainId: 501, address: 'native' });
  });

  it('throws InvalidTokenIdError when colon is missing', () => {
    expect(() => parseTokenId('0xabc123')).toThrow(InvalidTokenIdError);
  });

  it('throws InvalidTokenIdError when chain id is zero', () => {
    expect(() => parseTokenId('0:0xabc')).toThrow(InvalidTokenIdError);
  });

  it('throws InvalidTokenIdError when chain id is not a number', () => {
    expect(() => parseTokenId('eth:0xabc')).toThrow(InvalidTokenIdError);
  });
});

// ─── toSwidgeQuote ────────────────────────────────────────────────────────────

const makePayment = (amount: string, address: string, chainId: number) => ({
  amount,
  address,
  chainId,
  symbol: 'TEST',
});

const baseQuoteResponse = {
  amountIn: makePayment('1000000', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 1),
  amountOut: makePayment('980000', '0xdAC17F958D2ee523a2206206994597C13D831ec7', 10),
  amountOutMin: makePayment('975000', '0xdAC17F958D2ee523a2206206994597C13D831ec7', 10),
  applicationFee: makePayment('3000', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 1),
  protocolFee: makePayment('0', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 1),
  bridgeFee: makePayment('500', '0x0000000000000000000000000000000000000000', 1),
  estimatedTxTime: 120,
  estimatedPriceImpact: 0.002,
  expiryUnix: 1800000000,
  requiresTokenApproval: false,
};

describe('toSwidgeQuote', () => {
  it('maps amounts correctly', () => {
    const quote = toSwidgeQuote(baseQuoteResponse);
    expect(quote.fromTokenAmount).toStrictEqual(1000000n);
    expect(quote.toTokenAmount).toStrictEqual(980000n);
    expect(quote.toTokenAmountMin).toStrictEqual(975000n);
  });

  it('maps applicationFee to protocol type', () => {
    const quote = toSwidgeQuote(baseQuoteResponse);
    const protocolFee = quote.fees.find((f) => f.type === 'protocol');
    expect(protocolFee).toBeDefined();
    expect(protocolFee?.amount).toStrictEqual(3000n);
  });

  it('maps bridgeFee to network type', () => {
    const quote = toSwidgeQuote(baseQuoteResponse);
    const networkFee = quote.fees.find((f) => f.type === 'network');
    expect(networkFee).toBeDefined();
    expect(networkFee?.amount).toStrictEqual(500n);
  });

  it('omits zero protocolFee from fees', () => {
    const quote = toSwidgeQuote(baseQuoteResponse);
    const otherFee = quote.fees.find((f) => f.type === 'other');
    expect(otherFee).toBeUndefined();
  });

  it('includes non-zero protocolFee as other type', () => {
    const response = {
      ...baseQuoteResponse,
      protocolFee: makePayment('100', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 1),
    };
    const quote = toSwidgeQuote(response);
    const otherFee = quote.fees.find((f) => f.type === 'other');
    expect(otherFee).toBeDefined();
    expect(otherFee?.amount).toStrictEqual(100n);
  });

  it('maps optional fields', () => {
    const quote = toSwidgeQuote(baseQuoteResponse);
    expect(quote.estimatedDuration).toBe(120);
    expect(quote.priceImpact).toBe(0.002);
    expect(quote.expiry).toBe(1800000000);
  });

  it('fee token is the plain contract address with chain carried separately', () => {
    const quote = toSwidgeQuote(baseQuoteResponse);
    const protocolFee = quote.fees.find((f) => f.type === 'protocol');
    expect(protocolFee?.token).toBe('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
    expect(protocolFee?.chain).toBe(1);
  });
});

// ─── toSwidgeResult ───────────────────────────────────────────────────────────

// postQuote returns decimal strings; 6 decimals for both tokens in these fixtures.
const basePostQuote = {
  quoteId: 'q-123',
  amount: '1.0', // 1 USDC (6 decimals) = 1000000 base units
  amountTo: '0.98', // 0.98 USDT (6 decimals) = 980000 base units
  applicationFee: '0.003', // = 3000 base units
  protocolFee: '0',
  bridgeFee: '0.0005', // = 500 base units
  expiryUnix: 1800000000,
};

const basePostSwap = {
  swapId: 'swap-abc',
  depositAddress: '0xdeadbeef',
  protocolFee: '0',
  applicationFee: '0.003',
  bridgeFee: '0.0005',
  expiryUnix: 1800000000,
};

const FROM_DECIMALS = 6;
const TO_DECIMALS = 6;

describe('toSwidgeResult', () => {
  it('sets id to swapId', () => {
    const result = toSwidgeResult(
      basePostQuote,
      basePostSwap,
      1,
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      FROM_DECIMALS,
      TO_DECIMALS
    );
    expect(result.id).toBe('swap-abc');
  });

  it('converts decimal amount strings to base-unit bigints', () => {
    const result = toSwidgeResult(
      basePostQuote,
      basePostSwap,
      1,
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      FROM_DECIMALS,
      TO_DECIMALS
    );
    expect(result.fromTokenAmount).toStrictEqual(1000000n);
    expect(result.toTokenAmount).toStrictEqual(980000n);
  });

  it('converts decimal fee strings to base-unit bigints', () => {
    const result = toSwidgeResult(
      basePostQuote,
      basePostSwap,
      1,
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      FROM_DECIMALS,
      TO_DECIMALS
    );
    expect(result.fees.find((f) => f.type === 'protocol')?.amount).toStrictEqual(3000n);
    expect(result.fees.find((f) => f.type === 'network')?.amount).toStrictEqual(500n);
  });

  it('always includes source transaction', () => {
    const result = toSwidgeResult(
      basePostQuote,
      basePostSwap,
      1,
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      FROM_DECIMALS,
      TO_DECIMALS
    );
    expect(result.transactions?.find((t) => t.type === 'source')).toBeDefined();
  });

  it('does not include approval transaction (deposit model uses direct transfer)', () => {
    // In the deposit flow the wallet sends tokens directly to depositAddress — no approve() needed.
    const result = toSwidgeResult(
      basePostQuote,
      basePostSwap,
      1,
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      FROM_DECIMALS,
      TO_DECIMALS
    );
    expect(result.transactions?.find((t) => t.type === 'approval')).toBeUndefined();
  });

  it('fees array is non-empty', () => {
    const result = toSwidgeResult(
      basePostQuote,
      basePostSwap,
      1,
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      FROM_DECIMALS,
      TO_DECIMALS
    );
    expect(result.fees.length).toBeGreaterThan(0);
  });
});

// ─── toSwidgeStatusResult ─────────────────────────────────────────────────────

describe('toSwidgeStatusResult', () => {
  const cases: [string, string][] = [
    ['pending', 'pending'],
    ['submitted', 'pending'],
    ['rent_gas_submitted', 'pending'],
    ['approval_submitted', 'pending'],
    ['approval_success', 'pending'],
    ['payout_created', 'pending'],
    ['success', 'completed'],
    ['completed', 'completed'],
    ['failed', 'failed'],
    ['requires refund', 'refund-pending'],
    ['refund_requested', 'refund-pending'],
    ['refunded', 'refunded'],
    ['expired', 'expired'],
    ['cancelled', 'cancelled'],
  ];

  it.each(cases)('maps "%s" → "%s"', (raw, expected) => {
    const result = toSwidgeStatusResult({ status: raw });
    expect(result.status).toBe(expected);
  });

  it('is case-insensitive', () => {
    expect(toSwidgeStatusResult({ status: 'PENDING' }).status).toBe('pending');
    expect(toSwidgeStatusResult({ status: 'Completed' }).status).toBe('completed');
  });

  it('throws UnknownStatusError for unrecognised status', () => {
    expect(() => toSwidgeStatusResult({ status: 'banana' })).toThrow(UnknownStatusError);
  });

  it('includes srcTxHash as source transaction when present', () => {
    const result = toSwidgeStatusResult({ status: 'completed', srcTxHash: '0xaaa', srcChainId: 1 });
    expect(result.transactions?.find((t) => t.type === 'source')?.hash).toBe('0xaaa');
  });

  it('includes dstTxHash as destination transaction when present', () => {
    const result = toSwidgeStatusResult({
      status: 'completed',
      dstTxHash: '0xbbb',
      dstChainId: 10,
    });
    expect(result.transactions?.find((t) => t.type === 'destination')?.hash).toBe('0xbbb');
  });

  it('omits transactions field when no hashes present', () => {
    const result = toSwidgeStatusResult({ status: 'pending' });
    expect(result.transactions).toBeUndefined();
  });
});

// ─── toSwidgeSupportedChain ───────────────────────────────────────────────────

describe('toSwidgeSupportedChain', () => {
  it('maps chain fields to WDK shape', () => {
    const result = toSwidgeSupportedChain({ chainId: 1, name: 'Ethereum', vmId: 'evm' }, 'ETH');
    expect(result).toStrictEqual({ id: 1, name: 'Ethereum', type: 'evm', nativeToken: 'ETH' });
  });
});

// ─── toSwidgeSupportedToken ───────────────────────────────────────────────────

describe('toSwidgeSupportedToken', () => {
  it('maps ERC-20 token to WDK shape with chainId:address identifier', () => {
    const token = {
      address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      decimals: 6,
      isNative: false,
      symbol: 'USDC',
      name: 'USD Coin',
    };
    const result = toSwidgeSupportedToken(token, 1);
    expect(result).toStrictEqual({
      token: '1:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      chain: 1,
      symbol: 'USDC',
      decimals: 6,
      address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      name: 'USD Coin',
    });
  });

  it('returns null for tokens without a symbol', () => {
    const token = { address: '0xabc', decimals: 18, isNative: false };
    expect(toSwidgeSupportedToken(token, 1)).toBeNull();
  });

  it('omits name when not present', () => {
    const token = { address: '0xabc', decimals: 18, isNative: true, symbol: 'ETH' };
    const result = toSwidgeSupportedToken(token, 1);
    expect(result?.name).toBeUndefined();
  });
});
