import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHorizonClient, HorizonError } from '../../server/horizon/client.ts'
import { createLimiter } from '../../server/horizon/limiter.ts'
import { createRunner } from '../../server/jobs/runner.ts'

/** A client on a clock that moves only when it sleeps, so long waits are instant. */
function clocked(reply: (call: number, time: number) => Response, options = {}) {
  let time = Date.parse('2026-12-27T12:00:00Z')
  const start = time
  const sent: number[] = []
  const get = createHorizonClient({
    now: () => time,
    sleep: async (ms) => { time += ms },
    fetch: async () => {
      sent.push((time - start) / 1000)
      return reply(sent.length, time)
    },
    ...options,
  })
  return { get, sent }
}
const limited = (after?: string, status = 429) => new Response('{}', { status, headers: after === undefined ? {} : { 'retry-after': after } })
const ok = () => Response.json({})

test('waits as long as Horizon asks, beyond ten seconds', async () => {
  const seconds = clocked((call) => (call === 1 ? limited('60') : ok()))
  assert.equal((await seconds.get('/x')).retries, 1)
  assert.deepEqual(seconds.sent, [0, 60])
  // The header may also be a date, and may come with a 503.
  const date = clocked((call, time) => (call === 1 ? limited(new Date(time + 45_000).toUTCString(), 503) : ok()))
  await date.get('/x')
  assert.deepEqual(date.sent, [0, 45])
})

test('one rate limit holds back every other request', async () => {
  const { get, sent } = clocked((call) => (call === 1 ? limited('30') : ok()))
  await Promise.all([get('/a'), get('/b').then(() => get('/c'))])
  assert.ok(sent.slice(2).every((at) => at >= 30), String(sent))
})

test('gives up after a fixed number of attempts, and never waits without limit', async () => {
  const repeated = clocked(() => limited('20'))
  await assert.rejects(repeated.get('/x'), { kind: 'rate_limited' })
  assert.deepEqual(repeated.sent, [0, 20, 40])

  const { get, sent } = clocked(() => limited('3600'))
  await assert.rejects(get('/x'), (error: HorizonError) => error.kind === 'rate_limited' && /wait of 3600 seconds/.test(error.message))
  // Asking again too early does not send a request.
  await assert.rejects(get('/y'), { kind: 'rate_limited' })
  assert.deepEqual(sent, [0])
})

test('an unusable Retry-After falls back to the normal delay', async () => {
  for (const value of [undefined, 'soon', '0', '-5']) {
    const { get, sent } = clocked((call) => (call === 1 ? limited(value) : ok()))
    await get('/x')
    assert.deepEqual(sent, [0, 0.5], String(value))
  }
})

test('a rate limit pauses a job instead of dropping its optional work', async () => {
  let blocked = true
  const done: string[] = []
  const runner = createRunner<string>({
    limiter: createLimiter({ cooldownMs: 0 }),
    tolerate: () => true,
    step: async (task) => {
      if (blocked) throw new HorizonError('rate_limited', 'Wait.', '', 0)
      done.push(task)
      return { healthy: true, done: true }
    },
  })
  runner.add(['a', 'b', 'c'])
  runner.start()
  await runner.settled()
  assert.deepEqual([runner.state, runner.pauseReason], ['paused', 'errors'])
  blocked = false
  runner.start()
  await runner.settled()
  assert.equal(runner.state, 'finished')
  assert.deepEqual(done.sort(), ['a', 'b', 'c'])
})
