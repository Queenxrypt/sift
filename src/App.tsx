import { useEffect, useState } from 'react'
import { type AssetId, splitCanonical, validateAssetId } from '../shared/assetId.ts'
import { type LookupResult, lookUpAsset } from './api.ts'
import { AssetForm } from './components/AssetForm.tsx'
import { LookupFailure } from './components/LookupFailure.tsx'
import { Report } from './components/Report.tsx'

/** Reads ?asset=CODE:ISSUER so that a lookup can be linked to and reloaded. */
function assetFromUrl(): AssetId | null {
  const parts = splitCanonical(new URLSearchParams(location.search).get('asset') ?? '')
  const result = parts && validateAssetId(parts.code, parts.issuer)
  return result?.ok ? result.asset : null
}

export function App() {
  const [asset, setAsset] = useState(assetFromUrl)
  const [result, setResult] = useState<LookupResult | null>(null)
  const loading = asset !== null && result === null

  useEffect(() => {
    if (!asset) return
    const controller = new AbortController()
    lookUpAsset(asset, controller.signal).then(setResult, () => {
      // Aborted: a newer lookup has replaced this one.
    })
    return () => controller.abort()
  }, [asset])

  function investigate(next: AssetId) {
    history.replaceState(null, '', `?asset=${next.code}:${next.issuer}`)
    setResult(null)
    setAsset({ ...next })
  }

  return (
    <>
      <header className="masthead">
        <span className="wordmark">SIFT</span>
        <span className="network">Stellar Mainnet</span>
      </header>
      <main>
        <h1>Investigate a Stellar asset</h1>
        <p className="lede">
          Enter a classic asset&rsquo;s code and issuer to check it against public Mainnet records.
        </p>
        <AssetForm initial={asset} loading={loading} onSubmit={investigate} />
        <div aria-live="polite" aria-busy={loading}>
          {loading && <p className="loading">Checking {asset.code} on Stellar Mainnet&hellip;</p>}
          {asset && result && !result.ok && (
            <LookupFailure error={result.error} onRetry={() => investigate(asset)} />
          )}
        </div>
        {result?.ok && <Report report={result.report} />}
      </main>
    </>
  )
}
