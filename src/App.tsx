import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AssetId } from '../shared/assetId.ts'
import { type LookupResult, lookUpAsset } from './api.ts'
import { AccountNavigation } from './components/AccountLink.tsx'
import { AccountPage } from './components/AccountPage.tsx'
import { AssetForm } from './components/AssetForm.tsx'
import { Example, ExampleOffer } from './components/Example.tsx'
import { LookupFailure } from './components/LookupFailure.tsx'
import { Report } from './components/Report.tsx'
import { assetUrl, exampleUrl, readLink } from './link.ts'

const SLOW_MS = 8000

/** Says so when Horizon is slow, as a lookup can wait 20 seconds for its turn. */
function Checking({ code }: { code: string }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(setSlow, SLOW_MS, true)
    return () => clearTimeout(timer)
  }, [])
  return (
    <p className="loading">
      Checking {code} on Stellar Mainnet&hellip;
      {slow && ' Horizon is slow to answer or is limiting requests. SIFT is still trying.'}
    </p>
  )
}

export function App() {
  /** What the address asks for. The page always shows this, so Back works. */
  const [link, setLink] = useState(() => readLink(location.search))
  const [attempt, setAttempt] = useState(0)
  /** Changes when the browser moves, so that the form shows that page's asset. */
  const [formKey, setFormKey] = useState(0)
  const [answer, setAnswer] = useState<{ key: string; result: LookupResult } | null>(null)
  /** Where the reader was in the report before opening an account. */
  const reportScroll = useRef(0)
  const { asset, account, example, typed, problem } = link
  const code = asset?.code
  const issuer = asset?.issuer
  const lookup = `${code}:${issuer} ${attempt}`
  // An answer about another asset is never shown.
  const result = asset && answer?.key === lookup ? answer.result : null
  const loading = asset !== null && result === null

  useEffect(() => {
    if (!code || !issuer) return
    const controller = new AbortController()
    lookUpAsset({ code, issuer }, controller.signal).then(
      (next) => setAnswer({ key: `${code}:${issuer} ${attempt}`, result: next }),
      () => {
        // Aborted: a newer lookup has replaced this one.
      },
    )
    return () => controller.abort()
  }, [code, issuer, attempt])

  const show = useCallback((search: string) => {
    const before = readLink(location.search)
    const next = readLink(search)
    if (before.asset?.code !== next.asset?.code || before.asset?.issuer !== next.asset?.issuer || before.example !== next.example) {
      reportScroll.current = 0
    } else if (!before.account && next.account) reportScroll.current = window.scrollY
    if (search !== location.search) history.pushState(null, '', search)
    setLink(next)
  }, [])

  const shown = useRef(link)
  useEffect(() => {
    shown.current = link
  }, [link])
  useEffect(() => {
    const follow = () => {
      const next = readLink(location.search)
      const { asset: last, example: wasExample } = shown.current
      if (last?.code !== next.asset?.code || last?.issuer !== next.asset?.issuer || wasExample !== next.example) reportScroll.current = 0
      setLink(next)
      setFormKey((key) => key + 1)
    }
    addEventListener('popstate', follow)
    return () => removeEventListener('popstate', follow)
  }, [])

  // Returning to the report puts the reader back where they left it.
  useEffect(() => {
    if (account === null) window.scrollTo(0, reportScroll.current)
  }, [account, example])

  const navigation = useMemo(
    () =>
      code && issuer
        ? {
            openAccount: (next: string) => show(assetUrl({ code, issuer }, next)),
            urlOf: (next: string) => assetUrl({ code, issuer }, next),
          }
        : null,
    [code, issuer, show],
  )

  function investigate(next: AssetId) {
    show(assetUrl(next))
    // Asking for the same asset again checks it again.
    setAttempt((count) => count + 1)
  }

  function openExample(event: MouseEvent) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return
    event.preventDefault()
    show(exampleUrl())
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
        {problem && (
          <section className="failure" role="alert">
            <h2>This link could not be opened as written</h2>
            <p>{problem}</p>
          </section>
        )}
        <AssetForm key={formKey} initial={asset ?? typed} loading={loading} onSubmit={investigate} />
        {!asset && !example && <ExampleOffer onOpen={openExample} />}
        <div aria-live="polite" aria-busy={loading}>
          {loading && <Checking key={lookup} code={asset.code} />}
          {asset && result && !result.ok && (
            <LookupFailure error={result.error} onRetry={() => investigate(asset)} />
          )}
        </div>
        {example && <Example account={account} show={show} onLive={investigate} />}
        {result?.ok && (
          <AccountNavigation value={navigation}>
            {account && (
              <AccountPage
                key={account}
                asset={result.report.asset}
                account={account}
                supply={result.report.supply.data}
                onClose={() => show(assetUrl(result.report.asset))}
              />
            )}
            {/* Kept in place so that its scans carry on while an account is open. */}
            <div hidden={account !== null}>
              <Report key={lookup} report={result.report} />
            </div>
          </AccountNavigation>
        )}
      </main>
    </>
  )
}
