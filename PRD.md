# SIFT Product Requirements Document

Version 1.2
Network: Stellar Mainnet only

## 1. Product overview

SIFT is a Stellar on-chain token intelligence and forensic analysis application. A user enters a Stellar classic asset code and issuer public key. SIFT investigates the asset and produces a structured, evidence-backed report that helps the user understand the asset's supply, holders, distribution, trading activity, wallet activity, transactions, and notable on-chain patterns.

The goal is to bring the important parts of an asset investigation into one place, with clear evidence and explanations.

SIFT analyses public on-chain addresses and activity. It does not claim to know the real-world identity of an address owner or make unsupported accusations.

## 2. Problem

Investigating a Stellar asset requires users to move between explorers, inspect holders and transactions, look for trading activity, and manually connect evidence. This is time-consuming and makes it difficult to form a coherent view of an asset.

SIFT gives users one investigation workflow and an organized report.

## 3. Intended users
- Researchers investigating Stellar assets.
- Traders and analysts assessing token distribution and activity.
- Ecosystem participants conducting asset due diligence.
- Developers and investigators examining on-chain behaviour.

## 4. Core user journey
1. User enters an asset code and issuer public key.
2. SIFT validates the asset on Stellar Mainnet.
3. SIFT gathers asset, supply, holder, trading, transaction, and wallet activity data.
4. SIFT analyses distribution, concentration, activity, and notable patterns.
5. SIFT generates a structured report with supporting evidence and links to Mainnet records.
6. The report explains data sources, methodology, time coverage, and any gaps.

## 5. Core product capabilities

### 5.1 Asset identification and overview
- Validate the classic Stellar asset using its code and issuer public key.
- Display asset identity, issuer, and relevant asset information.
- Analyse available supply information and its distribution across relevant balance locations.
- Distinguish ordinary trustline balances, claimable balances, liquidity pool balances, and contract-held balances where data can be obtained.
- Explain how supply figures were derived.

### 5.2 Holder discovery and distribution
- Discover holders of the asset.
- Identify and rank the largest holders.
- Calculate top 10, top 20, and top 50 concentration.
- Show holder balances and percentage shares.
- Separate ordinary accounts from pools and contracts where possible.
- Show holder counts and distribution patterns.
- Explain the denominator and coverage used for each calculation.

### 5.3 Trading activity
- Investigate the asset's trading activity across relevant Stellar markets and trading pairs.
- Discover relevant trading pairs and retrieve available trades.
- Analyse trade volume, frequency, timing, and participants.
- Identify active trading accounts and contracts.
- Highlight notable trades and changes in trading activity.
- Link findings to the underlying Mainnet records.

### 5.4 Wallet and transaction investigation
- Examine relevant wallets and accounts connected to the asset's holders and activity.
- Review relevant transactions, operations, and effects.
- Identify recurring interactions and observable activity patterns.
- Provide transaction-level evidence and account links.
- Distinguish direct account activity from contract-mediated activity where possible.

### 5.5 Forensic pattern analysis
- Identify notable concentration and activity patterns.
- Examine repeated transfers, large movements, recurring counterparties, and unusual changes in activity.
- Explain why a pattern was highlighted.
- Link each observation to the records that support it.
- Use evidence-based, neutral language. A pattern alone does not prove manipulation or wrongdoing.

### 5.6 Investigation report
The report should bring together:
- Asset overview.
- Supply and balance distribution.
- Holder rankings and concentration.
- Trading pairs and activity.
- Relevant wallet and transaction activity.
- Notable patterns and findings.
- Evidence links.
- Sources, methodology, time window, retrieval date, and coverage notes.

## 6. Product principles
- Evidence first. Findings must be traceable to public Mainnet records.
- Transparency. Show the source and method behind each metric.
- Honest coverage. Disclose missing, unavailable, or incomplete data.
- No identity assumptions. An address is not proof of a person's identity or ownership.
- No unsupported accusations. Describe observed behaviour and evidence.
- Useful analysis. Explain what the data means rather than displaying raw records alone.

## 7. Scope decisions
- Stellar Mainnet only.
- Free public infrastructure, primarily Stellar Horizon.
- No paid StellarExpert or Bitquery subscriptions.
- Classic Stellar assets are the initial asset type.
- No Testnet product mode or network selector.
- No wallet connection, signing, trading, custody, or payment features.
- No database or user-account system required for the first MVP.

## 8. Technical challenges to solve during implementation

These are engineering tasks, not reasons to remove the product capabilities:
- Discovering all relevant trading pairs when Horizon trade queries require a base/counter pair.
- Retrieving holder data efficiently for both small and very large assets.
- Reconciling supply across trustlines, claimable balances, pools, and contracts.
- Retrieving relevant transfers and contract-mediated activity when simple payment filters are insufficient.
- Handling endpoint failures, pagination, rate limits, and historical coverage.

The implementation should investigate the best free Mainnet methods for each capability. If a data source cannot support a particular result, SIFT must disclose the gap rather than fabricate it.

## 9. MVP success criteria
- A user can submit a real Stellar Mainnet classic asset.
- SIFT performs a meaningful investigation rather than showing a static dashboard.
- Holder and supply analysis is calculated from retrieved data.
- Trading and wallet activity are investigated through supported data paths.
- Findings include transaction/account evidence.
- The application communicates its coverage and limitations clearly.
- The repository is understandable, runnable, and ready for judging.
