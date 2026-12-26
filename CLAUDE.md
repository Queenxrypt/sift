# CLAUDE.md

## Project
SIFT is a Stellar Mainnet asset intelligence and forensic analysis application. It accepts a classic Stellar asset code and issuer public key, investigates the asset, and produces an evidence-backed report covering asset/supply information, holders, distribution, trading activity, wallets, transactions, and notable patterns.

## Locked decisions
- Stellar Mainnet only. Do not add Testnet mode or a network selector.
- Free public Stellar Horizon is the initial data source.
- Do not require paid StellarExpert or Bitquery APIs.
- Classic Stellar assets are the initial scope.
- Do not introduce a database, Supabase, user accounts, or saved-investigation system for the initial MVP.
- No wallet connection, signing, custody, swaps, or payments.
- Visual design: white background, black typography, greyscale details only.
- Preserve the intended SIFT capabilities: supply analysis, holder discovery/concentration, trading-pair discovery and trade analysis, wallet/transaction investigation, and evidence-backed pattern analysis.
- Do not remove a product capability merely because one Horizon endpoint does not directly support it. Investigate other free Mainnet data paths and document actual gaps.

## Workflow
1. Inspect the repository and runtime before choosing or changing the stack.
2. If the repository is empty, recommend the simplest maintainable setup.
3. Read PRD.md and TECHNICAL_SPEC.md before implementation.
4. Build in small, testable steps.
5. Keep dependencies and infrastructure minimal.
6. Run relevant tests, lint, typecheck, and build commands.
7. Report exactly what changed and which commands actually passed.

## Mainnet data correctness
- Horizon base URL: `https://horizon.stellar.org`.
- Classic asset identity is asset code plus issuer public key.
- Verify endpoint parameters and behaviour against current Horizon documentation and live Mainnet tests.
- Follow pagination links/cursors.
- Use bounded concurrency, timeouts, retries with backoff, and resource-aware processing.
- Use exact decimal arithmetic for all asset amounts.
- Track source, query scope, time window, pages, records, errors, and completion.
- Do not use `/payments` asset filtering as the sole method for global transfer discovery.
- `/trades` requires base/counter pair queries. Preserve trading-pair discovery as a core task and investigate offers, pools, operations/effects, path payments, and other available Mainnet records to discover candidate pairs.
- Do not rely only on `/accounts/{id}/trades` for busy accounts. Investigate account operations/effects and transaction records.
- Keep trustline, claimable balance, pool, and contract-held balances distinct where data permits.
- Do not hard-code 5,000 as a product holder limit. Profile actual memory, response size, and time. Use adaptive/batched processing and report scan completion.
- Do not assume Testnet results prove Mainnet accuracy.
- Do not add paid providers or paid API keys.

## Analysis and findings
Preserve the intended capabilities for:
- Asset and supply analysis.
- Holder discovery and concentration.
- Trading-pair discovery and trade analysis.
- Wallet and transaction investigation.
- Pattern analysis.

Every metric or finding must include its calculation/rule, time window, source records, and coverage caveats. Do not infer real-world identity or common ownership. Do not make accusations of fraud or manipulation based on patterns alone.

## Coverage and UI
- Show complete, partial, unavailable, and not-applicable states.
- Do not silently present partial data as complete.
- Make data coverage visible in the report.
- Keep evidence links close to findings.
- Show loading, empty, and error states.
- Maintain the approved white, black, and greyscale visual direction.

## Before each change
Read the relevant code, identify the smallest safe change, implement it, run checks, and summarize actual results. Do not claim tests passed unless they were run.
