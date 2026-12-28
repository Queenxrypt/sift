import assert from 'node:assert/strict'
import { test } from 'node:test'
import { minimumSeconds, REQUESTS_PER_HOUR, RESERVED_FOR_LOOKUPS } from '../../shared/jobs.ts'
import { createBudget } from '../../server/horizon/budget.ts'
import { createLimiter } from '../../server/horizon/limiter.ts'

const HOUR = 3_600_000

/** A budget on a clock that moves only while it sleeps. */
function clocked(options = {}) {
  let time = 0
  const budget = createBudget({ now: () => time, sleep: async (ms) => { await new Promise(setImmediate); time += ms }, ...options })
  return { budget, now: () => time, wait: (ms: number) => { time += ms } }
}

test('never sends more than the limit in any second or any hour', async () => {
  const { budget, now } = clocked({ perSecond: 20, perHour: 3600, reserved: 360 })
  const sent: number[] = []
  // Four scans at once, asking for more than two hours' worth.
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let i = 0; i < 1900; i++) {
      await budget.take(false)
      sent.push(now())
    }
  }))
  const most = (window: number) => {
    let peak = 0
    for (let from = 0, to = 0; to < sent.length; to++) {
      while (sent[to]! - sent[from]! >= window) from++
      peak = Math.max(peak, to - from + 1)
    }
    return peak
  }
  assert.equal(sent.length, 7600)
  assert.equal(most(1000), 20)
  assert.equal(most(HOUR), 3240)
})

test('lookups use the reserve when scans have used their share, then wait too', async () => {
  const { budget, now } = clocked({ perSecond: 1e6, perHour: 100, reserved: 10 })
  for (let i = 0; i < 90; i++) await budget.take(false)
  assert.ok(budget.delay(false) > HOUR - 1000)
  assert.equal(budget.delay(true), 0)
  for (let i = 0; i < 10; i++) await budget.take(true)
  assert.equal(now(), 0)
  assert.equal(budget.used, 100)
  assert.ok(budget.delay(true) > 0)
})

test('a lookup goes ahead of scans that are already waiting', async () => {
  const { budget } = clocked({ perSecond: 1, perHour: 1000, reserved: 10 })
  await budget.take(false)
  const order: string[] = []
  await Promise.all([
    budget.take(false).then(() => order.push('scan 1')),
    budget.take(false).then(() => order.push('scan 2')),
    budget.take(true).then(() => order.push('lookup')),
  ])
  assert.deepEqual(order, ['lookup', 'scan 1', 'scan 2'])
})

test('a cancelled request gives up its place and is not counted', async () => {
  const budget = createBudget({ perSecond: 1 })
  await budget.take(false)
  const controller = new AbortController()
  const waiting = budget.take(false, controller.signal)
  assert.equal(budget.scansWaiting, 1)
  controller.abort()
  await assert.rejects(waiting, { name: 'AbortError' })
  assert.deepEqual([budget.scansWaiting, budget.used], [0, 1])
})

test('investigations take turns, however many requests each has waiting', async () => {
  const limiter = createLimiter({ start: 1, max: 1 })
  await limiter.acquire('first')
  const order: string[] = []
  const ask = (owner: string) => limiter.acquire(owner).then(() => { order.push(owner); limiter.release(true) })
  const all = [...Array.from({ length: 12 }, () => ask('large')), ask('small'), ask('small'), ask('other')]
  limiter.release(true)
  await Promise.all(all)
  assert.deepEqual(order.slice(0, 5), ['large', 'small', 'other', 'large', 'small'])
  assert.equal(order.length, 15)
})

test('a cancelled turn frees its place and does not slow other requests', async () => {
  const limiter = createLimiter({ start: 1, max: 4, cooldownMs: 0 })
  await limiter.acquire('a')
  const controller = new AbortController()
  const cancelled = limiter.acquire('a', controller.signal)
  const next = limiter.acquire('b')
  controller.abort()
  await assert.rejects(cancelled)
  limiter.release(null)
  await next
  assert.equal(limiter.limit, 1)
})

test('estimates the least time a scan can take', () => {
  assert.equal(minimumSeconds(1000), 50)
  assert.ok(minimumSeconds(REQUESTS_PER_HOUR - RESERVED_FOR_LOOKUPS) < 3600)
  // USDC holders: 13,259 pages, or four full hours of requests and a little more.
  assert.equal(Math.floor(minimumSeconds(13_259) / 3600), 4)
})
