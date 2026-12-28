import { formatAmount, groupDigits, parseAmount } from '../../../shared/decimal.ts'
import type { FindingItem } from '../../../shared/patterns.ts'
import { HORIZON_URL } from '../../horizon/client.ts'
import { accountEvidence, addsUp, coversRecent, day, type PatternInput, RECENT_DAYS, recentStart, supplyOf } from './input.ts'
import { found, knownShare, none, notChecked, type Rule, share, shareAtLeast, signed } from './rule.ts'

const TOP = 10
const MAJORITY = 50n
const LARGE_SHARE = 10n
const SHIFT_POINTS = 5n

export const partialHolders = 'The holder scan did not finish, or could not read every record, so some accounts are missing.'
const accountsNotOwners =
  'These are accounts, not owners. An exchange or custodian account can hold funds for many people.'
const scanPeriod = (input: PatternInput) => `Current balances, as read by ${day(input.holders!.readAt)}.`

/** The ten largest accounts together hold more than half of the supply. */
export const topHolders: Rule = {
  id: 'top-holders',
  needsSupply: true,
  category: 'holders',
  title: 'Most of the supply is held by ten accounts',
  run(input) {
    if (!input.holders) return notChecked('The holder scan has not been run.')
    const { data, complete } = input.holders
    const top = data.concentration.find((row) => row.top === TOP)
    if (!top?.shareOfSupply) return notChecked('The supply figures read with the holders were missing or incomplete.')
    if (!shareAtLeast(parseAmount(top.amount), supplyOf(input), MAJORITY)) {
      const settled = complete || (top.maxShareOfSupply !== null && Number(top.maxShareOfSupply) < Number(MAJORITY))
      return settled
        ? none(`The ten largest accounts hold ${top.shareOfSupply}% of supply, below 50%.`)
        : notChecked(partialHolders)
    }
    return found({
      observed: `The ${top.accounts} largest accounts hold ${groupDigits(top.amount)} ${input.asset.code}, which is ${top.shareOfSupply}% of supply.`,
      interpretation:
        'A few accounts could change the available supply by moving their balances. Issuer reserves, exchanges and custodians commonly cause this.',
      items: data.holders.slice(0, TOP).map((holder, index) => ({
        accounts: [holder.account],
        text: `Holder ${index + 1}${holder.cannotSign ? '. Its signers cannot authorize a payment, so the balance is locked' : ''}`,
        measurements: [
          { label: 'Balance', value: groupDigits(holder.balance) },
          { label: 'Share of supply', value: knownShare(holder.shareOfSupply) },
        ],
        evidence: [accountEvidence(holder.account)],
      })),
      period: scanPeriod(input),
      method: 'Add the ten largest account balances and divide by total supply. Triggers at 50% or more.',
      thresholdReason: 'At half, ten accounts hold more than every other location combined.',
      strength: complete ? 'strong' : 'moderate',
      strengthReason: complete
        ? 'Every trustline was read.'
        : 'Accounts not yet read could only raise the share.',
      limitations: [accountsNotOwners, ...(complete ? [] : [partialHolders])],
    })
  },
}

/** One account holds at least a tenth of the supply. */
export const largeHolder: Rule = {
  id: 'large-holder',
  needsSupply: true,
  category: 'holders',
  title: 'Single accounts hold a large share of supply',
  run(input) {
    if (!input.holders) return notChecked('The holder scan has not been run.')
    const { data, complete } = input.holders
    const large = data.holders.filter((holder) => shareAtLeast(parseAmount(holder.balance), supplyOf(input), LARGE_SHARE))
    if (large.length === 0) {
      return complete ? none('No account holds 10% or more of supply.') : notChecked(partialHolders)
    }
    return found({
      observed: `${large.length === 1 ? 'One account holds' : `${large.length} accounts each hold`} at least 10% of supply.`,
      interpretation: 'A transfer or sale by one of these accounts could be large next to normal activity.',
      items: large.map((holder) => ({
        accounts: [holder.account],
        text: [
          holder.cannotSign && 'Its signers cannot authorize a payment, so the balance is locked.',
          holder.homeDomain && `States the home domain ${holder.homeDomain}, which is not verified.`,
        ].filter(Boolean).join(' ') || 'Large individual balance',
        measurements: [
          { label: 'Balance', value: groupDigits(holder.balance) },
          { label: 'Share of supply', value: knownShare(holder.shareOfSupply) },
        ],
        evidence: [accountEvidence(holder.account)],
      })),
      period: scanPeriod(input),
      method: 'Divide each account balance by total supply. Triggers at 10% or more.',
      thresholdReason: 'At 10%, one account holds one in every ten units, as much as ten accounts of 1% each.',
      strength: complete ? 'strong' : 'moderate',
      strengthReason: complete ? 'Every trustline was read.' : 'These balances were read directly. Other large accounts may not be read yet.',
      limitations: [accountsNotOwners, ...(complete ? [] : [partialHolders])],
    })
  },
}

/** Pools, contracts or claimable balances hold a large share. Kept separate from accounts. */
export const otherLocations: Rule = {
  id: 'other-locations',
  needsSupply: true,
  category: 'holders',
  title: 'A large share of supply is outside ordinary accounts',
  run(input) {
    const supply = supplyOf(input)
    const items: FindingItem[] = []
    for (const key of ['claimable_balances', 'liquidity_pools', 'contracts']) {
      const row = input.supply.components.find((component) => component.key === key)
      if (!row?.amount || !shareAtLeast(parseAmount(row.amount), supply, LARGE_SHARE)) continue
      items.push({
        accounts: [],
        text: `${row.label}, all together`,
        measurements: [
          { label: 'Amount', value: groupDigits(row.amount) },
          { label: 'Share of supply', value: `${share(parseAmount(row.amount), supply)}` },
          ...(row.count === null ? [] : [{ label: 'Count', value: groupDigits(String(row.count)) }]),
        ],
        evidence: [
          {
            kind: 'query',
            label: 'Asset record',
            url: `${HORIZON_URL}/assets?asset_code=${input.asset.code}&asset_issuer=${input.asset.issuer}`,
          },
        ],
      })
    }
    for (const pool of input.holders?.data.pools.largest ?? []) {
      if (!shareAtLeast(parseAmount(pool.balance), supply, LARGE_SHARE)) continue
      items.push({
        accounts: [],
        text: `One liquidity pool, paired with ${pool.pairedWith}`,
        measurements: [
          { label: 'Amount', value: groupDigits(pool.balance) },
          { label: 'Share of supply', value: knownShare(pool.shareOfSupply) },
        ],
        evidence: [{ kind: 'query', label: 'Pool record', url: pool.evidenceUrl }],
      })
    }
    if (items.length === 0) return none('Claimable balances, pools and contracts each hold less than 10% of supply.')
    return found({
      observed: 'At least one kind of location other than an ordinary account holds 10% or more of supply.',
      interpretation:
        'These balances do not appear in holder rankings, so account figures alone would understate how supply is spread. Lending, bridges and market making commonly use them.',
      items,
      period: 'Current balances.',
      method: 'Divide each location’s total by total supply, and each large pool’s balance likewise. Triggers at 10% or more.',
      thresholdReason: 'The same level used for a single account, so that locations can be compared.',
      strength: 'strong',
      strengthReason: 'These are Horizon’s own totals for the asset.',
      limitations: ['Horizon does not list which contracts hold the asset, so contract balances appear only as a total.'],
    })
  },
}

/** The current top ten hold notably more or less than they did 30 days ago. */
export const holderShift: Rule = {
  id: 'holder-shift',
  needsSupply: true,
  category: 'holders',
  title: 'The largest holders’ share changed in the last 30 days',
  run(input) {
    if (!input.holders) return notChecked('The holder scan has not been run.')
    const start = recentStart(input)
    const top = input.holders.data.holders.slice(0, TOP)
    // Ranks can be settled before a scan ends, once too little is unread to change them.
    const settled = input.holders.complete || (top.length === TOP && top.every((holder) => holder.rankConfirmed))
    const rows = top.flatMap((holder) => {
      const entry = input.accounts.find((item) => item.account === holder.account)
      return entry && coversRecent(entry, start) ? [{ holder, entry, change: entry.activity.netSince(start) }] : []
    })
    const missing = top.length - rows.length
    const unexplained = rows.filter(({ entry }) => addsUp(entry) === false).length
    const mismatch = `The movements read for ${unexplained} of these accounts do not add up to the current balance, so some may be missing.`
    const named = settled ? 'ten largest accounts' : 'ten largest accounts read so far'
    if (rows.length === 0) return notChecked('None of the ten largest accounts could be read back 30 days.')
    const total = rows.reduce((sum, row) => sum + row.change, 0n)
    const size = total < 0n ? -total : total
    if (!shareAtLeast(size, supplyOf(input), SHIFT_POINTS)) {
      const detail = `Balances of ${rows.length} of the ${named} changed by ${signed(total)} ${input.asset.code} in all, below 5% of supply.`
      const gaps = [
        ...(settled ? [] : [partialHolders]),
        ...(missing > 0 ? [`The other ${missing} could not be read back 30 days.`] : []),
        ...(unexplained > 0 ? [mismatch] : []),
      ]
      return gaps.length === 0 ? none(detail) : notChecked([detail, ...gaps].join(' '))
    }
    return found({
      observed: `${rows.length} of ${settled ? 'today’s' : 'the'} ${named} together hold ${groupDigits(formatAmount(size))} ${input.asset.code} ${total < 0n ? 'less' : 'more'} than 30 days ago, ${share(size, supplyOf(input))} of supply.`,
      interpretation: 'Supply has recently become more or less concentrated among these accounts. Issuance, custody moves and exchange deposits can all do this.',
      items: rows
        .filter((row) => row.change !== 0n)
        .sort((a, b) => ((a.change < 0n ? -a.change : a.change) < (b.change < 0n ? -b.change : b.change) ? 1 : -1))
        .map(({ holder, change }) => ({
          accounts: [holder.account],
          text: `${change < 0n ? 'Decreased' : 'Increased'} over 30 days`,
          measurements: [
            { label: 'Balance now', value: groupDigits(holder.balance) },
            { label: 'Change', value: signed(change) },
            { label: 'Change as share of supply', value: share(change < 0n ? -change : change, supplyOf(input)) },
          ],
          evidence: [accountEvidence(holder.account)],
        })),
      period: `Last ${RECENT_DAYS} days, from ${day(start)}.`,
      method: 'For each current top-ten account, add everything received and subtract everything sent since the start date. Triggers when the total is 5% of supply or more.',
      thresholdReason: 'A 5-point move in a month is half of one 10% holder, large enough to change who dominates.',
      strength: 'limited',
      strengthReason: 'Rebuilt from transfers. Horizon keeps no past holder lists.',
      limitations: [
        'Accounts that left the top ten during the period are not seen.',
        ...(settled ? [] : [partialHolders]),
        ...(unexplained > 0 ? [mismatch] : []),
        ...(missing > 0 ? [`${missing} of the ten accounts could not be read back 30 days and are left out.`] : []),
      ],
    })
  },
}
