import { type MouseEvent, useEffect, useMemo, useState } from 'react'
import type { AssetId } from '../../shared/assetId.ts'
import type { ExampleAccounts, ExampleReport, ExampleSummary } from '../../shared/example.ts'
import about from '../example/about.json'
import accountsUrl from '../example/clpx-accounts.json?url'
import reportUrl from '../example/clpx.json?url'
import type { JobSource } from '../followJob.ts'
import { longDate, plural } from '../format.ts'
import { exampleUrl } from '../link.ts'
import { AccountNavigation } from './AccountLink.tsx'
import { AccountReport } from './AccountPage.tsx'
import { ReportView } from './Report.tsx'

const EXAMPLE: ExampleSummary = about
const { code } = EXAMPLE.asset
const date = longDate(EXAMPLE.capturedAt)

/** The landing page's second option, below the form. */
export function ExampleOffer({ onOpen }: { onOpen: (event: MouseEvent) => void }) {
  return (
    <section className="offer">
      <p><a href={exampleUrl()} onClick={onOpen}>See an example investigation of {code}</a></p>
      <p className="detail">A finished report, saved on {date}. It opens straight away.</p>
    </section>
  )
}

/** Saved results have nothing to start, pause or retry. */
const saved = <J,>(job: J | null): JobSource<J> => ({ job, error: null, busy: false, retrying: false, lost: false, act: null })

type Loaded<T> = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; data: T }

/** Loads a file that is part of the site. It does not use SIFT's API. */
function useFile<T>(url: string | null): [Loaded<T>, () => void] {
  const [attempt, setAttempt] = useState(0)
  const [answer, setAnswer] = useState<{ attempt: number; file: Loaded<T> } | null>(null)
  useEffect(() => {
    if (url === null) return
    const controller = new AbortController()
    fetch(url, { signal: controller.signal })
      .then((response) => (response.ok ? (response.json() as Promise<T>) : Promise.reject(new Error(String(response.status)))))
      .then(
        (data) => setAnswer({ attempt, file: { state: 'ready', data } }),
        () => {
          if (!controller.signal.aborted) setAnswer({ attempt, file: { state: 'failed' } })
        },
      )
    return () => controller.abort()
  }, [url, attempt])
  const file: Loaded<T> = answer?.attempt === attempt ? answer.file : { state: 'loading' }
  return [file, () => setAttempt((count) => count + 1)]
}

function Status({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  if (!failed) return <p className="loading">Opening the saved report&hellip;</p>
  return (
    <section className="failure" role="alert">
      <h2>The saved report could not be opened</h2>
      <p>Check your connection and try again.</p>
      <div className="actions"><button type="button" onClick={onRetry}>Try again</button></div>
    </section>
  )
}

function SavedNotice({ capturedAt, onLive }: { capturedAt: string; onLive: () => void }) {
  return (
    <div className="saved" role="note">
      <p>
        <strong>Saved example, captured on {longDate(capturedAt)} at {capturedAt.slice(11, 16)} UTC.</strong>{' '}
        SIFT made this report from Stellar Mainnet records on that date. Nothing in it has been updated since.
      </p>
      <button type="button" className="secondary" onClick={onLive}>Investigate {code} live</button>
    </div>
  )
}

interface Props {
  account: string | null
  /** Moves to another address within the site. */
  show: (search: string) => void
  onLive: (asset: AssetId) => void
}

/** A finished investigation shown from files, with the same components as a live one. */
export function Example({ account, show, onLive }: Props) {
  const [file, reload] = useFile<ExampleReport>(reportUrl)
  const [accounts, reloadAccounts] = useFile<ExampleAccounts>(account ? accountsUrl : null)
  const data = file.state === 'ready' ? file.data : null
  const navigation = useMemo(
    () => data && { openAccount: (next: string) => show(exampleUrl(next)), urlOf: exampleUrl, only: new Set(data.accounts) },
    [data, show],
  )
  if (!data) return <Status failed={file.state === 'failed'} onRetry={reload} />

  const { report, holders, trading, patterns, capturedAt } = data
  const { asset } = report
  return (
    <AccountNavigation value={navigation}>
      {account && (accounts.state !== 'ready' ? (
        <Status failed={accounts.state === 'failed'} onRetry={reloadAccounts} />
      ) : accounts.data[account] ? (
        <AccountReport
          key={account}
          asset={asset}
          account={account}
          supply={report.supply.data}
          onClose={() => show(exampleUrl())}
          source={saved(accounts.data[account])}
          patterns={patterns}
          reportUrl={exampleUrl()}
          notice={<SavedNotice capturedAt={accountTime(accounts.data[account])} onLive={() => onLive(asset)} />}
        />
      ) : (
        <section className="failure" role="alert">
          <h2>This account is not part of the saved example</h2>
          <p>The example holds {plural(data.accounts.length, 'account')}. A live investigation can open any account.</p>
          <div className="actions"><a href={exampleUrl()}>Back to the saved report</a></div>
        </section>
      ))}
      <div hidden={account !== null}>
        <ReportView
          report={report}
          holders={{ ...saved(holders), expected: null, requests: null }}
          trading={{ ...saved(trading), pools: null }}
          patterns={saved(patterns)}
          notice={<SavedNotice capturedAt={capturedAt} onLive={() => onLive(asset)} />}
          accounts={
            <section className="report-section" id="accounts">
              <header><h3>Accounts in this example</h3></header>
              <p className="calculation">
                The {plural(data.accounts.length, 'account')} that SIFT examined for its findings were saved too. Their
                addresses are links in this report. A live investigation can open any account.
              </p>
            </section>
          }
        />
      </div>
    </AccountNavigation>
  )
}

/** Accounts were read just after the report, so each states its own time. */
function accountTime(job: ExampleAccounts[string]): string {
  return job.state === 'not_started' ? EXAMPLE.capturedAt : job.section.coverage.retrievedAt
}
