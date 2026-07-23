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

/** Thrown when a token identifier does not match the expected "<chainId>:<address>" format. */
export class InvalidTokenIdError extends Error {
  override readonly name = 'InvalidTokenIdError';
  constructor(public readonly tokenId: string) {
    super(`Invalid SwapsXYZ token identifier: "${tokenId}" (expected "<chainId>:<address>")`);
  }
}

/** Thrown when the provider API returns a non-2xx response. */
export class ProviderApiError extends Error {
  override readonly name = 'ProviderApiError';
  /** Truncated response body — inspect this field for debugging, not error.message. */
  readonly responseBody: string;
  constructor(
    public readonly endpoint: string,
    public readonly status: number,
    body: string
  ) {
    // Body excluded from message to prevent vendor payloads from leaking into logs.
    super(`SwapsXYZ ${endpoint} failed [${status}]`);
    this.responseBody = body.slice(0, 500);
  }
}
