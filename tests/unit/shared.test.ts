import assert from 'node:assert/strict'
import { test } from 'node:test'
import { splitCanonical, validateAssetId } from '../../shared/assetId.ts'
import { groupDigits, parseAmount, percentOf, sumAmounts } from '../../shared/decimal.ts'
import { encodeContractId, isPublicKey } from '../../shared/strkey.ts'

const ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'

test('accepts real keys and rejects a single mistyped character', () => {
  assert.ok(isPublicKey(ISSUER))
  assert.ok(isPublicKey('GDIEKKIQWMIZ4LD3RP3ABPN7X5KEAEWYMR634BRHB7EULIMEVREWLF3G'))
  assert.ok(!isPublicKey(ISSUER.replace('ZSEJ', 'ZSEK')))
  assert.ok(!isPublicKey(ISSUER.slice(0, -1)))
})

test('encodes a contract ID', () => {
  // The contract ID that Mainnet Horizon reports for USDC, and its raw bytes.
  const raw = Buffer.from('adefce59aee52968f76061d494c2525b75659fa4296a65f499ef29e56477e496', 'hex')
  assert.equal(encodeContractId(raw), 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75')
})

test('validates both fields, trims, and preserves code case', () => {
  assert.deepEqual(validateAssetId(' yUSDC ', ` ${ISSUER} `), {
    ok: true,
    asset: { code: 'yUSDC', issuer: ISSUER },
  })
  const empty = validateAssetId('', '')
  assert.ok(!empty.ok && empty.errors.code && empty.errors.issuer)
  assert.ok(!validateAssetId('THIRTEENCHARS', ISSUER).ok)
  assert.ok(!validateAssetId('US-D', ISSUER).ok)
})

test('splits only the canonical form', () => {
  assert.deepEqual(splitCanonical(`USDC:${ISSUER}`), { code: 'USDC', issuer: ISSUER })
  assert.equal(splitCanonical('USDC'), null)
  assert.equal(splitCanonical('USDC:'), null)
  assert.equal(splitCanonical('a:b:c'), null)
})

test('sums exactly where floats would lose precision', () => {
  assert.equal(sumAmounts(['922337203685.4775807', '0.0000001']), '922337203685.4775808')
  assert.equal(sumAmounts(['0.1', '0.2']), '0.3000000')
  assert.equal(sumAmounts([]), '0.0000000')
})

test('rejects malformed amounts', () => {
  for (const value of ['', '1e5', '1.12345678', 'abc', '1,000']) {
    assert.throws(() => parseAmount(value))
  }
})

test('percentages round half up and handle a zero total', () => {
  assert.equal(percentOf('1', '3'), '33.33')
  assert.equal(percentOf('2', '3'), '66.67')
  assert.equal(percentOf('5', '5'), '100.00')
  assert.equal(percentOf('0.00005', '1'), '0.01')
  assert.equal(percentOf('0', '0'), null)
})

test('groups digits without touching the fraction', () => {
  assert.equal(groupDigits('1234567.1234567'), '1,234,567.1234567')
  assert.equal(groupDigits('999'), '999')
})
