import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { JobResult } from '../../shared/jobs.ts'
import type { ApiErrorCode } from '../../shared/report.ts'
import { followJob, type JobView } from '../../src/followJob.ts'

type Fake = { state: string; pauseReason?: string | null }
const is = (state: string, pauseReason: string | null = null): JobResult<Fake> => ({ ok: true, job: { state, pauseReason } })
const fails = (code: ApiErrorCode = 'network'): JobResult<Fake> => ({ ok: false, error: { code, message: 'No answer.' } })

/** Answers requests in order, and settles once nothing more is asked. */
async function follow(replies: JobResult<Fake>[], { autoStart = false, act = '' } = {}) {
  const asked: string[] = []
  const views: Partial<JobView<Fake>>[] = []
  let view: JobView<Fake> = { job: null, error: null, busy: false, retrying: false, lost: false }
  const follower = followJob<Fake>({
    autoStart, pollMs: 1, retryMs: 1, maxRetryMs: 2,
    control: async (action) => {
      asked.push(action)
      return replies.shift() ?? is('finished')
    },
    update: (patch) => {
      view = { ...view, ...patch }
      views.push(view)
    },
  })
  follower.act('read')
  const quiet = async () => {
    for (let before = -1; before !== asked.length; ) {
      before = asked.length
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  await quiet()
  if (act) {
    follower.act(act as 'read')
    await quiet()
  }
  follower.stop()
  return { asked, views, view }
}

test('failed progress checks are retried until the job answers again', async () => {
  const { asked, views, view } = await follow([is('running'), ...Array.from({ length: 8 }, () => fails()), is('running'), is('finished')])
  assert.equal(asked.length, 11)
  assert.ok(asked.every((action) => action === 'read'))
  // The last progress stays on screen beside the problem.
  assert.ok(views.some((one) => one.retrying && one.error && one.job?.state === 'running'))
  assert.deepEqual(view, { job: { state: 'finished', pauseReason: null }, error: null, busy: false, retrying: false, lost: false })
})

test('a request that can never succeed is not repeated', async () => {
  const { asked, view } = await follow([fails('invalid_input')])
  assert.deepEqual(asked, ['read'])
  assert.equal(view.retrying, false)
})

test('a scan paused for being unwatched resumes when its page returns', async () => {
  const { asked } = await follow([is('running'), is('paused', 'idle'), is('running'), is('finished')])
  assert.deepEqual(asked, ['read', 'read', 'start', 'read'])
})

test('other pauses, and scans this page was not following, wait for the user', async () => {
  assert.deepEqual((await follow([is('running'), is('paused', 'user')])).asked, ['read', 'read'])
  assert.deepEqual((await follow([is('running'), is('paused', 'errors')])).asked, ['read', 'read'])
  assert.deepEqual((await follow([is('paused', 'idle')])).asked, ['read'])
})

test('a job the server lost is started again only where that is automatic', async () => {
  assert.deepEqual((await follow([is('running'), is('not_started'), is('finished')], { autoStart: true })).asked, ['read', 'read', 'start'])
  assert.deepEqual((await follow([is('running'), is('not_started')])).asked, ['read', 'read'])
})

test('a failed start does not loop, and reconnecting tries it again', async () => {
  const { asked, view } = await follow([is('not_started'), fails(), is('not_started'), is('finished')], { autoStart: true, act: 'read' })
  assert.deepEqual(asked, ['read', 'start', 'read', 'start'])
  assert.equal(view.job?.state, 'finished')
})

test('a failed pause keeps following the running scan', async () => {
  const asked: string[] = []
  const replies = [is('running'), fails(), is('running'), is('finished')]
  const views: Partial<JobView<Fake>>[] = []
  const follower = followJob<Fake>({
    autoStart: false, pollMs: 20, retryMs: 1,
    control: async (action) => (asked.push(action), replies.shift()!),
    update: (patch) => views.push(patch),
  })
  follower.act('read')
  await new Promise((resolve) => setTimeout(resolve, 5))
  follower.act('pause')
  await new Promise((resolve) => setTimeout(resolve, 150))
  follower.stop()
  assert.deepEqual(asked, ['read', 'pause', 'read', 'read'])
  assert.ok(views.some((one) => one.error && one.retrying))
})

test('says so when the server lost a job, and reads small ones again', async () => {
  // As after a restart: the job was running, and now the server has never heard of it.
  const large = await follow([is('running'), { ok: true, job: { state: 'not_started' } }])
  assert.deepEqual([large.view.job?.state, large.view.lost, large.asked], ['not_started', true, ['read', 'read']])
  const small = await follow([is('running'), { ok: true, job: { state: 'not_started' } }, is('running'), is('finished')], { autoStart: true })
  assert.deepEqual([small.view.job?.state, small.view.lost, small.asked], ['finished', true, ['read', 'read', 'start', 'read']])
  // A first visit has lost nothing.
  const first = await follow([{ ok: true, job: { state: 'not_started' } }, is('finished')], { autoStart: true })
  assert.equal(first.view.lost, false)
})

test('a queued job is followed until it runs', async () => {
  const { asked, view } = await follow([is('queued'), is('queued'), is('running'), is('finished')])
  assert.deepEqual([asked.length, view.job?.state], [4, 'finished'])
})
