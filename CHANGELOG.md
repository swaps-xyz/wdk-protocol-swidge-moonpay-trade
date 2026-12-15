# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.1] - 2026-12-15

### Fixed
- GET requests now keep the path of a custom `baseUrl` (e.g. `https://proxy.example/moonpay_trade`). They previously resolved `/api/...` against the host root and dropped the path, while POST requests kept it.

## [0.3.0] - 2026-11-18

### Fixed
- `swidge()` now sends `slippage` in integer basis points when it creates the swap. It previously sent the fraction used for quoting (`0.005`), which was read as ~0 bps; Flashnet rejects anything below 10 bps, so routes served only by Flashnet (e.g. BTC to Plasma USDT0) failed with `NO_AVAILABLE_ROUTE`.
- `swidge()` result fees now come from the swap that was created (the fees actually charged) instead of the quote, which reports a network fee of 0 on some routes. They are parsed, and checked against `maxProtocolFeeBps` / `maxNetworkFeeBps`, before the deposit is submitted.

### Added
- `accountConfig` per-call option on `swidge()` / `quoteSwidge()`, forwarded as the second argument of the account's `transfer` / `sendTransaction` and gas quotes (e.g. `{ paymasterToken: { address } }` on ERC-4337). A paymaster token is reflected as the token of the `deposit submission gas` fee.
- `ProviderApiError.code`: the provider error code (e.g. `NO_AVAILABLE_ROUTE`) parsed from the response body and appended to the message.
- `swidge()` checks the source balance before creating the swap and throws `InsufficientBalanceError` (skipped if the balance cannot be read; gas is not included).
- ERC-4337: `swidge()` waits for the deposit user operation (up to `userOperationTimeoutMs`, default 60 s) and returns the real transaction hash instead of the user-operation hash, falling back to the user-operation hash on timeout. A mined-but-reverted operation throws `DepositFailedError`.
- `timeoutMs` config option (default 30 s, `0` disables) and `ProviderTimeoutError`: every SwapsXYZ request, including reading the response body, now aborts after the timeout instead of hanging.
- README section documenting amounts, slippage, the returned `hash` on ERC-4337 accounts, the decimals fallback, and retry guidance.
- `npm run test:bare` (`examples/bare-smoke.mjs`) — an automated smoke test that loads the module through the `bare` export condition under the actual Bare interpreter (`bare` devDependency), so Bare compatibility is a repeatable one-command check instead of a manual spike.
- Dedicated unit tests for `formatBaseUnitsToDecimal` / `parseDecimalFeeToBaseUnits` (rounding boundary, negatives, large 18-decimal amounts, malformed input).

### Changed
- `@tetherto/wdk-wallet` moved from an exact `1.0.0-beta.16` dependency to a `^1.0.0-beta.16` peer dependency (still pinned as a dev dependency), so consumers can run a newer compatible beta (e.g. beta.19) without a duplicate nested copy. Consumers must now install `@tetherto/wdk-wallet` themselves (any WDK wallet package already depends on it).
- Tokens missing from the provider token list now fall back to the chain's standard decimals (Bitcoin 8, Tron 6, TON 9, Solana 9, otherwise 18) instead of always 18.
- Dropped the `viem` dependency: base-unit/decimal conversions now use `bignumber.js` (dependency-free, pure JS), so the module carries no `node:crypto` transitive import (via `@noble/hashes`) that Bare cannot resolve.
- `SwidgeFee.token` (in both `quoteSwidge` and `swidge` results) is now the plain contract address; the chain is already carried by `SwidgeFee.chain`, so the `"<chainId>:<address>"` prefix was redundant.
- `examples/e2e.mjs` now imports the built `dist/index.mjs` dynamically and exits with a clear message if `npm run build` was not run first (previously imported the wrong, unbuilt `dist/index.js` path).

## [0.2.0] - 2026-07-22

### Changed
- `swidge()` now **executes** the operation: after `POST /api/postQuote` + `POST /api/postSwap` it submits the source-token deposit to the provider's `depositAddress` using the account's own primitives, instead of returning without moving funds. `SwidgeResult.hash` and `transactions[source].hash` now carry the real on-chain source-deposit transaction hash (previously the `swapId` tracking id); `id` remains the tracking id for `getSwidgeStatus`.
- **Breaking:** `swidge()` requires a full, writable **concrete** WDK wallet account — one of `WalletAccountEvm`, `WalletAccountEvmErc4337`, `WalletAccountTron`, `WalletAccountTronGasfree`, `WalletAccountBtc`, `WalletAccountTon`, `WalletAccountSolana`, or `WalletAccountSolanaGasless`. The constructor is typed to these concrete accounts; read-only / absent / unrecognised accounts throw `AccountRequiredError`.
- The wallet packages are declared as optional `peerDependencies` (not bundled); the consumer installs the one(s) for their chain.
- Upgraded `@tetherto/wdk-wallet` to `1.0.0-beta.15`.
- Token/chain list caches are now per-instance (previously module-level statics); `clearCache()` is an instance method.
- `fromToken` / `toToken` accept a plain address with the chain supplied via `fromChain` / `toChain` (defaulting to the source chain); the `"<chainId>:<address>"` form remains supported.
- Tests relocated to a top-level `tests/` directory (`tests/integration/` for integration specs).
- `swidge()` parses and validates every quote amount up front, before submitting the deposit, so a malformed amount fails fast instead of throwing in `toSwidgeResult` after funds have already moved (which would lose the `swapId`/tx hash). `toSwidgeResult` now takes pre-parsed amounts and does no parsing.

### Added
- **Multi-VM deposit submission.** Native source coins are sent via the account's `sendTransaction` (`{ to, value }`; TON carries the deposit memo in `body`; ERC-4337 uses the user-operation batch form); tokens via `transfer`. **Gasless deposits** (ERC-4337 sponsorship, Tron Gasfree, Solana Gasless) are applied automatically by the account per how the consumer constructed it — the module passes no gasless parameters.
- **Deposit submission gas** surfaced as a `network` `SwidgeFee` in the source chain's native token (`included: false`), since the provider `bridgeFee` does not cover it. `swidge()` reports the actual gas; `quoteSwidge()` best-effort estimates it when an account is bound. Omitted when zero (sponsored gasless).
- **minAmountOut guard:** `swidge()` throws `MinAmountOutNotMetError` when the fresh quote's guaranteed output falls below `options.minAmountOut`.
- **Bare runtime support:** a `bare` export condition (`dist/bare.mjs`) that loads `bare-node-runtime`.
- `MoonPayTradeSwidgeOptions` (adds optional `fromChain`), plus the account-union types, exported for consumers.
- `accountKind` / `isWritableAccount` (`src/account-kind.ts`) — resolve the concrete account type by class name (no runtime dependency on the wallet packages).
- `UnsupportedDepositError` — thrown by `swidge()` when the deposit requires a memo/tag that the chosen account/path cannot attach (a token deposit, or a memo on a non-memo VM), preventing fund loss.
- `UnauthorizedDepositAmountError` — in exact-in, `swidge()` refuses to transfer if the API-returned source amount exceeds the user-authorised `fromTokenAmount`, guarding against a tampered/MITM API inflating the deposit beyond user intent.
- All error types (including the three above and `MinAmountOutNotMetError`) are exported from the package entry.

## [0.1.2] - 2026-07-14

### Changed
- Upgraded `@tetherto/wdk-wallet` from `1.0.0-beta.9` to `1.0.0-beta.13`
- Replaced `@decent.xyz/box-common` dependency with API-driven native token symbol lookup — `getSupportedChains()` fetches token lists from `GET /api/getTokenList` (one bulk call, shared TTL cache) so native symbols stay accurate as new chains are added; eliminates all 22 npm audit vulnerabilities and the need for native build tools (`make`, `gcc-c++`)
- Replaced generic shields.io "Powered by WDK" badge with official Tether WDK badge

### Added
- `LICENSE` file (Apache 2.0)
- Official `docs/built-with-wdk.svg` badge asset from Tether

## [0.1.1] - 2026-07-09

### Fixed
- Default `baseUrl` changed from testing URL `box-v2.api.decent.xyz` to public `api-v2.swaps.xyz`
- Renamed env vars: `BOX_API_KEY` → `SWAPS_XYZ_KEY`, `BOX_API_BASE_URL` → `SWAPS_XYZ_BASE_URL`

## [0.1.0] - 2026-07-07

### Added
- `MoonPayTradeSwidgeProtocol` — implements `ISwidgeProtocol` from `@tetherto/wdk-wallet`
- `quoteSwidge` — non-binding quote via `GET /api/getQuote`
- `swidge` — deposit-based swap via `POST /api/postQuote` + `POST /api/postSwap`
- `getSwidgeStatus` — status polling via `GET /api/getStatus`
- `getSupportedChains` — chain discovery via `GET /api/getChainList`
- `getSupportedTokens` — token discovery via `GET /api/getTokenList` with optional `fromChain` filter
- Fee guards (`maxProtocolFeeBps`, `maxNetworkFeeBps`) at constructor and per-call level
- Module-level TTL cache (default 10 min) shared across instances pointing to the same base URL
- Typed errors: `AccountRequiredError`, `FeeLimitExceededError`, `ProviderApiError`, `UnknownStatusError`, `InvalidTokenIdError`
