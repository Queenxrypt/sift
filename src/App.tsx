import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AssetId } from '../shared/assetId.ts'
import { type LookupResult, lookUpAsset } from './api.ts'
import { AccountNavigation, accountUrl } from './components/AccountLink.tsx'
import { AccountPage } from './components/AccountPage.tsx'
import { AssetForm } from './components/AssetForm.tsx'
import { LookupFailure } from './components/LookupFailure.tsx'
import { Report } from './components/Report.tsx'
import { readLink } from './link.ts'

export function App() {
  const [opened] = useState(() => readLink(location.search))
  const [asset, setAsset] = useState(opened.asset)
  const [account, setAccount] = useState(opened.account)
  const [linkProblem, setLinkProblem] = useState(opened.problem)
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
    const follow = () => {
      const link = readLink(location.search)
      setAccount(link.account)
      setLinkProblem(link.problem)
    }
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
      if (!readLink(location.search).account) reportScroll.current = window.scrollY
      history.pushState(null, '', accountUrl(asset, next))
      setAccount(next)
      setLinkProblem(null)
    },
    [asset],
  )

  function closeAccount() {
    if (asset) history.pushState(null, '', `?asset=${asset.code}:${asset.issuer}`)
    setAccount(null)
    setLinkProblem(null)
  }

  const navigation = useMemo(() => (asset ? { asset, openAccount } : null), [asset, openAccount])

  function investigate(next: AssetId) {
    reportScroll.current = 0
    setAccount(null)
    setLinkProblem(null)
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
        {linkProblem && (
          <section className="failure" role="alert">
            <h2>This link could not be opened as written</h2>
            <p>{linkProblem}</p>
          </section>
        )}
        <AssetForm initial={asset ?? opened.typed} loading={loading} onSubmit={investigate} />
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
