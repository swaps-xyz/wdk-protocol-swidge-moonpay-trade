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

import { accountKind, isWritableAccount, type MaybeWalletAccount } from './account-kind.js';
import {
  AccountRequiredError,
  FeeLimitExceededError,
  MinAmountOutNotMetError,
  ProviderApiError,
  UnauthorizedDepositAmountError,
  UnsupportedDepositError,
} from './errors.js';
import {
  type GetAllTokensResponse,
  type GetChainListItem,
  type GetQuoteResponse,
  type GetStatusResponse,
  type GetTokenListItem,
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
const DEFAULT_DECIMALS = 18; // fallback for unknown tokens
const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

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
}

/**
 * WDK Swidge protocol implementation for MoonPay Trade (SwapsXYZ API).
 *
 * Token identifiers use the format `"<chainId>:<tokenAddress>"`,
 * e.g. `"1:0xdAC17F958D2ee523a2206206994597C13D831ec7"` for USDT on Ethereum.
 *
 * @example
 * ```js
 * import MoonPayTradeSwidgeProtocol from '@moonpay/wdk-protocol-swidge-moonpay-trade';
 *
 * const protocol = new MoonPayTradeSwidgeProtocol(account, { apiKey: process.env.SWAPS_XYZ_KEY });
 * const quote = await protocol.quoteSwidge({ fromToken: '1:0x...', toToken: '10:0x...', fromTokenAmount: 1000000n });
 * const result = await protocol.swidge({ fromToken: '1:0x...', toToken: '10:0x...', fromTokenAmount: 1000000n });
 * const status = await protocol.getSwidgeStatus(result.id);
 * ```
 */
export default class MoonPayTradeSwidgeProtocol extends SwidgeProtocol {
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #maxProtocolFeeBps: bigint | undefined;
  readonly #maxNetworkFeeBps: bigint | undefined;
  readonly #cacheTtlMs: number;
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
  }

  /** Clear this instance's token/chain caches. Useful in tests or to force a refresh. */
  clearCache(): void {
    this.#tokenCache.clear();
    this.#chainCache.clear();
  }

  async #get<T>(path: string, params: Record<string, string>): Promise<T> {
    const url = new URL(path, this.#baseUrl);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const res = await fetch(url.toString(), {
      headers: { 'x-api-key': this.#apiKey },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new ProviderApiError(path, res.status, body);
    }
    return res.json() as Promise<T>;
  }

  async #post<T>(path: string, body: unknown): Promise<T> {
    const res = await fetch(`${this.#baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'x-api-key': this.#apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new ProviderApiError(path, res.status, text);
    }
    return res.json() as Promise<T>;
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
   * Falls back to 18 decimals / non-native if the token is not found.
   */
  async #fetchTokenInfo(
    chainId: number,
    address: string
  ): Promise<{ decimals: number; isNative: boolean }> {
    const tokens = await this.#getTokenList(chainId);
    const normalizedAddress = address.toLowerCase();
    const token = tokens.find((t) => t.address.toLowerCase() === normalizedAddress);
    return { decimals: token?.decimals ?? DEFAULT_DECIMALS, isNative: token?.isNative ?? false };
  }

  /**
   * Returns the decimal precision for a token on a given chain.
   * Falls back to 18 decimals if the token is not found.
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
    amount: bigint
  ): Promise<bigint> {
    const sender = await account.getAddress();
    const { isNative } = await this.#fetchTokenInfo(srcChainId, srcToken);
    const quoted = isNative
      ? await account.quoteSendTransaction({ to: sender, value: amount })
      : await account.quoteTransfer({ token: srcToken, recipient: sender, amount });
    return BigInt(quoted.fee ?? 0n);
  }

  /**
   * Returns a non-binding quote for a swap or bridge operation.
   *
   * Can be called without a wallet account.
   *
   * @param options - Source/destination tokens, amount, and optional routing hints.
   * @returns Quote including `fromTokenAmount`, `toTokenAmount`, `toTokenAmountMin`, and
   *   a non-empty `fees` array.
   * @throws {InvalidTokenIdError} If `fromToken` or `toToken` is not in `"<chainId>:<address>"` format.
   * @throws {ProviderApiError} If the SwapsXYZ API request fails.
   */
  override async quoteSwidge(options: MoonPayTradeSwidgeOptions): Promise<SwidgeQuote> {
    const { chainId: srcChainId, address: srcToken } = resolveToken(options.fromToken, options.fromChain);
    const { chainId: dstChainId, address: dstToken } = resolveToken(
      options.toToken,
      options.toChain ?? srcChainId
    );

    const exactIn = options.fromTokenAmount !== undefined;
    const amount = String(exactIn ? options.fromTokenAmount : options.toTokenAmount);
    const swapDirection = exactIn ? 'exact-amount-in' : 'exact-amount-out';

    const response = await this.#get<GetQuoteResponse>('/api/getQuote', {
      srcToken,
      srcChainId: String(srcChainId),
      dstToken,
      dstChainId: String(dstChainId),
      amount,
      swapDirection,
    });

    const quote = toSwidgeQuote(response);

    // Best-effort: include the deposit submission gas (not covered by the provider fees) when an
    // account is bound to estimate it. The estimate must not break quoting, but a failure is
    // surfaced via a warning rather than swallowed silently, and the fee is simply omitted.
    if (this._account) {
      try {
        const gas = await this.#estimateDepositGas(
          this._account,
          srcChainId,
          srcToken,
          quote.fromTokenAmount
        );
        const gasFee = nativeGasFee(srcChainId, gas);
        if (gasFee) quote.fees.push(gasFee);
      } catch (err) {
        console.warn(
          `[wdk-protocol-swidge-moonpay-trade] deposit gas estimate failed for ${options.fromToken}; quote omits it:`,
          err
        );
      }
    }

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
   * @param config - Optional per-call fee overrides.
   * @returns Execution result including `id` (swapId) for `getSwidgeStatus` and `hash`
   *   (the on-chain source-deposit transaction hash).
   * @throws {AccountRequiredError} If no account or a read-only account was given at construction.
   * @throws {FeeLimitExceededError} If a fee guard is exceeded.
   * @throws {UnsupportedDepositError} If the deposit address requires a memo/tag we cannot send.
   * @throws {InvalidTokenIdError} If `fromToken` or `toToken` is not in `"<chainId>:<address>"` format.
   * @throws {ProviderApiError} If a SwapsXYZ API request fails.
   */
  override async swidge(
    options: MoonPayTradeSwidgeOptions,
    config?: SwidgeProtocolConfig
  ): Promise<SwidgeResult> {
    // Require a writable concrete account; read-only/absent/unrecognised is rejected. The typed
    // guard narrows `this._account` to the primitives swidge submits with (no cast, no unknown).
    if (!isWritableAccount(this._account)) {
      throw new AccountRequiredError();
    }
    const account = this._account;
    const kind = accountKind(account);

    const { chainId: srcChainId, address: srcToken } = resolveToken(options.fromToken, options.fromChain);
    const { chainId: dstChainId, address: dstToken } = resolveToken(
      options.toToken,
      options.toChain ?? srcChainId
    );

    const senderAddress = await account.getAddress();
    // Default recipient to sender — postQuote requires receiverAddress for readyToSwap=true.
    const recipient = options.recipient ?? senderAddress;

    // Fetch token info in parallel (cached after first call). Source needs the native flag to
    // pick the deposit primitive; destination only needs decimals.
    const [fromInfo, toDecimals] = await Promise.all([
      this.#fetchTokenInfo(srcChainId, srcToken),
      this.#fetchTokenDecimals(dstChainId, dstToken),
    ]);
    const fromDecimals = fromInfo.decimals;

    // postQuote expects human-readable decimal amounts (e.g. "1.5"), not base-unit bigints.
    const exactIn = options.fromTokenAmount !== undefined;
    // exactIn narrows which field is defined — fallback to 0n satisfies the type but is unreachable.
    const rawAmount = exactIn ? (options.fromTokenAmount ?? 0n) : (options.toTokenAmount ?? 0n);
    const decimalAmount = formatBaseUnitsToDecimal(
      BigInt(rawAmount),
      exactIn ? fromDecimals : toDecimals
    );

    // Step 1: get quote + quoteId
    const quote = await this.#post<PostQuoteResponse>('/api/postQuote', {
      fromChainId: srcChainId,
      fromToken: srcToken,
      toChainId: dstChainId,
      toToken: dstToken,
      amount: decimalAmount,
      tradeMethod: 'float',
      slippage: options.slippage ?? DEFAULT_SLIPPAGE,
      senderAddress,
      receiverAddress: recipient,
      ...(options.refundAddress ? { refundAddress: options.refundAddress } : {}),
    });

    // Parse and validate every amount from the quote up front — before submitting the deposit — so
    // a malformed decimal string throws here rather than after funds have already moved.
    const amounts = {
      amount: parseDecimalFeeToBaseUnits(quote.amount, fromDecimals),
      amountTo: parseDecimalFeeToBaseUnits(quote.amountTo, toDecimals),
      applicationFee: parseDecimalFeeToBaseUnits(quote.applicationFee, fromDecimals),
      protocolFee: parseDecimalFeeToBaseUnits(quote.protocolFee, fromDecimals),
      bridgeFee: parseDecimalFeeToBaseUnits(quote.bridgeFee, fromDecimals),
    };

    // Fee guards — per-call config takes precedence over constructor config.
    const maxProtocolBps =
      config?.maxProtocolFeeBps !== undefined
        ? BigInt(config.maxProtocolFeeBps)
        : this.#maxProtocolFeeBps;
    const maxNetworkBps =
      config?.maxNetworkFeeBps !== undefined
        ? BigInt(config.maxNetworkFeeBps)
        : this.#maxNetworkFeeBps;

    if (maxProtocolBps !== undefined || maxNetworkBps !== undefined) {
      // Exact-in: use rawAmount directly — user-controlled, not subject to API tampering.
      // Exact-out: use amounts.amount — API-computed source input, no user-supplied alternative.
      const inputBigInt = exactIn ? BigInt(rawAmount) : amounts.amount;
      const bps = (fee: bigint) => (fee * 10000n) / inputBigInt;

      if (maxProtocolBps !== undefined) {
        const actual = bps(amounts.applicationFee);
        if (actual > maxProtocolBps)
          throw new FeeLimitExceededError('protocol', actual, maxProtocolBps);
      }
      if (maxNetworkBps !== undefined) {
        const actual = bps(amounts.bridgeFee);
        if (actual > maxNetworkBps)
          throw new FeeLimitExceededError('network', actual, maxNetworkBps);
      }
    }

    // minAmountOut guard: reject if the fresh quote's guaranteed output (expected out minus
    // slippage) falls below the caller's floor. Protects quote-then-swidge flows from adverse
    // rate moves between the two calls.
    if (options.minAmountOut !== undefined) {
      const slippage = options.slippage ?? DEFAULT_SLIPPAGE;
      const slippageBps = BigInt(Math.round(slippage * 10000));
      const guaranteedOut = amounts.amountTo - (amounts.amountTo * slippageBps) / 10000n;
      if (guaranteedOut < BigInt(options.minAmountOut)) {
        throw new MinAmountOutNotMetError(BigInt(options.minAmountOut), guaranteedOut);
      }
    }

    // Step 2: create the swap
    const swap = await this.#post<PostSwapResponse>('/api/postSwap', {
      quoteId: quote.quoteId,
      senderAddress,
      receiverAddress: recipient,
      ...(options.refundAddress ? { refundAddress: options.refundAddress } : {}),
      slippage: options.slippage ?? DEFAULT_SLIPPAGE,
    });

    // Step 3: submit the source-token deposit to the provider's deposit address using the
    // account's own primitives. Gasless (ERC-4337 sponsorship, Tron Gasfree, Solana Gasless)
    // is applied automatically by the account per how the consumer constructed it. The source
    // amount equals quote.amount (what toSwidgeResult reports as fromTokenAmount), so the
    // result and the on-chain transfer stay consistent.
    const sourceAmount = amounts.amount;
    // Trust boundary: in exact-in the user authorised `rawAmount`. `amounts.amount` is API-returned;
    // never transfer more than the user authorised, even if the API inflates it. (Exact-out has no
    // user-supplied source amount to bound against — the API computes the input by design.)
    if (exactIn && sourceAmount > BigInt(rawAmount)) {
      throw new UnauthorizedDepositAmountError(BigInt(rawAmount), sourceAmount);
    }
    const memo = swap.depositAddressMemo;
    let sourceTxHash: string;
    // Gas the account paid to submit the deposit. Native token of the source chain (EOA);
    // gasless accounts (ERC-4337 / Tron Gasfree / Solana Gasless) typically report 0.
    let depositGas = 0n;

    if (fromInfo.isNative) {
      // Native coin → value transfer. Every VM's native tx is { to, value }; only TON carries a
      // deposit memo (in `body`). A single tx works for every account, including ERC-4337 (it
      // wraps the one call in a user operation), so no batch/array form is needed for one deposit.
      if (memo && kind !== 'ton') {
        throw new UnsupportedDepositError(swap.depositAddress);
      }
      const nativeTx = {
        to: swap.depositAddress,
        value: sourceAmount,
        ...(kind === 'ton' && memo ? { body: memo } : {}),
      };
      const result = await account.sendTransaction(nativeTx);
      sourceTxHash = result.hash;
      depositGas = BigInt(result.fee ?? 0n);
    } else {
      // Token (ERC-20/TRC-20/SPL/Jetton) → token transfer. transfer() has no memo field, so a
      // token deposit that requires a memo/tag cannot be fulfilled safely — refuse instead.
      if (memo) {
        throw new UnsupportedDepositError(swap.depositAddress);
      }
      const result = await account.transfer({
        token: srcToken,
        recipient: swap.depositAddress,
        amount: sourceAmount,
      });
      sourceTxHash = result.hash;
      depositGas = BigInt(result.fee ?? 0n);
    }

    return toSwidgeResult(swap, srcChainId, srcToken, amounts, sourceTxHash, depositGas);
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
