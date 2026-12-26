# SIFT

SIFT investigates classic Stellar assets using public Stellar Mainnet records. Enter an asset code
and issuer public key to get a report that shows its sources and coverage.

It uses the free public Horizon API at `https://horizon.stellar.org`. No API key, database, account
or wallet is needed.

## Run it

Requires Node.js 24 or later.

```sh
npm install
npm run dev
```

Open http://localhost:5173. This one command runs both the interface and the API.

To try it, look up USDC:

```
USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN
```

Pasting that form into either field fills both. Lookups can be linked to with `?asset=CODE:ISSUER`.

For a production build:

```sh
npm run build
npm start
```

This serves http://127.0.0.1:3000. Set `PORT` or `HOST` to change it.

## Checks

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | TypeScript |
| `npm run lint` | oxlint |
| `npm test` | Unit tests, no network |
| `npm run test:mainnet` | Live tests against Mainnet Horizon |

## What works now

- Input validation, including the issuer key checksum.
- Asset lookup: code, issuer, type, contract ID and issuer control flags.
- Supply split across trustlines, claimable balances, liquidity pools and contracts.
- Issuer account details.
- Holder discovery: every trustline is read, with no fixed limit. Shows positive and zero balances,
  the 50 largest accounts, top 10, 20 and 50 concentration, and balance distribution.
- Trading pairs found from Mainnet records, with trades, volume, monthly activity, active accounts
  and largest trades. Path payments are kept apart from order-book offers.
- Account investigation: select any account address to see its balances, signers, creation, transfers,
  counterparties, repeated transfers, activity over time, pools and contract calls.
- Liquidity pools listed separately, and holder totals checked against Horizon's supply figures.
- Source, scope, ledger, retries, errors and coverage status for each section.

Supply figures are Horizon's own aggregates. The total is not a circulating supply figure.

## How holder scans work

Horizon's `/accounts?asset=` returns up to 200 accounts per page, ordered by account key. It cannot
sort by balance, so finding the largest holders means reading every trustline.

- The key space is split into ranges that are read in parallel, starting at 4 requests at a time, up to 12. The
  number rises while Horizon is healthy and halves when requests fail or need a retry.
- Only running totals and the 50 largest accounts are kept, so memory does not grow with the number
  of holders. The browser receives only that summary.
- Scans of up to 60 requests (12,000 trustlines) start on their own. Larger ones show an estimate
  and wait for you to start them. There is no upper limit.
- Scans can be paused and resumed. Progress survives a page reload but not a server restart. A scan
  pauses after five minutes if no page is watching it.
- Before a scan finishes, results are marked partial. A rank is shown as settled only when the
  balance still to be read is smaller than that holding.

Known limits:

- Horizon has no endpoint that lists contract holders, so contracts appear as a total and a count.
- Claimable balances are also shown as a total only.
- Pages are read over time, not from a single ledger, so small differences are normal for an asset
  that is being traded.

## How trading scans work

Horizon's `/trades` needs both assets of a pair, so SIFT first finds the pairs. It uses no preset list.

1. Current pairs come from every open offer (`/offers`) and every pool (`/liquidity_pools`).
2. Past pairs come from the recent effects of the issuer and up to 50 of the busiest accounts.
   Horizon's own trade list for an account is not used, as it times out for busy ones.
3. Each pair's latest trades are read one by one, up to 1,000. For busier pairs, totals come from
   `/trade_aggregations`, which covers all the history Horizon keeps.

How trades are classified:

- Trades with a liquidity pool are always path payments, as no other operation can use a pool.
- Order-book trades can be offers or path payments. The trade record often cannot show which, so
  SIFT looks up the operation, for up to 100 operations in each pair. The rest are shown as not
  checked.

Known limits:

- The section is always marked partial, because no free source can prove that every past pair was
  found. The report shows what each source contributed.
- Swaps inside smart contracts are not in Horizon's trade records.
- Trade types, active accounts and largest trades cover only the trades read one by one.
- Scans start on their own for assets in up to 100 pools. Others wait for you to start them.

## How account investigation works

Two lists are read for the account, newest first, and joined by operation ID:

- `/accounts/{id}/operations` gives the type, the other party and the transaction hash.
- `/accounts/{id}/effects` gives the exact balance change. It also shows the account's own offers
  being filled by others, which the operations list leaves out.

An operation is counted only once both lists have passed it, so every figure covers the same period.
The first read is 10 pages. **Read older activity** adds 20 more each time.

The result checks itself: current balance minus net flow gives the balance before the period. For an
account read from its creation that must be zero, and the report says whether it is.

- The 10 largest transfers are each looked up again and checked against their transaction.
- A transfer is called repeated when the same amount goes to or comes from the same account at least
  three times.
- Creation details appear only for accounts created within the history Horizon keeps.
- Contracts that an account calls are listed, but a contract itself cannot be investigated yet.
- Accounts can be linked to with `?asset=CODE:ISSUER&account=G…`.

## Not built yet

Individual contract holders, contract swaps, and pattern analysis across accounts. All remain in scope: see `PRD.md`.

## Structure

```
shared/            Types and logic used by both sides
  assetId.ts       Asset input parsing and validation
  strkey.ts        Account and contract address encoding
  decimal.ts       Exact decimal arithmetic
  report.ts        Report, section and coverage types
server/
  horizon/         Horizon client: timeouts, retries, error types
  jobs/            Resumable background jobs: retries, pause and resume
  services/        One module per investigation area
    holders/       Holder scan: key ranges, running totals, analysis
    trading/       Pair discovery, trade classification, totals
    account/       Account profile, joined history, activity analysis
  api.ts           /api routes, used in development and production
  index.ts         Production server
src/               React interface
tests/unit/        Deterministic tests with recorded responses
tests/mainnet/     Live tests
```

To add an investigation area, write a service in `server/services/` that returns a `Section<T>`,
expose it through `server/api.ts`, and render it with `ReportSection`, which displays the coverage
status, notes and evidence link.
