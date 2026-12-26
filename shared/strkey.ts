/** Stellar's text form for keys: base32 of version byte, 32 bytes and checksum. */
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const ACCOUNT = 6 << 3 // "G..."
const CONTRACT = 2 << 3 // "C..."

/** CRC16-XModem. */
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
  return bytes[0] === ACCOUNT && crc16(bytes.subarray(0, 33)) === checksum
}

export function encodeContractId(id: Uint8Array): string {
  const bytes = new Uint8Array(35)
  bytes[0] = CONTRACT
  bytes.set(id, 1)
  const checksum = crc16(bytes.subarray(0, 33))
  bytes[33] = checksum & 0xff
  bytes[34] = checksum >> 8
  let text = ''
  let buffer = 0
  let bits = 0
  for (const byte of bytes) {
    buffer = ((buffer << 8) | byte) & 0xfff
    bits += 8
    while (bits >= 5) {
      bits -= 5
      text += BASE32[(buffer >> bits) & 31]
    }
  }
  return text
}
