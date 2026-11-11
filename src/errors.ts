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

/** Thrown when swidge() is called without a full (signing-capable) wallet account. */
export class AccountRequiredError extends Error {
  override readonly name = 'AccountRequiredError';
  constructor() {
    super('swidge requires a full wallet account — pass an IWalletAccount at construction');
  }
}

/**
 * Thrown when the deposit address requires a memo/tag that cannot be conveyed via the
 * wallet account's transfer(), so sending would risk losing funds. Guards non-EVM /
 * memo-based deposit flows that this module does not yet support.
 */
export class UnsupportedDepositError extends Error {
  override readonly name = 'UnsupportedDepositError';
  constructor(public readonly depositAddress: string) {
    super(
      `Deposit to ${depositAddress} requires a memo/tag, which is not supported by this module`
    );
  }
}

/**
 * Thrown when the API-returned source amount to deposit exceeds the amount the user authorised
 * (exact-in). Guards against a tampered/MITM API inflating the transfer beyond user intent.
 */
export class UnauthorizedDepositAmountError extends Error {
  override readonly name = 'UnauthorizedDepositAmountError';
  constructor(
    public readonly authorized: bigint,
    public readonly actual: bigint
  ) {
    super(
      `Deposit amount ${actual} exceeds the user-authorised amount ${authorized}; refusing to transfer`
    );
  }
}

/**
 * Thrown when the freshly fetched quote's guaranteed output is below the caller's
 * `minAmountOut`. Guards quote-then-swidge flows where the rate moved between the two calls.
 */
export class MinAmountOutNotMetError extends Error {
  override readonly name = 'MinAmountOutNotMetError';
  constructor(
    public readonly minAmountOut: bigint,
    public readonly guaranteedAmountOut: bigint
  ) {
    super(
      `Quote's guaranteed output ${guaranteedAmountOut} is below the requested minimum ${minAmountOut}`
    );
  }
}

/** Thrown when a fee guard (maxProtocolFeeBps or maxNetworkFeeBps) is exceeded. */
export class FeeLimitExceededError extends Error {
  override readonly name = 'FeeLimitExceededError';
  constructor(
    public readonly feeType: 'protocol' | 'network',
    public readonly actualBps: bigint,
    public readonly limitBps: bigint
  ) {
    super(`${feeType} fee ${actualBps}bps exceeds configured maximum ${limitBps}bps`);
  }
}

/** Thrown when the provider returns a status value that cannot be mapped to SwidgeStatus. */
export class UnknownStatusError extends Error {
  override readonly name = 'UnknownStatusError';
  constructor(public readonly rawStatus: string) {
    super(`Unknown swap status: "${rawStatus}"`);
  }
}

/**
 * Thrown when a token given in the `"<chainId>:<address>"` identifier form is malformed (bad or
 * missing chain id). Plain addresses do not use this form — see {@link MissingChainError}.
 */
export class InvalidTokenIdError extends Error {
  override readonly name = 'InvalidTokenIdError';
  constructor(public readonly tokenId: string) {
    super(`Invalid SwapsXYZ token identifier: "${tokenId}" (expected "<chainId>:<address>")`);
  }
}

/**
 * Thrown when a token is given as a plain contract address but no chain can be determined for it
 * (no `fromChain`/`toChain` supplied, or an invalid one). Provide the chain, or use the opt-in
 * `"<chainId>:<address>"` identifier form.
 */
export class MissingChainError extends Error {
  override readonly name = 'MissingChainError';
  constructor(public readonly token: string) {
    super(
      `No chain for token "${token}": pass fromChain/toChain, or use the "<chainId>:<address>" form`
    );
  }
}

/** Thrown when a provider API request does not complete within `timeoutMs`. */
export class ProviderTimeoutError extends Error {
  override readonly name = 'ProviderTimeoutError';
  constructor(
    public readonly endpoint: string,
    public readonly timeoutMs: number
  ) {
    super(`SwapsXYZ ${endpoint} timed out after ${timeoutMs}ms`);
  }
}

/** The provider's error code (e.g. `NO_AVAILABLE_ROUTE`) from a `{ error: { code } }` body, if valid. */
function parseProviderErrorCode(body: string): string | undefined {
  try {
    const code = (JSON.parse(body) as { error?: { code?: unknown } } | null)?.error?.code;
    return typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? code : undefined;
  } catch {
    return undefined;
  }
}

/** Thrown when the provider API returns a non-2xx response. */
export class ProviderApiError extends Error {
  override readonly name = 'ProviderApiError';
  /** Truncated response body — inspect this field for debugging, not error.message. */
  readonly responseBody: string;
  /** The provider's error code (e.g. `NO_AVAILABLE_ROUTE`), when the response carries a valid one. */
  readonly code: string | undefined;
  constructor(
    public readonly endpoint: string,
    public readonly status: number,
    body: string
  ) {
    const code = parseProviderErrorCode(body);
    // Only the validated short code is added to the message, so vendor payloads still stay out of logs.
    super(`SwapsXYZ ${endpoint} failed [${status}]${code ? ` ${code}` : ''}`);
    this.code = code;
    this.responseBody = body.slice(0, 500);
  }
}

/** Thrown before the swap is created when the account cannot cover the source amount to deposit. */
export class InsufficientBalanceError extends Error {
  override readonly name = 'InsufficientBalanceError';
  constructor(
    public readonly token: string,
    public readonly required: bigint,
    public readonly available: bigint
  ) {
    super(`Insufficient balance of ${token}: ${required} required, ${available} available`);
  }
}

/**
 * Thrown when an ERC-4337 deposit user operation was mined but reverted, so no funds moved. The swap
 * was already created, so `swapId` is kept to look it up with `getSwidgeStatus`.
 */
export class DepositFailedError extends Error {
  override readonly name = 'DepositFailedError';
  constructor(
    public readonly swapId: string,
    public readonly userOpHash: string,
    public readonly transactionHash: string | undefined
  ) {
    super(`Deposit user operation ${userOpHash} for swap ${swapId} was mined but reverted`);
  }
}
