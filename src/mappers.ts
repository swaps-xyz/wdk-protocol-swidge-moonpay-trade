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

import BigNumber from 'bignumber.js';
import type {
  SwidgeFee,
  SwidgeQuote,
  SwidgeResult,
  SwidgeStatusResult,
  SwidgeSupportedChain,
  SwidgeSupportedToken,
} from '@tetherto/wdk-wallet/protocols';

import { InvalidTokenIdError, MissingChainError, UnknownStatusError } from './errors.js';

// ─── decimal ↔ base-unit conversions ──────────────────────────────────────────

// bignumber.js (not viem) does the arithmetic: it is dependency-free pure JS, so it carries
// no node:crypto import (unlike viem, which transitively pulls one in via @noble/hashes and
// does not resolve under the Bare runtime).

/**
 * Convert a base-unit bigint to a human-readable decimal string.
 * e.g. 1500000n with 6 decimals → "1.5"
 */
export function formatBaseUnitsToDecimal(baseUnits: bigint | string, decimals: number): string {
  const value = typeof baseUnits === 'string' ? baseUnits : baseUnits.toString();
  return new BigNumber(value).shiftedBy(-decimals).toFixed();
}

/**
 * Convert a non-negative decimal string to base-unit bigint, accepting zero.
 * Digits beyond the token's precision are rounded half-up.
 * e.g. "0.003" with 6 decimals → 3000n, "0" → 0n
 */
export function parseDecimalFeeToBaseUnits(decimalAmount: string, decimals: number): bigint {
  const trimmed = decimalAmount.trim();
  // Explicit format check (rather than trusting BigNumber's more permissive parser, which also
  // accepts scientific notation and signs) since this parses a decimal string from the API.
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(trimmed)) {
    throw new Error(`Invalid decimal amount: "${decimalAmount}"`);
  }
  return BigInt(
    new BigNumber(trimmed).shiftedBy(decimals).integerValue(BigNumber.ROUND_HALF_UP).toFixed()
  );
}

// Native-coin decimals of the non-EVM chains; every other chain is EVM-style (18).
const NON_EVM_STANDARD_DECIMALS: Record<number, number> = {
  999000313: 8, // Bitcoin
  728126428: 6, // Tron
  999000337: 9, // TON
  1399811149: 9, // Solana
};

/** Standard decimals for a chain's tokens, used only when a token is missing from the token list. */
export function standardDecimals(chainId: number): number {
  return NON_EVM_STANDARD_DECIMALS[chainId] ?? 18;
}

// Token identifier format used by this module: "<chainId>:<tokenAddress>"
// e.g. "1:0xdAC17F958D2ee523a2206206994597C13D831ec7" for USDT on Ethereum mainnet

/** Parse the `"<chainId>:<address>"` token identifier into chainId + address components. */
export function parseTokenId(tokenId: string): { chainId: number; address: string } {
  const colon = tokenId.indexOf(':');
  if (colon < 1) throw new InvalidTokenIdError(tokenId);
  const chainId = Number(tokenId.slice(0, colon));
  if (!Number.isInteger(chainId) || chainId <= 0) throw new InvalidTokenIdError(tokenId);
  return { chainId, address: tokenId.slice(colon + 1) };
}

/**
 * Resolve a token to chainId + address, accepting either the standard plain address form (with the
 * chain supplied via `fallbackChain` — e.g. `fromChain`, `toChain`, or the source chain) or the
 * opt-in `"<chainId>:<address>"` form (whose embedded chain always wins).
 */
export function resolveToken(
  token: string,
  fallbackChain?: string | number
): { chainId: number; address: string } {
  if (token.includes(':')) return parseTokenId(token);
  // Plain address: the chain comes from the caller-supplied hint (fromChain / toChain / source).
  if (fallbackChain === undefined) throw new MissingChainError(token);
  const chainId = Number(fallbackChain);
  if (!Number.isInteger(chainId) || chainId <= 0) throw new MissingChainError(token);
  return { chainId, address: token };
}

// ─── API response shapes ───────────────────────────────────────────────────────

/**
 * A SwapsXYZ v2 `Payment` (a `TokenInfo` plus `amount`/`usdAmount`) as it appears in the
 * GET /api/getQuote response, i.e. after JSON serialisation where the `amount` bigint becomes a
 * decimal string. Mirrors the upstream `Payment`/`TokenInfo` contract.
 */
interface SerializedPayment {
  /** Token amount in base units; a bigint serialised to a string by the API. */
  amount: string;
  /** Token contract address. */
  address: string;
  /** Chain identifier. */
  chainId: number;
  decimals: number;
  symbol: string;
  name: string;
  isNative: boolean;
  logo?: string;
  swapsXyzCode?: string;
  /** Fiat (USD) value of the amount, when the API prices it. */
  usdAmount?: number;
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

/**
 * Shape returned by GET /api/getStatus — the SwapsXYZ public `TxStatus` (extends `TxCore`).
 * All scalar fields are modelled; only `status` is guaranteed, the rest are populated as the swap
 * progresses (e.g. the tx hashes appear once broadcast). The nested provider objects on `TxStatus`
 * (`bridgeDetails`, `srcTx`/`dstTx` on-chain records, `usdRates`) are intentionally not modelled —
 * this module does not read them.
 */
interface GetStatusResponse {
  /** Raw provider status; mapped to a `SwidgeStatus` by `toSwidgeStatusResult`. */
  status: string;
  /** Swaps tracking id (echoes the queried `txId`). */
  txId?: string;
  /** Provider-side identifier used to match bridge transactions. */
  providerTxId?: string;
  /** Source (deposit) address / sender. */
  sender?: string;
  srcChainId?: number;
  dstChainId?: number;
  srcTxHash?: string;
  dstTxHash?: string;
  /** Fiat (USD) value of the swap, when priced. */
  usdValue?: number;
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
  // Fee token is the plain contract address — chain is carried by the `chain` field, so the
  // "<chainId>:<address>" identifier format would be redundant here.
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

/** SwapsXYZ native-token sentinel address, used to denominate the deposit-submission gas fee. */
export const NATIVE_TOKEN_ADDRESS = '0x0000000000000000000000000000000000000000';

/**
 * Build the deposit-submission gas fee entry (paid by the wallet account in the source chain's
 * native token, or in `feeToken` when a paymaster token pays it; not included in the provider's
 * quoted amounts), or `null` when the gas is zero (e.g. sponsored gasless accounts). The provider
 * `bridgeFee` does not cover this cost.
 */
export function nativeGasFee(
  srcChainId: number,
  gas: bigint,
  feeToken: string = NATIVE_TOKEN_ADDRESS
): SwidgeFee | null {
  if (gas <= 0n) return null;
  return {
    type: 'network',
    amount: gas,
    token: feeToken,
    chain: srcChainId,
    included: false,
    description: 'deposit submission gas',
  };
}

/**
 * The postQuote amounts, already parsed from decimal strings to base-unit bigints. Parsing (and
 * thus validation of the decimal strings) happens once, up front, before the deposit is submitted
 * — so a malformed value can never throw after funds have moved.
 */
export interface ParsedQuoteAmounts {
  /** Source tokens spent (fromToken base units). */
  amount: bigint;
  /** Destination tokens received (toToken base units). */
  amountTo: bigint;
  /** MoonPay spread (fromToken base units). */
  applicationFee: bigint;
  /** Underlying protocol fee (fromToken base units). */
  protocolFee: bigint;
  /** Network/bridge fee (fromToken base units). */
  bridgeFee: bigint;
}

/**
 * Build the SwidgeResult from the postSwap response, the pre-parsed quote amounts, and the on-chain
 * deposit details. Pure assembly: it does no parsing, so it cannot throw after the deposit is sent.
 *
 * @param amounts - The quote amounts, parsed to bigints up front (see {@link ParsedQuoteAmounts}).
 * @param sourceTxHash - On-chain hash of the deposit transfer the wallet just broadcast.
 * @param depositGas - Gas the account paid to submit the deposit; added as a network fee when non-zero.
 * @param gasFeeToken - Token the gas was paid in (a paymaster token), when not the native coin.
 */
export function toSwidgeResult(
  swap: PostSwapResponse,
  srcChainId: number,
  srcTokenAddress: string,
  amounts: ParsedQuoteAmounts,
  sourceTxHash: string,
  depositGas: bigint,
  gasFeeToken?: string
): SwidgeResult {
  // Fee token is the plain contract address; the chain is carried by the `chain` field.
  const fees: SwidgeFee[] = [
    { type: 'protocol', amount: amounts.applicationFee, token: srcTokenAddress, chain: srcChainId },
    { type: 'network', amount: amounts.bridgeFee, token: srcTokenAddress, chain: srcChainId },
  ];
  if (amounts.protocolFee > 0n) {
    fees.push({
      type: 'other',
      amount: amounts.protocolFee,
      token: srcTokenAddress,
      chain: srcChainId,
    });
  }
  // The deposit-submission gas is not covered by the provider's bridgeFee; surface it.
  const gasFee = nativeGasFee(srcChainId, depositGas, gasFeeToken);
  if (gasFee) fees.push(gasFee);

  // id is the provider tracking ID (used by getSwidgeStatus); hash/transactions carry the
  // real on-chain source-deposit hash from the wallet transfer. No approval entry — the
  // deposit flow is a direct token transfer, so no approve() call is required.
  return {
    id: swap.swapId,
    hash: sourceTxHash,
    fees,
    fromTokenAmount: amounts.amount,
    toTokenAmount: amounts.amountTo,
    transactions: [{ hash: sourceTxHash, type: 'source' as const, chain: srcChainId }],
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
