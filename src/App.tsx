import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { type AssetId, splitCanonical, validateAssetId } from '../shared/assetId.ts'
import { isPublicKey } from '../shared/strkey.ts'
import { type LookupResult, lookUpAsset } from './api.ts'
import { AccountNavigation, accountUrl } from './components/AccountLink.tsx'
import { AccountPage } from './components/AccountPage.tsx'
import { AssetForm } from './components/AssetForm.tsx'
import { LookupFailure } from './components/LookupFailure.tsx'
import { Report } from './components/Report.tsx'

/** Reads ?asset=CODE:ISSUER so that a lookup can be linked to and reloaded. */
function assetFromUrl(): AssetId | null {
  const parts = splitCanonical(new URLSearchParams(location.search).get('asset') ?? '')
  const result = parts && validateAssetId(parts.code, parts.issuer)
  return result?.ok ? result.asset : null
}

/** Reads &account=G… so that an account investigation can be linked to. */
function accountFromUrl(): string | null {
  const account = new URLSearchParams(location.search).get('account') ?? ''
  return isPublicKey(account) ? account : null
}

export function App() {
  const [asset, setAsset] = useState(assetFromUrl)
  const [account, setAccount] = useState(accountFromUrl)
  const [result, setResult] = useState<LookupResult | null>(null)
  /** Where the reader was in the report before opening an account. */
  const reportScroll = useRef(0)
  const loading = asset !== null && result === null

  useEffect(() => {
    if (!asset) return
    const controller = new AbortController()
    lookUpAsset(asset, controller.signal).then(setResult, () => {
      // Aborted: a newer lookup has replaced this one.
    })
    return () => controller.abort()
  }, [asset])

  useEffect(() => {
    const follow = () => setAccount(accountFromUrl())
    addEventListener('popstate', follow)
    return () => removeEventListener('popstate', follow)
  }, [])

  // Returning to the report puts the reader back where they left it.
  useEffect(() => {
    if (account === null) window.scrollTo(0, reportScroll.current)
  }, [account])

  const openAccount = useCallback(
    (next: string) => {
      if (!asset) return
      if (!accountFromUrl()) reportScroll.current = window.scrollY
      history.pushState(null, '', accountUrl(asset, next))
      setAccount(next)
    },
    [asset],
  )

  function closeAccount() {
    if (asset) history.pushState(null, '', `?asset=${asset.code}:${asset.issuer}`)
    setAccount(null)
  }

  const navigation = useMemo(() => (asset ? { asset, openAccount } : null), [asset, openAccount])

  function investigate(next: AssetId) {
    reportScroll.current = 0
    setAccount(null)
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
        {result?.ok && (
          <AccountNavigation value={navigation}>
            {account && (
              <AccountPage
                key={account}
                asset={result.report.asset}
                account={account}
                supply={result.report.supply.data}
                onClose={closeAccount}
              />
            )}
            {/* Kept in place so that its scans carry on while an account is open. */}
            <div hidden={account !== null}>
              <Report report={result.report} />
            </div>
          </AccountNavigation>
        )}
      </main>
    </>
  )
}
