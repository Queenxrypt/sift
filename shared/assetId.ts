import { isPublicKey } from './strkey.ts'

/** Classic asset identity: code + issuer. Used by both the form and the API. */
export interface AssetId {
  code: string
  issuer: string
}

export type AssetField = 'code' | 'issuer'
export type AssetIdResult =
  | { ok: true; asset: AssetId }
  | { ok: false; errors: Partial<Record<AssetField, string>> }

/** Asset codes are case-sensitive on Stellar, so the code is never re-cased. */
export function validateAssetId(rawCode: string, rawIssuer: string): AssetIdResult {
  const code = rawCode.trim()
  const issuer = rawIssuer.trim()
  const errors: Partial<Record<AssetField, string>> = {}

  if (!code) errors.code = 'Enter an asset code.'
  else if (!/^[A-Za-z0-9]{1,12}$/.test(code)) {
    errors.code = 'Asset codes are 1 to 12 letters or digits.'
  }

  if (!issuer) errors.issuer = 'Enter the issuer public key.'
  else if (!/^G[A-Z2-7]{55}$/.test(issuer)) {
    errors.issuer = 'Issuer keys start with G and are 56 characters (A-Z and 2-7).'
  } else if (!isPublicKey(issuer)) {
    errors.issuer = 'This key fails its checksum. Check it for a mistyped character.'
  }

  return errors.code || errors.issuer
    ? { ok: false, errors }
    : { ok: true, asset: { code, issuer } }
}

/** Splits the canonical CODE:ISSUER form. Returns null for anything else. */
export function splitCanonical(value: string): AssetId | null {
  const parts = value.trim().split(':')
  return parts.length === 2 && parts[0] && parts[1]
    ? { code: parts[0].trim(), issuer: parts[1].trim() }
    : null
}
