import type { Finding, FindingCategory, RuleCheck } from '../../../shared/patterns.ts'
import { accountLinks, balanceChanges, largeFlows, largeTransfers, manyCounterparties, rapidMovement, repeatedInteractions, repeatedTransfers, trustlineChanges } from './accounts.ts'
import { holdersWhoTrade, recurringAccounts } from './cross.ts'
import { holderShift, largeHolder, otherLocations, topHolders } from './holders.ts'
import type { PatternInput } from './input.ts'
import { notChecked, type Rule, toFinding } from './rule.ts'
import { activitySpikes, largeTrades, tradingConcentration, twoWayTrading } from './trading.ts'

/** Run in this order. The last rule draws on the findings before it. */
export const RULES: Rule[] = [
  topHolders,
  largeHolder,
  otherLocations,
  holderShift,
  activitySpikes,
  largeTrades,
  tradingConcentration,
  twoWayTrading,
  largeTransfers,
  repeatedTransfers,
  rapidMovement,
  repeatedInteractions,
  largeFlows,
  manyCounterparties,
  balanceChanges,
  trustlineChanges,
  accountLinks,
  holdersWhoTrade,
  recurringAccounts,
]

const ORDER: FindingCategory[] = ['cross', 'holders', 'trading', 'transfers', 'accounts']

export function analysePatterns(input: PatternInput): { findings: Finding[]; checks: RuleCheck[] } {
  const findings: Finding[] = []
  const checks: RuleCheck[] = []
  for (const rule of RULES) {
    const result = rule.needsSupply && input.supply.denominator === null ? notChecked('Horizon’s supply figures were missing or incomplete, so shares of supply are unknown.') : rule.run(input, findings)
    const { id, category, title } = rule
    if (result.outcome === 'found') {
      const finding = toFinding(rule, result.draft)
      findings.push(finding)
      checks.push({ id, category, title, outcome: 'found', detail: finding.observed })
    } else checks.push({ id, category, title, outcome: result.outcome, detail: result.detail })
  }
  const reported = new Set(findings.map((finding) => finding.id))
  for (const finding of findings) finding.related = finding.related.filter((id) => reported.has(id))
  const order = <T extends { category: FindingCategory }>(list: T[]) =>
    list.toSorted((a, b) => ORDER.indexOf(a.category) - ORDER.indexOf(b.category))
  return { findings: order(findings), checks: order(checks) }
}
