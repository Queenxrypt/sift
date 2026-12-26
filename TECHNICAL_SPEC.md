# SIFT Technical Specification

Version 1.2
Network: Stellar Mainnet only

## 1. Objective

Implement SIFT as a Stellar Mainnet asset intelligence and forensic analysis application. The product should investigate asset identity, supply, holders, distribution, trading activity, wallet activity, transactions, and observable patterns.

The chosen initial infrastructure is free public Stellar Horizon. No paid API subscription or API key is assumed.

## 2. Asset identifier

A classic Stellar asset is identified by its asset code and issuer public key. Accept the canonical form `ASSET_CODE:ISSUER_PUBLIC_KEY`. This is not an EVM contract address.

Classic assets are the initial product scope. Soroban token support is not promised as a complete v1 capability.

## 3. Architecture

Use a web application with:
- A frontend for asset input, investigation progress, report sections, and evidence links.
- Server-side data retrieval from Stellar Mainnet.
- Separate analysis services for asset/supply data, holders, trades, wallets, transactions, and patterns.
- A report assembler that records sources, methodology, timestamps, and coverage.

Do not introduce paid providers, a database, Supabase, or user accounts into the initial MVP.

The exact framework and folder structure should be selected after inspecting the repository and runtime. Prefer the simplest maintainable stack.

## 4. Data source

Primary source:
`https://horizon.stellar.org`

Use free public Stellar Mainnet Horizon endpoints. Follow documented pagination links/cursors. Do not assume endpoint behaviour. Verify endpoint parameters against current Horizon documentation and test them against Mainnet.

## 5. Investigation services

### 5.1 Asset service
Responsibilities:
- Validate asset code and issuer.
- Retrieve asset and issuer information.
- Retrieve available supply and balance information.
- Identify separate balance locations where supported.
- Record source and retrieval timestamp.

Supply analysis is a product capability. The implementation must investigate how to gather and reconcile relevant balance locations. If a component cannot be retrieved, show the known components and disclose the missing component. Do not silently equate trustline totals with complete circulating supply.

### 5.2 Holder service
Responsibilities:
- Discover asset trustlines/holders.
- Paginate through all available records where feasible.
- Rank holders by balance.
- Calculate top 10, 20, and 50 concentration.
- Separate ordinary accounts from pools/contracts where the data permits.
- Record scan completion and denominator.

Feasibility baseline:
- USDY: 3,480 trustlines, 714 positive-balance accounts, Horizon scan reconciled.
- CLPX: 5,803 trustlines, 4,127 positive-balance accounts, Horizon scan reconciled.
- AQUA: 192,164 trustlines. A full scan was not completed. The earlier estimate was about 9.2 GB.

Do not hard-code 5,000 as a product limit. Profile memory, response size, execution time, pagination, and request behaviour. Design an adaptive scan strategy. It may use bounded batches, streaming processing, early top-holder calculations where mathematically valid, and resumable pagination if needed. If a scan cannot complete, clearly label the result as partial and preserve the full holder-analysis capability as an engineering objective.

### 5.3 Trading service
Trading analysis is a core SIFT capability.

Known Horizon constraint:
- Horizon `/trades` queries require a base and counter asset. They do not accept a single-asset filter.

Do not remove trading-pair discovery from the product. Investigate a Mainnet-compatible discovery strategy using available free public data, including:
- Asset offer/order-book records and relevant counterpart assets.
- Issuer and holder activity that reveals trading counterpart assets.
- Relevant liquidity pool records and pool participation.
- Transaction operations/effects that reveal asset exchanges and path payments.
- Pair-specific Horizon trade queries once candidate pairs are discovered.

Validate each candidate source and endpoint against real Mainnet records. Distinguish order-book trades, liquidity pool trades, path payments, and contract-mediated swaps where possible.

The trade service should:
- Discover candidate trading pairs.
- Query relevant pairs.
- Retrieve available trades and activity.
- Aggregate volume, frequency, timing, and participants.
- Track pair discovery coverage and query coverage separately.
- Link each finding to the underlying transaction/trade record.

If free Horizon data cannot expose a particular market or contract path, report the gap. Do not quietly drop the trading analysis feature from the product.

### 5.4 Wallet and transaction service
Responsibilities:
- Investigate selected wallets and relevant accounts discovered through asset analysis.
- Retrieve account operations and effects.
- Identify asset-related transactions and counterparties where the records support it.
- Verify transaction hashes before using them as evidence.
- Distinguish direct transfers, path payments, pool activity, and contract-mediated activity where possible.

Known constraints:
- Horizon `/payments` asset filtering was unreliable in feasibility testing. Do not rely on it as the only global transfer discovery method.
- Five tested busy accounts returned 503 from `/accounts/{id}/trades`. Use other account operations/effects and transaction records where possible.
- A contract address appearing as a trade participant is not automatically the initiating wallet.

### 5.5 Pattern analysis service
Start with transparent deterministic rules. Potential observations include:
- Holder concentration.
- Large balance movements.
- Repeated transfers.
- Recurring counterparties.
- Trading activity spikes.
- High activity among a small set of accounts.
- Connections between holder and trading activity.

Each finding must include its rule, time window, source records, and caveats. Avoid unsupported identity attribution, common-ownership claims, or accusations.

## 6. Data quality and calculations
- Preserve token amounts as decimal strings.
- Use exact decimal arithmetic, never JavaScript floating-point arithmetic for financial calculations.
- Exclude failed transactions from successful activity metrics.
- Do not combine amounts across quote assets without a defensible conversion method.
- State denominators for all concentration metrics.
- Keep trustline, claimable balance, pool, and contract balance categories separate where possible.

## 7. Coverage model
For each investigation section, record:
- Source and endpoint.
- Query parameters and pair/account scope.
- Time window.
- Pages and records retrieved.
- Pagination completion.
- Resource limits reached.
- Errors and fallbacks.
- Retrieval timestamp.
- Coverage status: `complete`, `partial`, `unavailable`, or `not_applicable`.

Coverage metadata should inform the report. It must not be used as a reason to remove the intended capability from the product scope.

## 8. Performance and resilience
- Use bounded concurrency.
- Use request timeouts and limited retries with backoff.
- Stream or process paginated records in batches where possible.
- Avoid loading very large raw datasets into memory unnecessarily.
- Cache stable public data briefly where useful.
- Design large-asset scans to fail safely and report progress/coverage.
- Keep secrets out of browser code.

## 9. Suggested code responsibilities
- Horizon client and pagination.
- Asset validation and supply.
- Holder discovery and concentration.
- Trading-pair discovery.
- Trade and pool activity retrieval.
- Wallet operations/effects.
- Transaction verification.
- Pattern analysis.
- Coverage tracking.
- Report assembly.
- Exact decimal helpers.

These may be functions or modules according to the selected framework. Avoid unnecessary abstraction.

## 10. Testing
Unit tests:
- Asset input parsing.
- Decimal arithmetic.
- Holder ranking and concentration.
- Pagination and large-scan processing.
- Candidate trading-pair extraction.
- Trade aggregation by pair.
- Failed transaction exclusion.
- Coverage reporting.

Mainnet integration tests:
- Validate a known asset.
- Retrieve holder data for a small asset.
- Test a large-asset scan strategy without exhausting resources.
- Discover candidate pairs for a known active asset.
- Query a known pair.
- Retrieve account effects.
- Verify known transaction hashes.
- Test relevant pool/path/contract activity where Horizon supports it.

Keep deterministic tests independent of live Mainnet by using fixtures.

## 11. Feasibility findings to account for
The feasibility tests dated 26 December 2026 found:
- USDY and CLPX trustline scans matched Horizon totals.
- AQUA had 192,164 trustlines and was not fully scanned. The estimated response volume was about 9.2 GB.
- Horizon `/payments` asset filtering was unreliable for global asset transfer discovery.
- Horizon `/trades` requires pair-specific queries.
- Five busy account trade queries returned 503.
- Tested public Horizon history began on 17 November 2025.
- Claimable balances and contracts can hold material amounts outside ordinary trustlines.

StellarExpert's free Testnet API showed promising behaviour, but Mainnet holder/trade/transaction endpoints returned HTTP 402 without a key. Do not depend on paid StellarExpert. Testnet findings do not establish Mainnet accuracy.

## 12. Reporting constraints
SIFT must:
- Show which sources and endpoints were queried.
- Distinguish complete from partial results.
- Avoid claiming exhaustive coverage where not achieved.
- Avoid identifying real-world owners.
- Avoid declaring wrongdoing from patterns alone.
- Keep the intended full investigation scope while transparently describing current data limitations.
