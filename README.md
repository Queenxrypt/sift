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
- Source, scope, ledger, retries, errors and coverage status for each section.

Supply figures are Horizon's own aggregates. They have not been reconciled against individual
holders, and the total is not a circulating supply figure.

## Not built yet

Holder discovery and concentration, trading-pair discovery and trade analysis, wallet and
transaction investigation, and pattern analysis. All remain in scope: see `PRD.md`.

## Structure

```
shared/            Types and logic used by both sides
  assetId.ts       Asset input parsing and validation
  decimal.ts       Exact decimal arithmetic
  report.ts        Report, section and coverage types
server/
  horizon/         Horizon client: timeouts, retries, error types
  services/        One module per investigation area
  api.ts           /api routes, used in development and production
  index.ts         Production server
src/               React interface
tests/unit/        Deterministic tests with recorded responses
tests/mainnet/     Live tests
```

To add an investigation area, write a service in `server/services/` that returns a `Section<T>`,
expose it through `server/api.ts`, and render it with `ReportSection`, which displays the coverage
status, notes and evidence link.
