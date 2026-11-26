# @moonpay/wdk-protocol-swidge-moonpay-trade

[![Built with WDK](./docs/built-with-wdk.svg)](https://docs.wdk.tether.io)
[![npm](https://img.shields.io/npm/v/@moonpay/wdk-protocol-swidge-moonpay-trade)](https://www.npmjs.com/package/@moonpay/wdk-protocol-swidge-moonpay-trade)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

WDK Swidge protocol module for MoonPay Trade. Implements [`ISwidgeProtocol`](https://github.com/tetherto/wdk-wallet/blob/main/src/protocols/swidge-protocol.js) from `@tetherto/wdk-wallet` v1.0.0-beta.9, wrapping MoonPay's SwapsXYZ API swap and bridge infrastructure.

## Installation

```bash
npm install @moonpay/wdk-protocol-swidge-moonpay-trade
```

## Usage

```js
import MoonPayTradeSwidgeProtocol from '@moonpay/wdk-protocol-swidge-moonpay-trade';

const protocol = new MoonPayTradeSwidgeProtocol(account, {
  apiKey: process.env.SWAPS_XYZ_KEY,
});

// Discover supported tokens
const chains = await protocol.getSupportedChains();
const tokens = await protocol.getSupportedTokens({ fromChain: 1 }); // Ethereum

// Quote
const quote = await protocol.quoteSwidge({
  fromToken: '1:0xdAC17F958D2ee523a2206206994597C13D831ec7',   // USDT on Ethereum
  toToken: '8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', // USDC on Base
  fromTokenAmount: 10_000_000n, // 10 USDT (6 decimals)
});

// Execute — submits the source deposit on-chain (requires a writable concrete account)
const result = await protocol.swidge({ /* same options */ });

// Poll status
const status = await protocol.getSwidgeStatus(result.id);
```

See [`examples/e2e.mjs`](examples/e2e.mjs) for a complete runnable example.

## Wallet accounts

`swidge()` submits the source-token deposit on-chain, so it requires a full, **writable concrete**
WDK wallet account. Pass one of:

| Account | Package | Notes |
| --- | --- | --- |
| `WalletAccountEvm` | `@tetherto/wdk-wallet-evm` | EVM EOA |
| `WalletAccountEvmErc4337` | `@tetherto/wdk-wallet-evm-erc-4337` | Smart account; **gasless** when constructed with a paymaster/sponsorship policy |
| `WalletAccountTron` | `@tetherto/wdk-wallet-tron` | |
| `WalletAccountTronGasfree` | `@tetherto/wdk-wallet-tron-gasfree` | **Gasless** relayed TRC-20 |
| `WalletAccountBtc` | `@tetherto/wdk-wallet-btc` | Native BTC only |
| `WalletAccountTon` | `@tetherto/wdk-wallet-ton` | Deposit memo carried in the tx `body` |
| `WalletAccountSolana` | `@tetherto/wdk-wallet-solana` | |
| `WalletAccountSolanaGasless` | `@tetherto/wdk-wallet-solana-gasless` | **Gasless** via paymaster |

Gasless behaviour is a property of the account: construct the ERC-4337 / Tron Gasfree / Solana
Gasless account with its sponsorship/relay policy and deposits are sponsored automatically — this
module passes no gasless parameters. A read-only account (or `undefined`) enables
quote/status/discovery only; calling `swidge()` throws `AccountRequiredError`.

## Token identifiers

Two forms are accepted for `fromToken` / `toToken`:

- **Plain address** (standard convention): pass the bare token address and supply the chain via
  `fromChain` for the source and `toChain` for the destination. `toChain` defaults to the source
  chain, so a same-chain swap only needs `fromChain`:

  ```js
  await protocol.quoteSwidge({
    fromToken: '0xA0b8...', // USDC
    toToken: '0x0000000000000000000000000000000000000000', // native
    fromChain: 8453, // Base; toChain defaults to fromChain
    fromTokenAmount: 500000n,
  });
  ```

- **`"<chainId>:<address>"`** (opt-in convenience): the chain is embedded and takes precedence over
  `fromChain` / `toChain`.

Use `getSupportedTokens()` to discover valid identifiers:

```js
const tokens = await protocol.getSupportedTokens({ fromChain: 1 });
// e.g. { token: '1:0xA0b8...', chain: 1, symbol: 'USDC', decimals: 6 }
```

## Configuration

| Option | Type | Required | Default | Description |
|---|---|---|---|---|
| `apiKey` | `string` | ✅ | — | `x-api-key` credential for SwapsXYZ API |
| `baseUrl` | `string` | | `https://api-v2.swaps.xyz` | SwapsXYZ API base URL |
| `maxProtocolFeeBps` | `number \| bigint` | | — | Reject swidge if protocol fee exceeds this bps |
| `maxNetworkFeeBps` | `number \| bigint` | | — | Reject swidge if network fee exceeds this bps |
| `cacheTtlMs` | `number` | | `600000` (10 min) | Token/chain list cache TTL. Set `0` to disable. |
| `timeoutMs` | `number` | | `30000` (30 s) | Per-request timeout for every SwapsXYZ call, including reading the response body. Set `0` to disable. A timeout throws `ProviderTimeoutError`. |
| `userOperationTimeoutMs` | `number` | | `60000` (60 s) | ERC-4337 only: how long `swidge()` waits for the deposit user operation to be mined so it can return the transaction hash. Set `0` to skip waiting. |

### Per-call options (`swidge` / `quoteSwidge`)

Besides `maxProtocolFeeBps` / `maxNetworkFeeBps`, the second argument accepts `accountConfig`, which
is forwarded unchanged as the second argument of the account's `transfer` / `sendTransaction` (and of
the gas quotes used for the `deposit submission gas` fee). Use it to choose the gas token on ERC-4337:

```js
await protocol.swidge(options, {
  accountConfig: { paymasterToken: { address: '0xUSDT...' } },
});
```

ERC-4337 accounts read `paymasterToken`, `isSponsored`, `useNativeCoins` and the max-fee options, Tron
Gasfree reads `transferMaxFee`, Solana Gasless its paymaster overrides; other accounts ignore it. When
a paymaster token pays the gas, the `deposit submission gas` fee is denominated in that token.

How the deposit's gas is paid (native coin, paymaster token or sponsorship) is entirely the account's
concern: the module only forwards `accountConfig`, and the deposit itself is the same plain transfer to
the deposit address either way. Two things to keep in mind:

- The `deposit submission gas` fee is labelled with a paymaster token only when `accountConfig` selects
  it. A paymaster token set when the account was constructed is not visible to the module, so pass it
  in `accountConfig` as well if you want the fee labelled correctly; the amount is correct either way.
- The balance check covers the source amount only, not gas. If the paymaster token is the same token you
  are depositing, make sure the balance covers the deposit plus the gas.

## Swap amounts, slippage and the returned hash

- `swidge()` returns `toTokenAmount` from `postQuote`; `postSwap` returns fees but no amounts.
- `slippage` is a fraction (`0.005` = 0.5%, the default). The module converts it to basis points for
  `postSwap`. Some routes (those filled through the alt-vm exchange providers) do not forward
  slippage to the provider, so `toTokenAmountMin` equals `toTokenAmount` and the minimum is not
  enforced on-chain; use `minAmountOut` for a client-side guard.
- `SwidgeResult.hash` is the on-chain source-deposit transaction hash. On
  `WalletAccountEvmErc4337` accounts `transfer` / `sendTransaction` return the **user-operation
  hash**, so `swidge()` waits (up to `userOperationTimeoutMs`) for the operation to be mined and
  returns the bundled transaction hash. If it is not mined in time, or the account has no
  `getUserOperationReceipt`, the user-operation hash is returned instead and a warning is logged; the
  transaction hash then appears in `getSwidgeStatus(id)` as the `source` transaction once mined.
- Unknown tokens (not in the provider's token list) use the chain's standard decimals: 8 for
  Bitcoin, 6 for Tron, 9 for TON and Solana, 18 otherwise.
- Quote and swap calls can fail transiently (for example `NO_AVAILABLE_ROUTE` right after a
  successful quote, or a timeout). It is safe to retry a quote; before retrying `swidge()` after a
  timeout, check `getSwidgeStatus` for the swap.

## Status mapping

| SwapsXYZ API status | `SwidgeStatus` |
|---|---|
| `pending`, `submitted`, `approval_*`, `payout_created` | `pending` |
| `success`, `completed` | `completed` |
| `failed` | `failed` |
| `requires refund`, `refund_requested` | `refund-pending` |
| `refunded` | `refunded` |
| `expired` | `expired` |
| `cancelled` | `cancelled` |

## Fee mapping

| SwapsXYZ API field | `SwidgeFeeType` | Notes |
|---|---|---|
| `applicationFee` + `protocolFee` | `protocol` | MoonPay spread + underlying protocol fee (both summed) |
| `bridgeFee` | `network` | Gas / bridge infrastructure cost |

`swidge()` reports the fees returned by `postSwap`, which can differ from the `postQuote` fees (for
example, some routes quote `bridgeFee` as `0` and report the real value only at `postSwap`).
`quoteSwidge()` reports the `getQuote` fees. The fee guards are checked against the `postQuote` fees and
again against the `postSwap` fees; if the second check fails the swap has already been created and
simply expires unfunded, since no deposit is sent.

Each `SwidgeFee.token` is the plain contract address (the chain is carried separately by
`SwidgeFee.chain`); the deposit-submission gas fee (see below) is denominated in the source
chain's native token.

## Error types

| Class | Thrown when |
|---|---|
| `AccountRequiredError` | `swidge()` called without a writable concrete WDK wallet account (read-only / absent / unrecognised) |
| `UnsupportedDepositError` | Deposit requires a memo/tag the chosen account/path cannot attach (token deposit, or memo on a non-memo VM); `.depositAddress` available |
| `UnauthorizedDepositAmountError` | Exact-in: API-returned source amount exceeds the user-authorised `fromTokenAmount`; `.authorized`, `.actual` available |
| `MinAmountOutNotMetError` | The fresh quote's guaranteed output is below `options.minAmountOut`; `.minAmountOut`, `.guaranteedAmountOut` available |
| `FeeLimitExceededError` | Fee guard (`maxProtocolFeeBps` / `maxNetworkFeeBps`) exceeded; `.feeType`, `.actualBps`, `.limitBps` available |
| `ProviderApiError` | SwapsXYZ API returns a non-2xx response; `.endpoint`, `.status`, `.code` (e.g. `NO_AVAILABLE_ROUTE`, when the response carries one; also appended to the message) and `.responseBody` available |
| `InsufficientBalanceError` | `swidge()`: the account's balance of the source token (or native coin) is below the amount to deposit, checked before the swap is created; `.token`, `.required`, `.available` available. Gas is not included in the check, and it is skipped if the balance cannot be read |
| `DepositFailedError` | `swidge()` on ERC-4337: the deposit user operation was mined but reverted, so no funds moved; `.swapId`, `.userOpHash`, `.transactionHash` available |
| `ProviderTimeoutError` | A SwapsXYZ request did not complete within `timeoutMs`; `.endpoint`, `.timeoutMs` available. A timed-out `swidge()` call may already have created the swap, so check before retrying |
| `UnknownStatusError` | `getSwidgeStatus()` receives an unrecognised status string; `.rawStatus` available |
| `InvalidTokenIdError` | A `"<chainId>:<address>"` token identifier is malformed; `.tokenId` available |
| `MissingChainError` | A plain-address token has no resolvable chain (no `fromChain`/`toChain`); `.token` available |

## Supported chains and tokens

Chains and tokens are dynamically discovered from the SwapsXYZ API at runtime:

```js
const chains = await protocol.getSupportedChains(); // all chains
const tokens = await protocol.getSupportedTokens(); // all tokens
const ethTokens = await protocol.getSupportedTokens({ fromChain: 1 }); // Ethereum only
```

Results are cached for 10 minutes by default (configurable via `cacheTtlMs`).

## Support

- Security vulnerabilities: see [SECURITY.md](SECURITY.md)
- General support: [moonpay.com](https://www.moonpay.com)
