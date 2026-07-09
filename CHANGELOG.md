# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
