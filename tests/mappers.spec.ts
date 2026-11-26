import { describe, expect, it } from 'vitest';
import { InvalidTokenIdError, MissingChainError, UnknownStatusError } from '../src/errors.js';
import {
  formatBaseUnitsToDecimal,
  parseDecimalFeeToBaseUnits,
  parseTokenId,
  resolveToken,
  standardDecimals,
  toSwidgeQuote,
  toSwidgeResult,
  toSwidgeStatusResult,
  toSwidgeSupportedChain,
  toSwidgeSupportedToken,
} from '../src/mappers.js';

// ─── standardDecimals ─────────────────────────────────────────────────────────

describe('standardDecimals', () => {
  it('returns the native decimals of each non-EVM chain', () => {
    expect(standardDecimals(999000313)).toBe(8); // Bitcoin
    expect(standardDecimals(728126428)).toBe(6); // Tron
    expect(standardDecimals(999000337)).toBe(9); // TON
    expect(standardDecimals(1399811149)).toBe(9); // Solana
  });

  it('defaults to 18 for EVM chains', () => {
    expect(standardDecimals(1)).toBe(18);
    expect(standardDecimals(9745)).toBe(18); // Plasma
  });
});

// ─── formatBaseUnitsToDecimal ─────────────────────────────────────────────────

describe('formatBaseUnitsToDecimal', () => {
  it('formats a bigint with trailing fraction zeros stripped', () => {
    expect(formatBaseUnitsToDecimal(1500000n, 6)).toBe('1.5');
  });

  it('accepts a string base-units input', () => {
    expect(formatBaseUnitsToDecimal('1500000', 6)).toBe('1.5');
  });

  it('formats zero', () => {
    expect(formatBaseUnitsToDecimal(0n, 6)).toBe('0');
  });

  it('formats a whole number with no fraction', () => {
    expect(formatBaseUnitsToDecimal(2000000n, 6)).toBe('2');
  });

  it('formats with zero decimals (no fractional part possible)', () => {
    expect(formatBaseUnitsToDecimal(42n, 0)).toBe('42');
  });

  it('pads a value smaller than the decimal scale with leading zeros', () => {
    expect(formatBaseUnitsToDecimal(3n, 6)).toBe('0.000003');
  });

  it('formats a negative amount', () => {
    expect(formatBaseUnitsToDecimal(-1500000n, 6)).toBe('-1.5');
  });

  it('round-trips a large 18-decimal amount exactly', () => {
    const wei = 123456789012345678n;
    expect(formatBaseUnitsToDecimal(wei, 18)).toBe('0.123456789012345678');
  });
});

// ─── parseDecimalFeeToBaseUnits ───────────────────────────────────────────────

describe('parseDecimalFeeToBaseUnits', () => {
  it('parses a simple decimal', () => {
    expect(parseDecimalFeeToBaseUnits('0.003', 6)).toBe(3000n);
  });

  it('parses zero', () => {
    expect(parseDecimalFeeToBaseUnits('0', 6)).toBe(0n);
  });

  it('parses a whole number with no decimal point', () => {
    expect(parseDecimalFeeToBaseUnits('5', 6)).toBe(5000000n);
  });

  it('parses a leading-dot decimal', () => {
    expect(parseDecimalFeeToBaseUnits('.5', 6)).toBe(500000n);
  });

  it('rounds half-up at exactly .5 past the token precision', () => {
    expect(parseDecimalFeeToBaseUnits('0.0000005', 6)).toBe(1n);
  });

  it('rounds down below .5 past the token precision', () => {
    expect(parseDecimalFeeToBaseUnits('0.0000004', 6)).toBe(0n);
  });

  it('rounds up above .5 past the token precision', () => {
    expect(parseDecimalFeeToBaseUnits('0.00000051', 6)).toBe(1n);
  });

  it('round-trips a large 18-decimal amount exactly', () => {
    expect(parseDecimalFeeToBaseUnits('0.123456789012345678', 18)).toBe(123456789012345678n);
  });

  it('throws for scientific notation', () => {
    expect(() => parseDecimalFeeToBaseUnits('1e21', 6)).toThrow('Invalid decimal amount');
  });

  it('throws for a negative amount', () => {
    expect(() => parseDecimalFeeToBaseUnits('-1', 6)).toThrow('Invalid decimal amount');
  });

  it('throws for a non-numeric string', () => {
    expect(() => parseDecimalFeeToBaseUnits('abc', 6)).toThrow('Invalid decimal amount');
  });

  it('throws for an empty string', () => {
    expect(() => parseDecimalFeeToBaseUnits('', 6)).toThrow('Invalid decimal amount');
  });

  it('throws for multiple decimal points', () => {
    expect(() => parseDecimalFeeToBaseUnits('1.2.3', 6)).toThrow('Invalid decimal amount');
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

// ─── resolveToken ─────────────────────────────────────────────────────────────

describe('resolveToken', () => {
  it('uses the embedded chain for the "<chainId>:<address>" form (fallback ignored)', () => {
    expect(resolveToken('1:0xUSDC', 10)).toStrictEqual({ chainId: 1, address: '0xUSDC' });
  });

  it('derives the chain from the fallback for a plain address', () => {
    expect(resolveToken('0xUSDC', 8453)).toStrictEqual({ chainId: 8453, address: '0xUSDC' });
  });

  it('throws MissingChainError for a plain address with no fallback chain', () => {
    expect(() => resolveToken('0xUSDC')).toThrow(MissingChainError);
  });

  it('throws MissingChainError for a plain address with an invalid fallback chain', () => {
    expect(() => resolveToken('0xUSDC', 0)).toThrow(MissingChainError);
  });
});

// ─── toSwidgeQuote ────────────────────────────────────────────────────────────

const makePayment = (amount: string, address: string, chainId: number) => ({
  amount,
  address,
  chainId,
  symbol: 'TEST',
  decimals: 18,
  name: 'Test Token',
  isNative: false,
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

  it('fee token is the plain contract address (chain carried by the chain field)', () => {
    const quote = toSwidgeQuote(baseQuoteResponse);
    const protocolFee = quote.fees.find((f) => f.type === 'protocol');
    expect(protocolFee?.token).toBe('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
    expect(protocolFee?.chain).toBe(1);
  });
});

// ─── toSwidgeResult ───────────────────────────────────────────────────────────

const basePostSwap = {
  swapId: 'swap-abc',
  depositAddress: '0xdeadbeef',
  protocolFee: '0',
  applicationFee: '0.003',
  bridgeFee: '0.0005',
  expiryUnix: 1800000000,
};

const SOURCE_TX_HASH = '0xSourceTxHash';
const SRC_ADDRESS = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';

// Amounts already parsed to base-unit bigints, as swidge() does before calling toSwidgeResult.
const baseAmounts = {
  amount: 1000000n, // 1 USDC
  amountTo: 980000n, // 0.98 USDT
  applicationFee: 3000n,
  protocolFee: 0n,
  bridgeFee: 500n,
};

describe('toSwidgeResult', () => {
  // Inputs are invariant across these cases — build the result once and assert slices.
  // depositGas 0n: no gas fee entry (keeps the existing fee assertions unchanged).
  const result = toSwidgeResult(basePostSwap, 1, SRC_ADDRESS, baseAmounts, SOURCE_TX_HASH, 0n);

  it('uses the on-chain source tx hash for result.hash and the source transaction', () => {
    expect(result.hash).toBe(SOURCE_TX_HASH);
    expect(result.transactions?.find((t) => t.type === 'source')?.hash).toBe(SOURCE_TX_HASH);
  });

  it('sets id to swapId', () => {
    expect(result.id).toBe('swap-abc');
  });

  it('maps the parsed amounts to fromTokenAmount / toTokenAmount', () => {
    expect(result.fromTokenAmount).toStrictEqual(1000000n);
    expect(result.toTokenAmount).toStrictEqual(980000n);
  });

  it('maps the parsed fees to protocol / network entries', () => {
    expect(result.fees.find((f) => f.type === 'protocol')?.amount).toStrictEqual(3000n);
    expect(result.fees.find((f) => f.type === 'network')?.amount).toStrictEqual(500n);
  });

  it('always includes source transaction', () => {
    expect(result.transactions?.find((t) => t.type === 'source')).toBeDefined();
  });

  it('does not include approval transaction (deposit model uses direct transfer)', () => {
    // In the deposit flow the wallet sends tokens directly to depositAddress — no approve() needed.
    expect(result.transactions?.find((t) => t.type === 'approval')).toBeUndefined();
  });

  it('fees array is non-empty', () => {
    expect(result.fees.length).toBeGreaterThan(0);
  });

  it('appends a native-token deposit gas fee when depositGas is non-zero', () => {
    const withGas = toSwidgeResult(basePostSwap, 1, SRC_ADDRESS, baseAmounts, SOURCE_TX_HASH, 21000n);
    const gasFee = withGas.fees.find(
      (f) => f.type === 'network' && f.token === '0x0000000000000000000000000000000000000000'
    );
    expect(gasFee).toMatchObject({ amount: 21000n, chain: 1, included: false });
  });

  it('omits the gas fee when depositGas is zero', () => {
    expect(
      result.fees.some((f) => f.token === '0x0000000000000000000000000000000000000000')
    ).toBe(false);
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
