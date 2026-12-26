import type { AssetId } from '../shared/assetId.ts'
import type { ApiError, AssetReport } from '../shared/report.ts'

export type LookupResult = { ok: true; report: AssetReport } | { ok: false; error: ApiError }

/** Rejects only when the request is aborted. Every other failure is a result. */
export async function lookUpAsset(asset: AssetId, signal: AbortSignal): Promise<LookupResult> {
  try {
    const query = new URLSearchParams({ code: asset.code, issuer: asset.issuer })
    const response = await fetch(`/api/asset?${query}`, { signal })
    const body = await response.json()
    return response.ok
      ? { ok: true, report: body as AssetReport }
      : { ok: false, error: (body as { error: ApiError }).error }
  } catch (cause) {
    if (signal.aborted) throw cause
    return {
      ok: false,
      error: {
        code: 'network',
        message: 'Could not reach the SIFT server. Check that it is running and try again.',
      },
    }
  }
}
