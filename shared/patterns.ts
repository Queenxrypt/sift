import type { Job } from './jobs.ts'

export type FindingCategory = 'cross' | 'holders' | 'trading' | 'transfers' | 'accounts'

/**
 * How well the records read support a finding. It says nothing about intent.
 * - strong: every record the rule needs was read.
 * - moderate: older records exist. They could raise the figures, not undo the finding.
 * - limited: measured on a sample or reconstructed, so more records could change it.
 */
export type EvidenceStrength = 'strong' | 'moderate' | 'limited'

export interface Evidence {
  kind: 'operation' | 'account' | 'query'
  label: string
  url: string
  /** Operation ID, for evidence that is one on-chain operation. */
  operation?: string
  /** Read back from Horizon. Null until read, or if that failed. */
  check?: { transaction: string; successful: boolean; at: string } | null
}

export interface FindingItem {
  /** Accounts this item is about, in the order the text needs them. */
  accounts: string[]
  text: string
  measurements: { label: string; value: string }[]
  evidence: Evidence[]
}

export interface Finding {
  id: string
  category: FindingCategory
  title: string
  /** What the records show. Fact only. */
  observed: string
  /** Why it deserves attention, with ordinary explanations. Interpretation. */
  interpretation: string
  items: FindingItem[]
  /** Items beyond those listed. */
  moreItems: number
  period: string
  method: string
  thresholdReason: string
  strength: EvidenceStrength
  strengthReason: string
  limitations: string[]
  /** Other findings this one draws on. */
  related: string[]
}

export interface RuleCheck {
  id: string
  category: FindingCategory
  title: string
  outcome: 'found' | 'none' | 'not_checked'
  detail: string
}

export interface StudiedAccount {
  account: string
  roles: string[]
  operations: number
  from: string | null
  to: string | null
  reachedStart: boolean
  read: boolean
}

export type InputState = 'complete' | 'partial' | 'missing'

export interface PatternAnalysis {
  /** `orderBookPages` tells whether older trades were read after this ran. */
  inputs: { holders: InputState; trading: InputState; orderBookPages: number }
  findings: Finding[]
  checks: RuleCheck[]
  accounts: StudiedAccount[]
  verification: { cited: number; verified: number; failed: number }
}

export interface PatternProgress {
  phase: 'accounts' | 'verifying'
  accountsFound: number
  accountsRead: number
}

export type PatternJob = Job<PatternProgress, PatternAnalysis>
