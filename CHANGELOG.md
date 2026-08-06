# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.3] - 2026-08-06

### Fixed
- `package.json` `main`/`exports` pointed to `./dist/index.mjs`, but the build emits `./dist/index.js` — importing the published package failed with `ERR_MODULE_NOT_FOUND`
- Removed the `viem` dependency, which transitively imported `@noble/hashes` → `node:crypto` and broke the module under the Bare runtime; `formatUnits`/`parseUnits` are now implemented in-house with pure bigint math (the module now runs on Bare with zero Node-specific imports)

### Changed
- Fee objects (`SwidgeQuote.fees` / `SwidgeResult.fees`) now report `token` as the plain contract address; the chain is already carried by the separate `chain` field (previously `token` duplicated it as `"<chainId>:<address>"`)

### Added
- `npm run test:bare` — Bare runtime smoke test (`examples/bare-smoke.mjs`): module load, construction, validation, and optional live API checks when `SWAPS_XYZ_KEY` is set; the script runs under Node as well
- `examples/e2e.mjs` now prints a clear "run `npm run build` first" error when `dist/` is missing instead of a raw `ERR_MODULE_NOT_FOUND`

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
