/** Classic asset identity: code + issuer. Used by both the form and the API. */
export interface AssetId {
  code: string
  issuer: string
}

export type AssetField = 'code' | 'issuer'
export type AssetIdResult =
  | { ok: true; asset: AssetId }
  | { ok: false; errors: Partial<Record<AssetField, string>> }

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const ACCOUNT_VERSION_BYTE = 6 << 3 // "G..." keys

/** CRC16-XModem, the checksum used by Stellar's strkey format. */
function crc16(bytes: Uint8Array): number {
  let crc = 0
  for (const byte of bytes) {
    crc ^= byte << 8
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
    }
  }
  return crc
}

/** True for a well-formed account public key, including its checksum. */
export function isPublicKey(value: string): boolean {
  if (!/^G[A-Z2-7]{55}$/.test(value)) return false
  const bytes = new Uint8Array(35)
  let buffer = 0
  let bits = 0
  let index = 0
  for (const char of value) {
    buffer = ((buffer << 5) | BASE32.indexOf(char)) & 0xfff
    bits += 5
    if (bits >= 8) {
      bits -= 8
      bytes[index++] = (buffer >> bits) & 0xff
    }
  }
  const checksum = bytes[33]! | (bytes[34]! << 8)
  return bytes[0] === ACCOUNT_VERSION_BYTE && crc16(bytes.subarray(0, 33)) === checksum
}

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
