import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readLink } from '../../src/link.ts'

const ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'

test('reads a valid link without a problem', () => {
  assert.deepEqual(readLink(''), { asset: null, account: null, typed: null, problem: null })
  const both = readLink(`?asset=USDC:${ISSUER}&account=${ISSUER}`)
  assert.deepEqual([both.asset, both.account, both.problem], [{ code: 'USDC', issuer: ISSUER }, ISSUER, null])
})

test('says what is wrong with an asset link, and keeps what it held', () => {
  for (const bad of ['', 'USDC', `USDC:${ISSUER.slice(0, -1)}A`, 'USDC:GSHORT', `TOO-LONG:${ISSUER}`]) {
    const link = readLink(`?asset=${bad}`)
    assert.equal(link.asset, null, bad)
    assert.match(link.problem!, /asset in this link/, bad)
  }
  const typo = readLink(`?asset=USDC:${ISSUER.slice(0, -1)}A`)
  assert.match(typo.problem!, /checksum/)
  assert.equal(typo.typed!.code, 'USDC')
})

test('says when an account link is wrong, but still opens its asset', () => {
  for (const bad of ['', 'GBAD', `${ISSUER.slice(0, -1)}A`]) {
    const link = readLink(`?asset=USDC:${ISSUER}&account=${bad}`)
    assert.equal(link.asset?.code, 'USDC')
    assert.equal(link.account, null)
    assert.match(link.problem!, /account in this link/, bad)
  }
  assert.match(readLink(`?account=${ISSUER}`).problem!, /no asset/)
})
