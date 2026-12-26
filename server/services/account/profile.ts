import type { AccountProfile, TrustlineBalance } from '../../../shared/account.ts'
import type { AssetId } from '../../../shared/assetId.ts'
import { HORIZON_URL } from '../../horizon/client.ts'
import type { HorizonAccount } from '../../horizon/types.ts'

export function describeProfile(record: HorizonAccount, asset: AssetId): AccountProfile {
  const isAsset = (line: { code: string; issuer: string | null }) =>
    line.code === asset.code && line.issuer === asset.issuer
  const rank = (line: TrustlineBalance) => (isAsset(line) ? 0 : line.issuer === null ? 1 : 2)

  const balances = record.balances
    .filter((line) => line.asset_type !== 'liquidity_pool_shares')
    .map((line): TrustlineBalance => ({
      code: line.asset_code ?? 'XLM',
      issuer: line.asset_issuer ?? null,
      balance: line.balance,
      limit: line.limit ?? null,
      authorized: line.is_authorized ?? true,
      committed: line.selling_liabilities ?? '0.0000000',
    }))
    .sort((a, b) => rank(a) - rank(b) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))

  const { thresholds, flags } = record
  const weight = record.signers.reduce((total, signer) => total + signer.weight, 0)
  return {
    assetBalance: balances.find(isAsset) ?? null,
    balances,
    signers: record.signers.map(({ key = '', type = '', weight }) => ({ key, type, weight })),
    thresholds: {
      low: thresholds.low_threshold ?? 0,
      medium: thresholds.med_threshold,
      high: thresholds.high_threshold ?? 0,
    },
    cannotSign: weight < Math.max(1, thresholds.med_threshold),
    flags: {
      required: flags?.auth_required ?? false,
      revocable: flags?.auth_revocable ?? false,
      clawback: flags?.auth_clawback_enabled ?? false,
      immutable: flags?.auth_immutable ?? false,
    },
    homeDomain: record.home_domain || null,
    sponsor: record.sponsor ?? null,
    dataEntries: Object.keys(record.data ?? {}).length,
    lastModifiedAt: record.last_modified_time ?? null,
    evidenceUrl: `${HORIZON_URL}/accounts/${record.account_id}`,
  }
}
