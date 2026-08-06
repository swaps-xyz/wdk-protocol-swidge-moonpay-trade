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

import type {
  SwidgeFee,
  SwidgeQuote,
  SwidgeResult,
  SwidgeStatusResult,
  SwidgeSupportedChain,
  SwidgeSupportedToken,
} from '@tetherto/wdk-wallet/protocols';

import { InvalidTokenIdError, UnknownStatusError } from './errors.js';

// ─── decimal ↔ base-unit conversions ──────────────────────────────────────────

// Implemented in-house (pure bigint math) instead of using viem: viem transitively
// imports @noble/hashes → node:crypto, which does not resolve in the Bare runtime,
// and WDK modules must run in Bare.

/**
 * Convert a base-unit bigint to a human-readable decimal string.
 * e.g. 1500000n with 6 decimals → "1.5"
 */
export function formatBaseUnitsToDecimal(baseUnits: bigint | string, decimals: number): string {
  let value = typeof baseUnits === 'string' ? BigInt(baseUnits) : baseUnits;
  const negative = value < 0n;
  if (negative) value = -value;
  const digits = value.toString().padStart(decimals + 1, '0');
  const integer = digits.slice(0, digits.length - decimals);
  const fraction = decimals > 0 ? digits.slice(digits.length - decimals).replace(/0+$/, '') : '';
  return `${negative ? '-' : ''}${integer}${fraction ? `.${fraction}` : ''}`;
}

/**
 * Convert a non-negative decimal string to base-unit bigint, accepting zero.
 * Digits beyond the token's precision are rounded half-up.
 * e.g. "0.003" with 6 decimals → 3000n, "0" → 0n
 */
export function parseDecimalFeeToBaseUnits(decimalAmount: string, decimals: number): bigint {
  const trimmed = decimalAmount.trim();
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(trimmed)) {
    throw new Error(`Invalid decimal amount: "${decimalAmount}"`);
  }
  const [integer = '', fraction = ''] = trimmed.split('.');
  const kept = fraction.slice(0, decimals).padEnd(decimals, '0');
  let result = BigInt(integer || '0') * 10n ** BigInt(decimals) + BigInt(kept || '0');
  const dropped = fraction.slice(decimals);
  if (dropped >= '5') result += 1n;
  return result;
}

// Token identifier format used by this module: "<chainId>:<tokenAddress>"
// e.g. "1:0xdAC17F958D2ee523a2206206994597C13D831ec7" for USDT on Ethereum mainnet

/** Parse our provider-specific token identifier into chainId + address components. */
export function parseTokenId(tokenId: string): { chainId: number; address: string } {
  const colon = tokenId.indexOf(':');
  if (colon < 1) throw new InvalidTokenIdError(tokenId);
  const chainId = Number(tokenId.slice(0, colon));
  if (!Number.isInteger(chainId) || chainId <= 0) throw new InvalidTokenIdError(tokenId);
  return { chainId, address: tokenId.slice(colon + 1) };
}

// ─── API response shapes ───────────────────────────────────────────────────────

/**
 * Serialised Payment field from ActionResponse (bigints become strings after JSON).
 * Used by GET /api/getQuote response.
 */
interface SerializedPayment {
  amount: string;
  address: string;
  chainId: number;
  symbol?: string;
  [key: string]: unknown;
}

/** Shape returned by GET /api/getQuote (ActionResponse minus tx/txId). */
interface GetQuoteResponse {
  amountIn: SerializedPayment;
  amountOut: SerializedPayment;
  amountOutMin: SerializedPayment;
  applicationFee: SerializedPayment;
  protocolFee: SerializedPayment;
  bridgeFee?: SerializedPayment;
  estimatedTxTime: number;
  estimatedPriceImpact: number;
  expiryUnix?: number;
  requiresTokenApproval?: boolean;
}

/**
 * Decimal-format response from POST /api/postQuote.
 * All amounts are human-readable decimal strings (e.g. "1.5"), not base-unit integers.
 * Use parseDecimalFeeToBaseUnits with the appropriate token decimals to convert.
 */
interface PostQuoteResponse {
  quoteId: string;
  amount: string; // decimal, fromToken units
  amountTo: string; // decimal, toToken units
  applicationFee: string; // decimal, fromToken units
  protocolFee: string; // decimal, fromToken units
  bridgeFee: string; // decimal, fromToken units
  expiryUnix: number;
}

/** Shape returned by POST /api/postSwap. */
interface PostSwapResponse {
  swapId: string;
  depositAddress: string;
  depositAddressMemo?: string;
  protocolFee: string;
  applicationFee: string;
  bridgeFee: string;
  expiryUnix: number;
}

/** Shape returned by GET /api/getStatus. */
interface GetStatusResponse {
  status: string;
  srcTxHash?: string;
  dstTxHash?: string;
  srcChainId?: number;
  dstChainId?: number;
  [key: string]: unknown;
}

/** A single token entry from GET /api/getTokenList?chainId=<id>. */
export interface GetTokenListItem {
  address: string;
  decimals: number;
  isNative: boolean;
  symbol?: string;
  name?: string;
}

/** Shape returned by GET /api/getChainList. */
export interface GetChainListItem {
  chainId: number;
  name: string;
  vmId: string;
}

/** Shape returned by GET /api/getTokenList (no chainId filter): keyed by chainId string. */
export type GetAllTokensResponse = Record<string, { tokens: GetTokenListItem[] }>;

export type { GetQuoteResponse, GetStatusResponse, PostQuoteResponse, PostSwapResponse };

// ─── quoteSwidge mapper ────────────────────────────────────────────────────────

/**
 * The getQuote response uses serialised bigint strings (not decimal) in Payment.amount
 * because SwapsXYZ API normalises Payment.amount via bigintToStringSerializer.
 * amountToBigInt handles the integer-or-truncated-decimal form.
 */
function paymentAmountToBigInt(amount: string): bigint {
  const dot = amount.indexOf('.');
  return BigInt(dot >= 0 ? amount.slice(0, dot) : amount);
}

function paymentToFeeFromQuote(payment: SerializedPayment, type: SwidgeFee['type']): SwidgeFee {
  // Fee token is the plain contract address — the chain is carried by the `chain` field,
  // so the "<chainId>:<address>" identifier format would be redundant here.
  return {
    type,
    amount: paymentAmountToBigInt(payment.amount),
    token: payment.address,
    chain: payment.chainId,
  };
}

export function toSwidgeQuote(response: GetQuoteResponse): SwidgeQuote {
  const fees: SwidgeFee[] = [
    paymentToFeeFromQuote(response.applicationFee, 'protocol'), // our spread
  ];
  if (response.bridgeFee) {
    fees.push(paymentToFeeFromQuote(response.bridgeFee, 'network'));
  }
  const protocolFeeAmount = paymentAmountToBigInt(response.protocolFee.amount);
  if (protocolFeeAmount > 0n) {
    fees.push(paymentToFeeFromQuote(response.protocolFee, 'other'));
  }

  return {
    fromTokenAmount: paymentAmountToBigInt(response.amountIn.amount),
    toTokenAmount: paymentAmountToBigInt(response.amountOut.amount),
    toTokenAmountMin: paymentAmountToBigInt(response.amountOutMin.amount),
    fees,
    estimatedDuration: response.estimatedTxTime,
    priceImpact: response.estimatedPriceImpact,
    expiry: response.expiryUnix,
  };
}

// ─── swidge mapper ─────────────────────────────────────────────────────────────

/**
 * Map POST /api/postQuote + POST /api/postSwap responses to SwidgeResult.
 *
 * postQuote returns decimal strings for all amounts; decimalStringToBigInt converts
 * them back to base-unit bigints using the token's decimals.
 *
 * Note: transactions[].hash is set to swapId (the deposit-flow tracking ID), not an
 * on-chain transaction hash. Confirmed on-chain hashes are available via getSwidgeStatus
 * after the wallet submits the transfer.
 *
 * @param fromDecimals - Decimals of the source token (used to parse fee strings).
 * @param toDecimals - Decimals of the destination token (used to parse amountTo).
 */
export function toSwidgeResult(
  quote: PostQuoteResponse,
  swap: PostSwapResponse,
  srcChainId: number,
  srcTokenAddress: string,
  fromDecimals: number,
  toDecimals: number
): SwidgeResult {
  // Fee token is the plain contract address; the chain is carried by the `chain` field.
  const fees: SwidgeFee[] = [
    {
      type: 'protocol',
      amount: parseDecimalFeeToBaseUnits(quote.applicationFee, fromDecimals),
      token: srcTokenAddress,
      chain: srcChainId,
    },
    {
      type: 'network',
      amount: parseDecimalFeeToBaseUnits(quote.bridgeFee, fromDecimals),
      token: srcTokenAddress,
      chain: srcChainId,
    },
  ];
  const protocolFeeAmount = parseDecimalFeeToBaseUnits(quote.protocolFee, fromDecimals);
  if (protocolFeeAmount > 0n) {
    fees.push({
      type: 'other',
      amount: protocolFeeAmount,
      token: srcTokenAddress,
      chain: srcChainId,
    });
  }

  // ponytail: swapId is our internal tracking ID, not an on-chain tx hash.
  // Confirmed on-chain hashes are returned by getSwidgeStatus after the wallet
  // submits the deposit transfer. No approval entry — the deposit flow is a direct
  // token transfer, so no approve() call is required.
  return {
    id: swap.swapId,
    fees,
    fromTokenAmount: parseDecimalFeeToBaseUnits(quote.amount, fromDecimals),
    toTokenAmount: parseDecimalFeeToBaseUnits(quote.amountTo, toDecimals),
    transactions: [{ hash: swap.swapId, type: 'source' as const, chain: srcChainId }],
  };
}

// ─── getSwidgeStatus mapper ────────────────────────────────────────────────────

const STATUS_MAP: Record<string, SwidgeStatusResult['status']> = {
  // box-backend StatusMessage values
  pending: 'pending',
  submitted: 'pending',
  rent_gas_submitted: 'pending',
  rent_gas_completed: 'pending',
  approval_submitted: 'pending',
  approval_success: 'pending',
  success: 'completed',
  completed: 'completed',
  failed: 'failed',
  'requires refund': 'refund-pending',
  refunded: 'refunded',
  expired: 'expired',
  // altvm TransactionStatus values
  payout_created: 'pending',
  refund_requested: 'refund-pending',
  cancelled: 'cancelled',
};

// ─── getSupportedChains mapper ────────────────────────────────────────────────

/**
 * Map a getChainList entry + native token symbol to SwidgeSupportedChain.
 * `nativeSymbol` comes from getNativeTokenInfo(chainId).symbol in box-common (static data).
 */
export function toSwidgeSupportedChain(
  chain: GetChainListItem,
  nativeSymbol: string
): SwidgeSupportedChain {
  return {
    id: chain.chainId,
    name: chain.name,
    type: chain.vmId,
    nativeToken: nativeSymbol,
  };
}

// ─── getSupportedTokens mapper ────────────────────────────────────────────────

/**
 * Map a getTokenList entry to SwidgeSupportedToken.
 * Returns null for tokens without a symbol (invalid/incomplete entries).
 *
 * Token identifier format: "<chainId>:<address>" — consistent with quoteSwidge/swidge.
 */
export function toSwidgeSupportedToken(
  token: GetTokenListItem,
  chainId: number
): SwidgeSupportedToken | null {
  if (!token.symbol) return null;
  return {
    token: `${chainId}:${token.address}`,
    chain: chainId,
    symbol: token.symbol,
    decimals: token.decimals,
    address: token.address,
    ...(token.name ? { name: token.name } : {}),
  };
}

// ─── getSwidgeStatus mapper ────────────────────────────────────────────────────

export function toSwidgeStatusResult(response: GetStatusResponse): SwidgeStatusResult {
  const rawStatus = response.status?.toLowerCase?.() ?? '';
  const mapped = STATUS_MAP[rawStatus];
  if (!mapped) throw new UnknownStatusError(response.status ?? '');

  const transactions: SwidgeStatusResult['transactions'] = [];
  if (response.srcTxHash) {
    transactions.push({ hash: response.srcTxHash, type: 'source', chain: response.srcChainId });
  }
  if (response.dstTxHash) {
    transactions.push({
      hash: response.dstTxHash,
      type: 'destination',
      chain: response.dstChainId,
    });
  }

  return {
    status: mapped,
    transactions: transactions.length > 0 ? transactions : undefined,
  };
}
