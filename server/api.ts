import type { IncomingMessage, ServerResponse } from 'node:http'
import { validateAssetId } from '../shared/assetId.ts'
import type { ApiError, ApiErrorCode } from '../shared/report.ts'
import { createHorizonClient, HorizonError, type HorizonGet } from './horizon/client.ts'
import { investigateAsset, LookupError } from './services/asset.ts'

const HTTP_STATUS: Record<ApiErrorCode, number> = {
  invalid_input: 400,
  issuer_not_found: 404,
  asset_not_found: 404,
  rate_limited: 503,
  timeout: 504,
  network: 502,
  upstream: 502,
  internal: 500,
}

function toApiError(error: unknown): ApiError {
  if (error instanceof LookupError) return error.detail
  if (error instanceof HorizonError) {
    return {
      code: error.kind === 'not_found' ? 'upstream' : error.kind,
      message: `${error.message} The asset could not be checked, so this is not a statement about whether it exists.`,
      evidenceUrl: error.url,
    }
  }
  console.error(error)
  return { code: 'internal', message: 'SIFT hit an unexpected error.' }
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(JSON.stringify(body))
}

/** Handles /api requests. Returns false when the request is not for the API. */
export function createApi(get: HorizonGet = createHorizonClient()) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (!url.pathname.startsWith('/api/')) return false

    if (req.method !== 'GET' || url.pathname !== '/api/asset') {
      sendJson(res, 404, { error: { code: 'internal', message: 'Unknown API route.' } })
      return true
    }
    const input = validateAssetId(
      url.searchParams.get('code') ?? '',
      url.searchParams.get('issuer') ?? '',
    )
    if (!input.ok) {
      const error: ApiError = {
        code: 'invalid_input',
        message: 'Check the asset code and issuer.',
        fields: input.errors,
      }
      sendJson(res, 400, { error })
      return true
    }
    try {
      sendJson(res, 200, await investigateAsset(get, input.asset))
    } catch (cause) {
      const error = toApiError(cause)
      sendJson(res, HTTP_STATUS[error.code], { error })
    }
    return true
  }
}
