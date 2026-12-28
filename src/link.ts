import { type AssetId, splitCanonical, validateAssetId } from '../shared/assetId.ts'
import { isPublicKey } from '../shared/strkey.ts'

export interface SharedLink {
  asset: AssetId | null
  account: string | null
  /** What an invalid asset link held, so that it can be corrected in the form. */
  typed: AssetId | null
  /** Why the link could not be followed as written. */
  problem: string | null
}

/** Reads ?asset=CODE:ISSUER&account=G… so that a report can be linked to. */
export function readLink(search: string): SharedLink {
  const query = new URLSearchParams(search)
  const rawAsset = query.get('asset')
  const rawAccount = query.get('account')
  const problems: string[] = []
  let asset: AssetId | null = null
  let typed: AssetId | null = null

  if (rawAsset !== null) {
    const parts = splitCanonical(rawAsset)
    const result = parts && validateAssetId(parts.code, parts.issuer)
    if (result?.ok) asset = result.asset
    else {
      typed = parts ?? { code: rawAsset.trim(), issuer: '' }
      const reason = result ? Object.values(result.errors).join(' ') : 'It should be an asset code and an issuer key, written CODE:ISSUER.'
      problems.push(`The asset in this link is not valid. ${reason}`)
    }
  } else if (rawAccount !== null) {
    problems.push('This link names an account but no asset. SIFT examines an account’s activity in one asset, so enter the asset below.')
  }

  const account = rawAccount !== null && isPublicKey(rawAccount) ? rawAccount : null
  if (rawAccount !== null && !account) {
    problems.push(`The account in this link is not a valid Stellar address.${asset ? ' The asset report is shown instead.' : ''}`)
  }
  return { asset, account, typed, problem: problems.length > 0 ? problems.join(' ') : null }
}
