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


import {
  formatBaseUnitsToDecimal,
  parseDecimalFeeToBaseUnits,
  standardDecimals,
} from './mappers.js';
// Concrete WDK wallet accounts, imported as types only (packages are optional peerDependencies).
import type { WalletAccountBtc, WalletAccountReadOnlyBtc } from '@tetherto/wdk-wallet-btc';
import type { WalletAccountEvm, WalletAccountReadOnlyEvm } from '@tetherto/wdk-wallet-evm';
import type {
  WalletAccountEvmErc4337,
  WalletAccountReadOnlyEvmErc4337,
} from '@tetherto/wdk-wallet-evm-erc-4337';
import type { WalletAccountSolana, WalletAccountReadOnlySolana } from '@tetherto/wdk-wallet-solana';
import type {
  WalletAccountSolanaGasless,
  WalletAccountReadOnlySolanaGasless,
} from '@tetherto/wdk-wallet-solana-gasless';
import type { WalletAccountTon, WalletAccountReadOnlyTon } from '@tetherto/wdk-wallet-ton';
import type { WalletAccountTron, WalletAccountReadOnlyTron } from '@tetherto/wdk-wallet-tron';
import type {
  WalletAccountTronGasfree,
  WalletAccountReadOnlyTronGasfree,
} from '@tetherto/wdk-wallet-tron-gasfree';
import type {
  SwidgeOptions,
  SwidgeProtocolConfig,
  SwidgeQuote,
  SwidgeResult,
  SwidgeStatusOptions,
  SwidgeStatusResult,
  SwidgeSupportedChain,
  SwidgeSupportedToken,
} from '@tetherto/wdk-wallet/protocols';
import { SwidgeProtocol } from '@tetherto/wdk-wallet/protocols';

import type { IWalletAccount } from '@tetherto/wdk-wallet';
import {
  accountKind,
  isWritableAccount,
  type AccountKind,
  type MaybeWalletAccount,
} from './account-kind.js';
import {
  AccountRequiredError,
  DepositFailedError,
  FeeLimitExceededError,
  InsufficientBalanceError,
  MinAmountOutNotMetError,
  ProviderApiError,
  ProviderTimeoutError,
  UnauthorizedDepositAmountError,
  UnsupportedDepositError,
} from './errors.js';
import {
  type GetAllTokensResponse,
  type GetChainListItem,
  type GetQuoteResponse,
  type GetStatusResponse,
  type GetTokenListItem,
  type ParsedQuoteAmounts,
  type PostQuoteResponse,
  type PostSwapResponse,
  nativeGasFee,
  resolveToken,
  toSwidgeQuote,
  toSwidgeResult,
  toSwidgeStatusResult,
  toSwidgeSupportedChain,
  toSwidgeSupportedToken,
} from './mappers.js';

/**
 * Swidge options for this provider. Extends the standard WDK `SwidgeOptions` with an optional
 * `fromChain`: when `fromToken`/`toToken` are given as plain addresses, `fromChain` supplies the
 * source chain and `toChain` the destination (defaulting to the source chain for same-chain swaps).
 * The `"<chainId>:<address>"` token form remains supported and its embedded chain takes precedence.
 */
export type MoonPayTradeSwidgeOptions = SwidgeOptions & {
  /** Source chain for plain-address `fromToken` (ignored when `fromToken` embeds a chain). */
  fromChain?: string | number;
};

/** Concrete WDK wallet accounts that can execute a swidge (submit the deposit). */
export type SwidgeWritableAccount =
  | WalletAccountEvm
  | WalletAccountEvmErc4337
  | WalletAccountTron
  | WalletAccountTronGasfree
  | WalletAccountBtc
  | WalletAccountTon
  | WalletAccountSolana
  | WalletAccountSolanaGasless;

/** Read-only variants: quote, status, and discovery only. */
export type SwidgeReadOnlyAccount =
  | WalletAccountReadOnlyEvm
  | WalletAccountReadOnlyEvmErc4337
  | WalletAccountReadOnlyTron
  | WalletAccountReadOnlyTronGasfree
  | WalletAccountReadOnlyBtc
  | WalletAccountReadOnlyTon
  | WalletAccountReadOnlySolana
  | WalletAccountReadOnlySolanaGasless;

const DEFAULT_BASE_URL = 'https://api-v2.swaps.xyz';
const DEFAULT_SLIPPAGE = 0.005; // 50 bps
const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_USER_OPERATION_TIMEOUT_MS = 60_000;
const USER_OPERATION_POLL_MS = 1_500;

/**
 * Per-call options for `swidge` / `quoteSwidge`: the standard WDK fee guards plus `accountConfig`,
 * forwarded as-is to the account's `transfer` / `sendTransaction` (and their gas quotes) as the
 * second argument. ERC-4337 accounts read it for `paymasterToken`, `isSponsored`, `useNativeCoins`
 * and the max-fee options; Tron Gasfree reads `transferMaxFee`; Solana Gasless its paymaster
 * overrides. Other accounts ignore it.
 */
export type MoonPaySwidgeConfig = SwidgeProtocolConfig & {
  accountConfig?: Record<string, unknown>;
};

type AccountConfig = Record<string, unknown>;

// The base IWalletAccount types take no config; the ERC-4337 and gasless accounts do.
type ConfigurableAccount = IWalletAccount & {
  transfer(
    options: Parameters<IWalletAccount['transfer']>[0],
    config?: AccountConfig
  ): ReturnType<IWalletAccount['transfer']>;
  sendTransaction(
    tx: Parameters<IWalletAccount['sendTransaction']>[0],
    config?: AccountConfig
  ): ReturnType<IWalletAccount['sendTransaction']>;
  quoteTransfer(
    options: Parameters<IWalletAccount['quoteTransfer']>[0],
    config?: AccountConfig
  ): ReturnType<IWalletAccount['quoteTransfer']>;
  quoteSendTransaction(
    tx: Parameters<IWalletAccount['quoteSendTransaction']>[0],
    config?: AccountConfig
  ): ReturnType<IWalletAccount['quoteSendTransaction']>;
};

/** Token an ERC-4337 account pays the deposit gas in, when `accountConfig` selects a paymaster token. */
function paymasterGasToken(
  kind: AccountKind | null,
  accountConfig: AccountConfig | undefined
): string | undefined {
  if (kind !== 'evm-4337' || !accountConfig) return undefined;
  if (accountConfig.isSponsored === true || accountConfig.useNativeCoins === true) return undefined;
  const address = (accountConfig.paymasterToken as { address?: unknown } | undefined)?.address;
  return typeof address === 'string' ? address : undefined;
}

interface UserOperationReceipt {
  success?: unknown;
  receipt?: { transactionHash?: unknown } | null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Configuration passed to the MoonPayTradeSwidgeProtocol constructor. */
export interface MoonPayTradeConfig {
  /** Required. The `x-api-key` credential for SwapsXYZ API. */
  apiKey: string;
  /**
   * Base URL for SwapsXYZ API requests.
   * @default https://api-v2.swaps.xyz
   */
  baseUrl?: string;
  /**
   * Maximum acceptable protocol fee in basis points of the input amount.
   * Overrides the per-call `config.maxProtocolFeeBps` when not set per call.
   */
  maxProtocolFeeBps?: number | bigint;
  /**
   * Maximum acceptable network fee in basis points of the input amount.
   * Overrides the per-call `config.maxNetworkFeeBps` when not set per call.
   */
  maxNetworkFeeBps?: number | bigint;
  /**
   * TTL for the token/chain list cache in milliseconds.
   * Set to 0 to disable caching.
   * @default 600000 (10 minutes)
   */
  cacheTtlMs?: number;
  /**
   * Per-request timeout in milliseconds for every SwapsXYZ call (covers reading the response body).
   * Set to 0 to disable.
   * @default 30000 (30 seconds)
   */
  timeoutMs?: number;
  /**
   * How long `swidge` waits, on ERC-4337 accounts, for the deposit user operation to be mined so it
   * can return the real transaction hash instead of the user-operation hash. On timeout the
   * user-operation hash is returned. Set to 0 to skip waiting.
   * @default 60000 (60 seconds)
   */
  userOperationTimeoutMs?: number;
}

/**
 * WDK Swidge protocol implementation for MoonPay Trade (SwapsXYZ API).
 *
 * Tokens are given as a plain contract address, with the chain supplied via `fromChain` (source)
 * and `toChain` (destination, defaults to the source chain). The `"<chainId>:<tokenAddress>"`
 * identifier form (e.g. `"1:0xdAC17F958D2ee523a2206206994597C13D831ec7"`) is also accepted as an
 * opt-in shorthand whose embedded chain takes precedence.
 *
 * @example
 * ```js
 * import MoonPayTradeSwidgeProtocol from '@moonpay/wdk-protocol-swidge-moonpay-trade';
 *
 * const protocol = new MoonPayTradeSwidgeProtocol(account, { apiKey: process.env.SWAPS_XYZ_KEY });
 *
 * // Plain address + chain (standard convention); toChain defaults to fromChain for a same-chain swap.
 * const options = {
 *   fromToken: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', // USDC
 *   toToken: '0x0000000000000000000000000000000000000000',   // native ETH
 *   fromChain: 8453, // Base
 *   fromTokenAmount: 10_000_000n,
 * };
 * const quote = await protocol.quoteSwidge(options);
 * const result = await protocol.swidge(options);
 * const status = await protocol.getSwidgeStatus(result.id);
 *
 * // Or the opt-in "<chainId>:<address>" form:
 * await protocol.quoteSwidge({ fromToken: '1:0x...', toToken: '10:0x...', fromTokenAmount: 1000000n });
 * ```
 */
export default class MoonPayTradeSwidgeProtocol extends SwidgeProtocol {
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #maxProtocolFeeBps: bigint | undefined;
  readonly #maxNetworkFeeBps: bigint | undefined;
  readonly #cacheTtlMs: number;
  readonly #timeoutMs: number;
  readonly #userOperationTimeoutMs: number;
  // Per-instance token/chain list caches (keyed by chainId / a fixed chains key). Concurrent
  // requests on a cold cache may double-fetch; add a mutex if that ever matters.
  readonly #tokenCache = new Map<number, { data: GetTokenListItem[]; exp: number }>();
  readonly #chainCache = new Map<string, { data: GetChainListItem[]; exp: number }>();

  /**
   * @param account - WDK wallet account. `swidge` (execution) requires a full, writable
   *   concrete account — one of `WalletAccountEvm`, `WalletAccountEvmErc4337`,
   *   `WalletAccountTron`, `WalletAccountTronGasfree`, `WalletAccountBtc`, `WalletAccountTon`,
   *   `WalletAccountSolana`, or `WalletAccountSolanaGasless`. Gasless deposits (ERC-4337
   *   sponsorship, Tron Gasfree, Solana Gasless) work automatically when the account is
   *   constructed with that capability. A read-only account or `undefined` enables
   *   quote/status/discovery only.
   * @param config - Provider configuration including the required SwapsXYZ API key.
   */
  constructor(account: SwidgeWritableAccount, config: MoonPayTradeConfig);
  constructor(account: SwidgeReadOnlyAccount | undefined, config: MoonPayTradeConfig);
  constructor(
    account: SwidgeWritableAccount | SwidgeReadOnlyAccount | undefined,
    config: MoonPayTradeConfig
  ) {
    // super() resolves to the no-account overload; we assign _account below
    // because the union type does not narrow to any single overload signature.
    super(undefined, {
      maxNetworkFeeBps: config.maxNetworkFeeBps,
      maxProtocolFeeBps: config.maxProtocolFeeBps,
    });
    this._account = account;
    this.#apiKey = config.apiKey;
    this.#baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, '');
    this.#maxProtocolFeeBps =
      config.maxProtocolFeeBps !== undefined ? BigInt(config.maxProtocolFeeBps) : undefined;
    this.#maxNetworkFeeBps =
      config.maxNetworkFeeBps !== undefined ? BigInt(config.maxNetworkFeeBps) : undefined;
    this.#cacheTtlMs = config.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.#timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#userOperationTimeoutMs =
      config.userOperationTimeoutMs ?? DEFAULT_USER_OPERATION_TIMEOUT_MS;
  }

  /** Clear this instance's token/chain caches. Useful in tests or to force a refresh. */
  clearCache(): void {
    this.#tokenCache.clear();
    this.#chainCache.clear();
  }

  /** fetch + parse JSON, aborting the whole exchange (including the body read) after `timeoutMs`. */
  async #request<T>(path: string, url: string, init: RequestInit): Promise<T> {
    const controller = new AbortController();
    const timer = this.#timeoutMs > 0 ? setTimeout(() => controller.abort(), this.#timeoutMs) : undefined;
    try {
      const res = await fetch(url, { ...init, signal: controller.signal });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new ProviderApiError(path, res.status, body);
      }
      return (await res.json()) as T;
    } catch (err) {
      if (controller.signal.aborted) throw new ProviderTimeoutError(path, this.#timeoutMs);
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  #get<T>(path: string, params: Record<string, string>): Promise<T> {
    // Concatenate rather than resolve: new URL('/api/...', base) would drop any path on baseUrl.
    const url = new URL(`${this.#baseUrl}${path}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return this.#request<T>(path, url.toString(), { headers: { 'x-api-key': this.#apiKey } });
  }

  #post<T>(path: string, body: unknown): Promise<T> {
    return this.#request<T>(path, `${this.#baseUrl}${path}`, {
      method: 'POST',
      headers: { 'x-api-key': this.#apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async #getTokenList(chainId: number): Promise<GetTokenListItem[]> {
    const entry = this.#tokenCache.get(chainId);
    if (entry && (this.#cacheTtlMs === 0 || entry.exp > Date.now())) return entry.data;
    const response = await this.#get<{ tokens: GetTokenListItem[] }>('/api/getTokenList', {
      chainId: String(chainId),
    });
    if (this.#cacheTtlMs > 0) {
      this.#tokenCache.set(chainId, { data: response.tokens, exp: Date.now() + this.#cacheTtlMs });
    }
    return response.tokens;
  }

  /**
   * Returns the decimals and native flag for a token on a given chain.
   * Falls back to the chain's standard decimals (see `standardDecimals`) / non-native if the token
   * is not found.
   */
  async #fetchTokenInfo(
    chainId: number,
    address: string
  ): Promise<{ decimals: number; isNative: boolean }> {
    const tokens = await this.#getTokenList(chainId);
    const normalizedAddress = address.toLowerCase();
    const token = tokens.find((t) => t.address.toLowerCase() === normalizedAddress);
    return { decimals: token?.decimals ?? standardDecimals(chainId), isNative: token?.isNative ?? false };
  }

  /**
   * Returns the decimal precision for a token on a given chain.
   * Falls back to the chain's standard decimals if the token is not found.
   */
  async #fetchTokenDecimals(chainId: number, address: string): Promise<number> {
    return (await this.#fetchTokenInfo(chainId, address)).decimals;
  }

  /**
   * Best-effort estimate of the gas to submit the deposit, via the account's `quote*` methods
   * (read-only accounts expose these too). The real deposit address is not known until postSwap,
   * so this quotes a transfer to the sender as a stand-in.
   */
  async #estimateDepositGas(
    account: NonNullable<MaybeWalletAccount>,
    srcChainId: number,
    srcToken: string,
    amount: bigint,
    accountConfig?: AccountConfig
  ): Promise<bigint> {
    const sender = await account.getAddress();
    const { isNative } = await this.#fetchTokenInfo(srcChainId, srcToken);
    const configurable = account as ConfigurableAccount;
    const quoted = isNative
      ? accountConfig
        ? await configurable.quoteSendTransaction({ to: sender, value: amount }, accountConfig)
        : await account.quoteSendTransaction({ to: sender, value: amount })
      : accountConfig
        ? await configurable.quoteTransfer(
            { token: srcToken, recipient: sender, amount },
            accountConfig
          )
        : await account.quoteTransfer({ token: srcToken, recipient: sender, amount });
    return BigInt(quoted.fee ?? 0n);
  }

  // ─── swidge/quoteSwidge phases ────────────────────────────────────────────────

  /** Resolve source/destination chain + token from the options (plain address or chainId:address). */
  #resolveRoute(options: MoonPayTradeSwidgeOptions): {
    srcChainId: number;
    srcToken: string;
    dstChainId: number;
    dstToken: string;
  } {
    const { chainId: srcChainId, address: srcToken } = resolveToken(
      options.fromToken,
      options.fromChain
    );
    const { chainId: dstChainId, address: dstToken } = resolveToken(
      options.toToken,
      options.toChain ?? srcChainId
    );
    return { srcChainId, srcToken, dstChainId, dstToken };
  }

  /**
   * POST /api/postQuote, then parse+validate every returned amount into base-unit bigints. Parsing
   * up front means a malformed decimal fails here, before any deposit is submitted.
   */
  async #requestQuote(params: {
    route: { srcChainId: number; srcToken: string; dstChainId: number; dstToken: string };
    decimalAmount: string;
    fromDecimals: number;
    toDecimals: number;
    senderAddress: string;
    recipient: string;
    slippage: number;
    refundAddress?: string;
  }): Promise<{ quoteId: string; amounts: ParsedQuoteAmounts }> {
    const { route, fromDecimals, toDecimals } = params;
    const quote = await this.#post<PostQuoteResponse>('/api/postQuote', {
      fromChainId: route.srcChainId,
      fromToken: route.srcToken,
      toChainId: route.dstChainId,
      toToken: route.dstToken,
      amount: params.decimalAmount,
      tradeMethod: 'float',
      slippage: params.slippage,
      senderAddress: params.senderAddress,
      receiverAddress: params.recipient,
      ...(params.refundAddress ? { refundAddress: params.refundAddress } : {}),
    });
    return {
      quoteId: quote.quoteId,
      amounts: {
        amount: parseDecimalFeeToBaseUnits(quote.amount, fromDecimals),
        amountTo: parseDecimalFeeToBaseUnits(quote.amountTo, toDecimals),
        applicationFee: parseDecimalFeeToBaseUnits(quote.applicationFee, fromDecimals),
        protocolFee: parseDecimalFeeToBaseUnits(quote.protocolFee, fromDecimals),
        bridgeFee: parseDecimalFeeToBaseUnits(quote.bridgeFee, fromDecimals),
      },
    };
  }

  /**
   * POST /api/postSwap to create the swap and obtain the deposit address. `slippage` is a fraction
   * (0.005 = 0.5%) like postQuote's, but postSwap takes integer basis points, so convert: sending
   * the fraction as-is reads as ~0 bps, which Flashnet rejects (minimum 10 bps).
   */
  async #createSwap(params: {
    quoteId: string;
    senderAddress: string;
    recipient: string;
    slippage: number;
    refundAddress?: string;
  }): Promise<PostSwapResponse> {
    return this.#post<PostSwapResponse>('/api/postSwap', {
      quoteId: params.quoteId,
      senderAddress: params.senderAddress,
      receiverAddress: params.recipient,
      ...(params.refundAddress ? { refundAddress: params.refundAddress } : {}),
      slippage: Math.round(params.slippage * 10000),
    });
  }

  /** Reject if the quoted fees exceed the configured per-call or constructor bps limits. */
  #assertFeeLimits(
    amounts: ParsedQuoteAmounts,
    inputAmount: bigint,
    config?: SwidgeProtocolConfig
  ): void {
    const maxProtocolBps =
      config?.maxProtocolFeeBps !== undefined
        ? BigInt(config.maxProtocolFeeBps)
        : this.#maxProtocolFeeBps;
    const maxNetworkBps =
      config?.maxNetworkFeeBps !== undefined
        ? BigInt(config.maxNetworkFeeBps)
        : this.#maxNetworkFeeBps;
    if (maxProtocolBps === undefined && maxNetworkBps === undefined) return;

    const bps = (fee: bigint) => (fee * 10000n) / inputAmount;
    if (maxProtocolBps !== undefined) {
      const actual = bps(amounts.applicationFee);
      if (actual > maxProtocolBps) throw new FeeLimitExceededError('protocol', actual, maxProtocolBps);
    }
    if (maxNetworkBps !== undefined) {
      const actual = bps(amounts.bridgeFee);
      if (actual > maxNetworkBps) throw new FeeLimitExceededError('network', actual, maxNetworkBps);
    }
  }

  /** Reject if the quote's guaranteed output (expected minus slippage) is below `minAmountOut`. */
  #assertMinAmountOut(
    amounts: ParsedQuoteAmounts,
    minAmountOut: bigint | number | undefined,
    slippage: number
  ): void {
    if (minAmountOut === undefined) return;
    const slippageBps = BigInt(Math.round(slippage * 10000));
    const guaranteedOut = amounts.amountTo - (amounts.amountTo * slippageBps) / 10000n;
    if (guaranteedOut < BigInt(minAmountOut)) {
      throw new MinAmountOutNotMetError(BigInt(minAmountOut), guaranteedOut);
    }
  }

  /**
   * Reject before the swap is created when the account cannot cover the source amount, so an
   * underfunded deposit does not allocate a swap first. Best-effort: if the balance cannot be read the
   * check is skipped and the deposit fails later as it did before. Gas is not included.
   */
  async #assertSufficientBalance(
    account: IWalletAccount,
    srcToken: string,
    isNative: boolean,
    amount: bigint
  ): Promise<void> {
    let balance: bigint;
    try {
      balance = BigInt(isNative ? await account.getBalance() : await account.getTokenBalance(srcToken));
    } catch (err) {
      console.warn(
        `[wdk-protocol-swidge-moonpay-trade] balance check failed for ${srcToken}; skipping it:`,
        err
      );
      return;
    }
    if (balance < amount) throw new InsufficientBalanceError(srcToken, amount, balance);
  }

  /**
   * ERC-4337 accounts return the user-operation hash. Wait (up to `userOperationTimeoutMs`) for the
   * operation to be mined and return the real transaction hash. Never throws once funds have moved
   * except for a mined-but-reverted operation: any lookup problem or timeout falls back to the
   * user-operation hash.
   */
  async #resolveTransactionHash(
    account: IWalletAccount,
    kind: AccountKind | null,
    userOpHash: string,
    swapId: string
  ): Promise<string> {
    if (kind !== 'evm-4337' || this.#userOperationTimeoutMs <= 0) return userOpHash;
    const getReceipt = (
      account as { getUserOperationReceipt?: (hash: string) => Promise<UserOperationReceipt | null> }
    ).getUserOperationReceipt;
    if (typeof getReceipt !== 'function') return userOpHash;

    const deadline = Date.now() + this.#userOperationTimeoutMs;
    while (true) {
      let result: UserOperationReceipt | null = null;
      try {
        result = await getReceipt.call(account, userOpHash);
      } catch {
        // A failed lookup is treated as "not mined yet" and retried until the deadline.
      }
      if (result) {
        const txHash = result.receipt?.transactionHash;
        const transactionHash = typeof txHash === 'string' ? txHash : undefined;
        if (result.success === false) throw new DepositFailedError(swapId, userOpHash, transactionHash);
        if (transactionHash) return transactionHash;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await sleep(Math.min(USER_OPERATION_POLL_MS, remaining));
    }
    console.warn(
      `[wdk-protocol-swidge-moonpay-trade] user operation ${userOpHash} not mined within ${this.#userOperationTimeoutMs}ms; returning its hash instead of the transaction hash`
    );
    return userOpHash;
  }

  /**
   * Submit the source-token deposit to the deposit address using the account's own primitives, and
   * return the on-chain hash plus the gas the account paid. Native coins go via `sendTransaction`
   * ({ to, value }; TON carries the memo in `body`); tokens via `transfer`. `transfer` cannot carry
   * a memo, so a memo-requiring token deposit is refused.
   */
  async #submitDeposit(params: {
    account: IWalletAccount;
    kind: AccountKind | null;
    srcToken: string;
    isNative: boolean;
    amount: bigint;
    deposit: PostSwapResponse;
    accountConfig?: AccountConfig;
  }): Promise<{ hash: string; fee: bigint }> {
    const { account, kind, srcToken, isNative, amount, deposit, accountConfig } = params;
    const configurable = account as ConfigurableAccount;
    const memo = deposit.depositAddressMemo;

    if (isNative) {
      if (memo && kind !== 'ton') throw new UnsupportedDepositError(deposit.depositAddress);
      // A single tx works for every account, including ERC-4337 (wrapped in a user operation).
      const tx = {
        to: deposit.depositAddress,
        value: amount,
        ...(kind === 'ton' && memo ? { body: memo } : {}),
      };
      const { hash, fee } = accountConfig
        ? await configurable.sendTransaction(tx, accountConfig)
        : await account.sendTransaction(tx);
      return { hash, fee: BigInt(fee ?? 0n) };
    }

    if (memo) throw new UnsupportedDepositError(deposit.depositAddress);
    const transferOptions = { token: srcToken, recipient: deposit.depositAddress, amount };
    const { hash, fee } = accountConfig
      ? await configurable.transfer(transferOptions, accountConfig)
      : await account.transfer(transferOptions);
    return { hash, fee: BigInt(fee ?? 0n) };
  }

  /**
   * Best-effort: append the estimated deposit-submission gas to the quote's fees when an account is
   * bound. Must not break quoting; a failure is warned and the fee omitted.
   */
  async #appendGasEstimate(
    quote: SwidgeQuote,
    srcChainId: number,
    srcToken: string,
    tokenLabel: string,
    accountConfig?: AccountConfig
  ): Promise<void> {
    if (!this._account) return;
    try {
      const gas = await this.#estimateDepositGas(
        this._account,
        srcChainId,
        srcToken,
        quote.fromTokenAmount,
        accountConfig
      );
      const gasFee = nativeGasFee(
        srcChainId,
        gas,
        paymasterGasToken(accountKind(this._account), accountConfig)
      );
      if (gasFee) quote.fees.push(gasFee);
    } catch (err) {
      console.warn(
        `[wdk-protocol-swidge-moonpay-trade] deposit gas estimate failed for ${tokenLabel}; quote omits it:`,
        err
      );
    }
  }

  /**
   * Returns a non-binding quote for a swap or bridge operation.
   *
   * Can be called without a wallet account.
   *
   * @param options - Source/destination tokens, amount, and optional routing hints.
   * @param config - Optional; only `accountConfig` is used, for the deposit gas estimate.
   * @returns Quote including `fromTokenAmount`, `toTokenAmount`, `toTokenAmountMin`, and
   *   a non-empty `fees` array.
   * @throws {InvalidTokenIdError} If a `"<chainId>:<address>"` token is malformed.
   * @throws {MissingChainError} If a plain-address token has no resolvable chain (fromChain/toChain).
   * @throws {ProviderApiError} If the SwapsXYZ API request fails.
   */
  override async quoteSwidge(
    options: MoonPayTradeSwidgeOptions,
    config?: MoonPaySwidgeConfig
  ): Promise<SwidgeQuote> {
    const route = this.#resolveRoute(options);
    const exactIn = options.fromTokenAmount !== undefined;

    const response = await this.#get<GetQuoteResponse>('/api/getQuote', {
      srcToken: route.srcToken,
      srcChainId: String(route.srcChainId),
      dstToken: route.dstToken,
      dstChainId: String(route.dstChainId),
      amount: String(exactIn ? options.fromTokenAmount : options.toTokenAmount),
      swapDirection: exactIn ? 'exact-amount-in' : 'exact-amount-out',
    });

    const quote = toSwidgeQuote(response);
    await this.#appendGasEstimate(
      quote,
      route.srcChainId,
      route.srcToken,
      options.fromToken,
      config?.accountConfig
    );
    return quote;
  }

  /**
   * Executes a swap or bridge operation using the deposit-address flow.
   *
   * Internally calls POST /api/postQuote (expects decimal amounts) then POST /api/postSwap,
   * then submits the source-token deposit to the returned `depositAddress` using the concrete
   * account's own primitives: `sendTransaction` for a native source coin (with the memo in TON's
   * `body`, and the user-operation batch form for ERC-4337), `transfer` for a token. Gasless
   * accounts sponsor/relay the deposit automatically. Token decimals are fetched from
   * GET /api/getTokenList and cached to convert WDK base-unit amounts ↔ postQuote's decimals.
   *
   * @param options - Same shape as `quoteSwidge`. No quote object is accepted.
   * @param config - Optional per-call fee overrides, and `accountConfig` forwarded to the account's
   *   `transfer` / `sendTransaction` (e.g. `{ paymasterToken: { address } }` on ERC-4337).
   * @returns Execution result including `id` (swapId) for `getSwidgeStatus` and `hash` (the on-chain
   *   source-deposit transaction hash; on ERC-4337 accounts the transaction hash once the user
   *   operation is mined, or the user-operation hash if that takes longer than
   *   `userOperationTimeoutMs`).
   * @throws {AccountRequiredError} If no account or a read-only account was given at construction.
   * @throws {InsufficientBalanceError} If the account cannot cover the source amount.
   * @throws {DepositFailedError} If an ERC-4337 deposit user operation was mined but reverted.
   * @throws {FeeLimitExceededError} If a fee guard is exceeded.
   * @throws {UnsupportedDepositError} If the deposit address requires a memo/tag we cannot send.
   * @throws {InvalidTokenIdError} If a `"<chainId>:<address>"` token is malformed.
   * @throws {MissingChainError} If a plain-address token has no resolvable chain (fromChain/toChain).
   * @throws {ProviderApiError} If a SwapsXYZ API request fails.
   */
  override async swidge(
    options: MoonPayTradeSwidgeOptions,
    config?: MoonPaySwidgeConfig
  ): Promise<SwidgeResult> {
    // Require a writable concrete account (read-only/absent/unrecognised is rejected). The typed
    // guard narrows `this._account` to the primitives the deposit is submitted with.
    if (!isWritableAccount(this._account)) {
      throw new AccountRequiredError();
    }
    const account = this._account;
    const kind = accountKind(account);

    const route = this.#resolveRoute(options);
    const exactIn = options.fromTokenAmount !== undefined;
    // exactIn narrows which field is defined — fallback to 0n satisfies the type but is unreachable.
    const rawAmount = exactIn ? (options.fromTokenAmount ?? 0n) : (options.toTokenAmount ?? 0n);
    const slippage = options.slippage ?? DEFAULT_SLIPPAGE;

    const senderAddress = await account.getAddress();
    // Default recipient to sender — postQuote requires receiverAddress for readyToSwap=true.
    const recipient = options.recipient ?? senderAddress;

    // Source needs the native flag to choose the deposit primitive; destination only needs decimals.
    const [fromInfo, toDecimals] = await Promise.all([
      this.#fetchTokenInfo(route.srcChainId, route.srcToken),
      this.#fetchTokenDecimals(route.dstChainId, route.dstToken),
    ]);
    const fromDecimals = fromInfo.decimals;
    // postQuote expects a human-readable decimal amount (e.g. "1.5"), not a base-unit bigint.
    const decimalAmount = formatBaseUnitsToDecimal(BigInt(rawAmount), exactIn ? fromDecimals : toDecimals);

    // 1. Quote: fetch and parse/validate every amount up front, before any funds move.
    const { quoteId, amounts } = await this.#requestQuote({
      route,
      decimalAmount,
      fromDecimals,
      toDecimals,
      senderAddress,
      recipient,
      slippage,
      refundAddress: options.refundAddress,
    });

    // 2. Validate the quote against the caller's limits, all before the swap is created.
    this.#assertFeeLimits(amounts, exactIn ? BigInt(rawAmount) : amounts.amount, config);
    this.#assertMinAmountOut(amounts, options.minAmountOut, slippage);
    // Exact-in: never transfer more than the user authorised, even if the API inflates the amount.
    // (Exact-out has no user-supplied source amount to bound against — the API computes the input.)
    if (exactIn && amounts.amount > BigInt(rawAmount)) {
      throw new UnauthorizedDepositAmountError(BigInt(rawAmount), amounts.amount);
    }

    // Fail before allocating a swap if the account cannot cover the deposit.
    await this.#assertSufficientBalance(account, route.srcToken, fromInfo.isNative, amounts.amount);

    // 3. Create the swap (deposit address), submit the deposit, and assemble the result.
    const swap = await this.#createSwap({
      quoteId,
      senderAddress,
      recipient,
      slippage,
      refundAddress: options.refundAddress,
    });
    // postSwap re-prices the fees (e.g. alt-vm routes quote bridgeFee 0, then report the real one),
    // so report those. Parsed before the deposit so a malformed value cannot throw after funds move.
    const settled: ParsedQuoteAmounts = {
      ...amounts,
      applicationFee: parseDecimalFeeToBaseUnits(swap.applicationFee, fromDecimals),
      protocolFee: parseDecimalFeeToBaseUnits(swap.protocolFee, fromDecimals),
      bridgeFee: parseDecimalFeeToBaseUnits(swap.bridgeFee, fromDecimals),
    };
    // The fee guards ran on the quote; postSwap can report higher fees, so enforce them again before
    // any funds move. The swap is already created at this point and simply expires unfunded.
    this.#assertFeeLimits(settled, exactIn ? BigInt(rawAmount) : amounts.amount, config);
    const { hash: submittedHash, fee } = await this.#submitDeposit({
      account,
      kind,
      srcToken: route.srcToken,
      isNative: fromInfo.isNative,
      amount: amounts.amount,
      deposit: swap,
      accountConfig: config?.accountConfig,
    });
    const hash = await this.#resolveTransactionHash(account, kind, submittedHash, swap.swapId);
    return toSwidgeResult(
      swap,
      route.srcChainId,
      route.srcToken,
      settled,
      hash,
      fee,
      paymasterGasToken(kind, config?.accountConfig)
    );
  }

  /**
   * Returns the current status of an in-flight swap or bridge.
   *
   * Poll until the returned `status` is terminal:
   * `completed`, `failed`, `refunded`, `cancelled`, `expired`, or `partial`.
   *
   * @param id - The `id` returned by `swidge`.
   * @param _options - Optional chain hints (currently unused).
   * @returns Current status and any associated on-chain transaction hashes.
   * @throws {UnknownStatusError} If the provider returns an unrecognised status.
   * @throws {ProviderApiError} If the SwapsXYZ API request fails or the id is not found.
   */
  override async getSwidgeStatus(
    id: string,
    _options?: SwidgeStatusOptions
  ): Promise<SwidgeStatusResult> {
    if (!id) throw new Error('getSwidgeStatus: id is required');
    const response = await this.#get<GetStatusResponse>('/api/getStatus', { txId: id });
    return toSwidgeStatusResult(response);
  }

  /**
   * Returns the chains supported by MoonPay Trade for swidge operations.
   *
   * Calls GET /api/getChainList for the chain list. Native token symbols are
   * derived from the token list API (isNative entries) so they stay accurate
   * as new chains are added. If any chain's token list is not yet cached a
   * single GET /api/getTokenList (all chains) is made and cached.
   * Results are cached with TTL (default 10 min).
   *
   * @throws {ProviderApiError} If any API request fails.
   */
  override async getSupportedChains(): Promise<SwidgeSupportedChain[]> {
    const chainKey = 'chains';
    const chainEntry = this.#chainCache.get(chainKey);
    const chains =
      chainEntry && (this.#cacheTtlMs === 0 || chainEntry.exp > Date.now())
        ? chainEntry.data
        : await this.#get<GetChainListItem[]>('/api/getChainList', {}).then((data) => {
            if (this.#cacheTtlMs > 0) {
              this.#chainCache.set(chainKey, { data, exp: Date.now() + this.#cacheTtlMs });
            }
            return data;
          });

    // Populate per-chain token cache if any chain is missing — one bulk fetch.
    const now = Date.now();
    const needsFetch = chains.some((c) => {
      const e = this.#tokenCache.get(c.chainId);
      return !e || (this.#cacheTtlMs > 0 && e.exp <= now);
    });

    if (needsFetch) {
      const allTokens = await this.#get<GetAllTokensResponse>('/api/getTokenList', {});
      const exp = now + this.#cacheTtlMs;
      for (const [chainIdStr, { tokens }] of Object.entries(allTokens)) {
        if (this.#cacheTtlMs > 0) {
          this.#tokenCache.set(Number(chainIdStr), { data: tokens, exp });
        }
      }
    }

    return chains.map((chain) => {
      const tokens = this.#tokenCache.get(chain.chainId)?.data ?? [];
      const nativeSymbol = tokens.find((t) => t.isNative)?.symbol ?? '';
      return toSwidgeSupportedChain(chain, nativeSymbol);
    });
  }

  /**
   * Returns the tokens supported by MoonPay Trade for swidge operations.
   *
   * When `options.fromChain` is provided, fetches only that chain's tokens.
   * Otherwise fetches all chains in a single request.
   * Results are cached with TTL (default 10 min).
   *
   * @param options - Optional `fromChain` filter (other fields are not used by this provider).
   * @throws {ProviderApiError} If the getTokenList request fails.
   */
  override async getSupportedTokens(options?: {
    fromChain?: string | number;
    fromToken?: string;
    toChain?: string | number;
  }): Promise<SwidgeSupportedToken[]> {
    if (options?.fromChain !== undefined) {
      const chainId = Number(options.fromChain);
      const tokens = await this.#getTokenList(chainId);
      return tokens.flatMap((token) => {
        const mapped = toSwidgeSupportedToken(token, chainId);
        return mapped ? [mapped] : [];
      });
    }

    // No filter: fetch all chains at once. This populates the per-chain token cache as a side
    // effect so subsequent #fetchTokenDecimals calls are cache hits. There is no aggregate "all
    // chains" cache entry: discovery is not a hot path, so the per-chain TTL is sufficient.
    const allTokens = await this.#get<GetAllTokensResponse>('/api/getTokenList', {});
    const exp = Date.now() + this.#cacheTtlMs;
    const result: SwidgeSupportedToken[] = [];
    for (const [chainIdStr, { tokens }] of Object.entries(allTokens)) {
      const chainId = Number(chainIdStr);
      if (this.#cacheTtlMs > 0) {
        this.#tokenCache.set(chainId, { data: tokens, exp });
      }
      for (const token of tokens) {
        const mapped = toSwidgeSupportedToken(token, chainId);
        if (mapped) result.push(mapped);
      }
    }
    return result;
  }
}
