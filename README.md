# SIFT

[![Check](https://github.com/Queenxrypt/sift/actions/workflows/check.yml/badge.svg)](https://github.com/Queenxrypt/sift/actions/workflows/check.yml)

**See how a Stellar asset is distributed, who trades it, and what the on-chain records reveal.**

Enter an asset code and issuer to examine its holders, trading activity, and the accounts involved. SIFT brings those records into one investigation, with evidence behind each finding and clear limits on what the available data can establish.

[Open SIFT](https://sift-production-6591556b.up.railway.app) · [Open the saved CLPX report](https://sift-production-6591556b.up.railway.app/?example)

No registration or wallet connection required. Built for Stellar Hacks: Full Orbit.

![The saved CLPX report showing its capture date, supply, holder distribution, trading activity, coverage, and findings.](.github/images/report.png)

## The problem

An asset's total supply tells you very little on its own. You need to know how that supply is distributed, where the asset is traded, which accounts are active, and whether activity across those accounts reveals patterns worth examining.

That information sits across different parts of Stellar's public ledger. Bringing it together takes work, and interpreting it takes care. A large holder, a busy trading account, or repeated trades between accounts can each have an ordinary explanation.

SIFT brings these records together so researchers, traders, analysts, and Stellar teams can examine an asset's distribution and activity, inspect the evidence, and make their own assessment.

## CLPX case study

CLPX is the Stellar asset used to demonstrate SIFT's investigation capabilities. The figures below come from the saved investigation captured on 27 December 2026 at 15:29 UTC.

| Asset data | Findings from the investigation |
|---|---|
| 4,127 accounts hold CLPX | The top ten hold 60.15% of its supply. Another 2,312 accounts hold less than one CLPX each. |
| 8,984 trades in 30 days | In a sample of 20,000 trades, five accounts took part in 58.38% of the trades examined. |
| 27 trading pairs | At least 98.62% of the 23,817 trades read individually were path payments. |
| The largest holder owns 21.91% | That account neither sent nor received CLPX during the available Horizon history, which began on 18 November 2025. |

SIFT also identified 13 pairs of accounts that were repeatedly matched with each other in CLPX trades, with little net change between them.

That pattern can raise questions about possible wash trading. SIFT examined a sample of the underlying operations and found path payments. Stellar's order-matching process can match an account's offer through a path payment, so these records don't establish that either account deliberately traded with the other or knew which account was on the other side.

SIFT reports the pattern, links to the evidence, and explains what the records can and cannot establish.

### Understanding the trade counts

The three trade counts describe different measurements of CLPX trading activity. Their underlying records can overlap:

- 8,984 is the total number of recorded CLPX trades in the 30 days covered by the saved report, across 27 pairs.
- 20,000 is a sample used to examine trading concentration. It contains the latest 1,000 trades from each of the 20 pairs with the most trades in Horizon's available history.
- 23,817 is the number of trades read individually for the separate examination of trading activity and path payments.

These figures use different scopes and answer different questions. The samples are not independent, so their percentages should be interpreted only in the context of the records each calculation examines.

## Try SIFT

1. Open the [saved CLPX report](https://sift-production-6591556b.up.railway.app/?example). It loads without waiting for a new scan.
2. Go to Trading and find **A few accounts take part in most trades**. Select **Show evidence** to inspect the accounts and linked Stellar records.
3. Open [holder 4](https://sift-production-6591556b.up.railway.app/?example&account=GCOVGEPE23NNRDVRW4A3CBSSW5PNZZ5PSW66ZD56VVENTJS5RLP2Y4GH). This account appears in five findings and is both a large holder and an active trader.
4. Run a live investigation of CLPX using the button in the app.
5. Try another asset using this code and issuer:

```text
USDY:GAJMPX5NBOG6TQFPQGRABJEEB2YE7RFRLUKJDZAZGAD5GFX4J7TADAZ6
```

## Open a saved report or run a fresh investigation

The saved CLPX report gives you a completed investigation to explore immediately, without waiting for a scan. You can examine its holder distribution, trading activity, account analysis, findings, and supporting evidence.

[Open the saved CLPX report](https://sift-production-6591556b.up.railway.app/?example)

![Saved CLPX investigation showing the report overview and findings.](.github/images/report.png)

Want to investigate another asset? Open SIFT, enter the asset code and issuer, and run an investigation using Stellar Mainnet data.

[Open SIFT and run an investigation](https://sift-production-6591556b.up.railway.app)

![Live CLPX investigation showing the scan in progress.](.github/images/live.png)

## What you can examine

A SIFT report is organised into five areas:

| Section | What it shows |
|---|---|
| Supply | How the asset's supply is distributed across accounts, claimable balances, liquidity pools, and contracts. |
| Holders | The accounts holding the asset, their balances, and how concentrated the supply is among the largest holders. |
| Trading | The asset's trading pairs, recorded activity, volume, and accounts involved in trades. |
| Accounts | An account's activity involving the asset, including its balance changes, transactions, and counterparties. |
| Findings | Patterns detected by SIFT's 19 fixed rules, with supporting records, evidence strength, and possible explanations. |

The report also lets readers open the supporting Stellar records behind individual findings and examine the methods and coverage limits.

| Holders | Trading |
|---|---|
| ![CLPX holder distribution, including the top ten, top twenty, and top fifty accounts.](.github/images/holders.png) | ![CLPX trading pairs and trading activity.](.github/images/trading.png) |

![The account page for holder 4, listing the findings that name it.](.github/images/account.png)

## How SIFT presents its findings

Each finding separates what the records show from what that activity might mean.

- **Observed** shows the activity detected in Stellar's records.
- **Why it matters** explains why the pattern may deserve attention, including ordinary explanations.
- **Evidence** links to the underlying Stellar records. SIFT checks cited operations against Horizon.
- **Evidence strength** describes how much supporting data was available for the finding.
- **Method and limits** explain the rule, its threshold, the period examined, and any gaps in coverage.

SIFT uses 19 fixed rules. Each rule has defined conditions, and the report shows which rules found a pattern and which couldn't establish one.

![A SIFT finding showing its observation, explanation, evidence, and supporting account activity.](.github/images/finding.png)

## How SIFT works

SIFT reads public records from Stellar Mainnet through Horizon, Stellar's public API. It uses those records to examine an asset's supply, holders, trading activity, and related accounts.

The investigation follows these steps:

1. Look up the asset and its issuer.
2. Retrieve holder balances and identify where the supply sits.
3. Discover trading pairs and examine available trade records.
4. Examine relevant account activity and transactions.
5. Apply the 19 forensic rules and verify the supporting evidence.
6. Present the results in one report.

Each stage uses Stellar's public ledger data. SIFT doesn't require users to connect a wallet or sign transactions.

```mermaid
flowchart LR
  A[Look up asset, issuer and supply] --> B[Read every holder]
  A --> C[Find pairs and read trades]
  B --> D[Read key accounts]
  C --> D
  D --> E[Apply 19 rules and confirm citations]
  E --> F[Report]
```

## Stellar data and infrastructure

SIFT integrates with Stellar Mainnet through the public Horizon API. It retrieves on-chain data about classic assets, issuers, holders, trading activity, accounts, and transactions to generate its investigation reports.

| Stellar records | Used to examine |
|---|---|
| Assets and accounts | Asset details, issuer information, and supply |
| Trustlines | Holder accounts and balances |
| Offers and liquidity pools | Trading pairs and liquidity |
| Trades and trade aggregations | Trading activity and volume |
| Effects and operations | Account activity, transfers, counterparties, and supporting evidence |

All investigations use public Mainnet data. SIFT doesn't require a wallet connection, user API key, or paid data provider.

## Data coverage and limitations

SIFT works with the records available through the public Stellar Horizon API. Its findings depend on the coverage and history of those records.

- **Trading and Findings are marked partial.** SIFT cannot guarantee that every historical trading pair or transfer has been discovered.
- **History is limited.** The available Horizon records may not cover an asset's entire lifetime.
- **Contract swaps aren't fully captured.** Swaps carried out inside smart contracts aren't captured in Horizon's trade records. Contract-held balances may still appear in supply totals.
- **Some trading analysis uses samples.** The report identifies the periods and records examined.
- **An account isn't necessarily a person.** An account may belong to an exchange or another service holding assets for many users.
- **Classic Stellar assets only.** SIFT currently supports classic assets on Stellar Mainnet.

The report displays coverage information alongside its findings so users can see which records were examined and where gaps remain.

## Run SIFT locally

You need Node.js 24 or later.

Clone the repository and install the dependencies:

```bash
git clone https://github.com/Queenxrypt/sift.git
cd sift
npm install
npm run dev
```

The development server starts at `http://localhost:5173`.

To run the production build:

```bash
npm run build
npm start
```

SIFT runs as a single server process. Investigation data is held in memory, so the server needs to stay running while scans are in progress.

### Tests and checks

| Command | Purpose |
|---|---|
| `npm test` | Runs 214 unit tests without network requests. |
| `npm run typecheck` | Checks TypeScript types. |
| `npm run lint` | Checks code quality. |
| `npm run test:mainnet` | Runs integration tests against Stellar Mainnet. |
| `npm run capture:example` | Runs the CLPX investigation and updates the saved example report. |

## Project structure

```text
server/
  horizon/       Stellar Horizon requests and rate limits
  jobs/          Investigation scans and queue management
  services/      Supply, holders, trading, accounts and findings
    patterns/    The 19 forensic rules

shared/          Shared types and exact arithmetic
src/             React interface
  example/       Saved CLPX investigation
tests/           Unit and Mainnet integration tests
```

SIFT is built with TypeScript, Node.js, React and Vite. The server uses native Node.js APIs for its backend operations.

---

SIFT analyses publicly available Stellar ledger records. Its findings describe on-chain activity and should be assessed in the context of the evidence and coverage shown in each report.
