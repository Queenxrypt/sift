import type { AssetId } from '../shared/assetId.ts'
import type { JobResult } from '../shared/jobs.ts'
import type { ApiError, AssetReport } from '../shared/report.ts'

export type LookupResult = { ok: true; report: AssetReport } | { ok: false; error: ApiError }

type Reply<T> = { ok: true; body: T } | { ok: false; error: ApiError }

/** Rejects only when the request is aborted. Every other failure is a result. */
async function request<T>(
  path: string,
  asset: AssetId,
  init: RequestInit & { signal: AbortSignal },
  extra: Record<string, string> = {},
): Promise<Reply<T>> {
  try {
    const query = new URLSearchParams({ code: asset.code, issuer: asset.issuer, ...extra })
    const response = await fetch(`${path}?${query}`, init)
    const body = await response.json()
    return response.ok
      ? { ok: true, body: body as T }
      : { ok: false, error: (body as { error: ApiError }).error }
  } catch (cause) {
    if (init.signal.aborted) throw cause
    return {
      ok: false,
      error: {
        code: 'network',
        message: 'Could not reach the SIFT server. Check that it is running and try again.',
      },
    }
  }
}

export async function lookUpAsset(asset: AssetId, signal: AbortSignal): Promise<LookupResult> {
  const reply = await request<AssetReport>('/api/asset', asset, { signal })
  return reply.ok ? { ok: true, report: reply.body } : reply
}

export type JobAction = 'read' | 'start' | 'restart' | 'pause' | 'older'

/** Reads or controls a server job such as /api/holders. */
export async function controlJob<J>(
  base: string,
  action: JobAction,
  asset: AssetId,
  signal: AbortSignal,
  account?: string,
): Promise<JobResult<J>> {
  const path = { read: '', start: '/start', restart: '/start', pause: '/pause', older: '/older' }[action]
  const reply = await request<J>(
    `${base}${path}`,
    asset,
    { signal, method: action === 'read' ? 'GET' : 'POST' },
    { ...(action === 'restart' && { restart: '1' }), ...(account && { account }) },
  )
  return reply.ok ? { ok: true, job: reply.body } : reply
}
