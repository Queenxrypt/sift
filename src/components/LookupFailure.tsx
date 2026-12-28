import type { ApiError, ApiErrorCode } from '../../shared/report.ts'

const TITLES: Record<ApiErrorCode, string> = {
  invalid_input: 'That asset cannot be looked up',
  issuer_not_found: 'Issuer not found',
  asset_not_found: 'Asset not found',
  rate_limited: 'Horizon is limiting requests',
  timeout: 'Horizon took too long to respond',
  network: 'Connection problem',
  upstream: 'Horizon could not answer',
  busy: 'SIFT is busy',
  internal: 'Something went wrong',
}

const NOT_RETRYABLE: ApiErrorCode[] = ['invalid_input', 'issuer_not_found', 'asset_not_found']

export function LookupFailure({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  return (
    <section className="failure">
      <h2>{TITLES[error.code]}</h2>
      <p>{error.message}</p>
      {error.fields && <p>{Object.values(error.fields).join(' ')}</p>}
      <div className="actions">
        {!NOT_RETRYABLE.includes(error.code) && (
          <button type="button" onClick={onRetry}>Try again</button>
        )}
        {error.evidenceUrl && (
          <a href={error.evidenceUrl} target="_blank" rel="noreferrer">View the Horizon request</a>
        )}
      </div>
    </section>
  )
}
