import { type MouseEvent, type ReactNode, useEffect, useRef } from 'react'
import type { AccountJob } from '../../shared/account.ts'
import type { AssetId } from '../../shared/assetId.ts'
import type { PatternJob } from '../../shared/patterns.ts'
import type { Supply } from '../../shared/report.ts'
import { count } from '../format.ts'
import type { JobSource } from '../followJob.ts'
import { useJob } from '../useJob.ts'
import { AccountFindings } from './AccountFindings.tsx'
import { AccountView } from './AccountView.tsx'
import { JobFailure, JobProgress, workLabel } from './JobStatus.tsx'
import { ReportSection } from './ReportSection.tsx'

interface Props {
  asset: AssetId
  account: string
  supply: Supply | null
  onClose: () => void
}

/** An account in a live investigation. */
export function AccountPage(props: Props) {
  const source = useJob<AccountJob>('/api/account', props.asset, true, props.account)
  const { job } = useJob<PatternJob>('/api/patterns', props.asset, false)
  const { asset } = props
  return <AccountReport {...props} source={source} patterns={job} reportUrl={`?asset=${asset.code}:${asset.issuer}`} />
}

interface ReportProps extends Props {
  source: JobSource<AccountJob>
  patterns: PatternJob | null
  reportUrl: string
  /** Shown under the address. */
  notice?: ReactNode
}

export function AccountReport({ asset, account, supply, onClose, source, patterns, reportUrl, notice }: ReportProps) {
  const heading = useRef<HTMLHeadingElement>(null)
  const { job, error, busy, retrying, lost, act } = source
  const failure = error && <JobFailure error={error} retrying={retrying} onReconnect={() => act?.('read')} />

  useEffect(() => {
    window.scrollTo(0, 0)
    heading.current?.focus({ preventScroll: true })
  }, [account])

  function back(event: MouseEvent) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return
    event.preventDefault()
    onClose()
  }

  const started = job && job.state !== 'not_started' ? job : null
  return (
    <article className="report">
      <p className="back">
        <a href={reportUrl} onClick={back}>Back to the {asset.code} report</a>
      </p>
      <h2 ref={heading} tabIndex={-1}>Account</h2>
      <p className="address">{account}</p>
      {notice}
      <AccountFindings patterns={patterns} account={account} />
      {!started && (failure ?? <p className="loading">Reading this account from Stellar Mainnet&hellip;</p>)}
      {started && (
        <ReportSection
          title={`Activity in ${asset.code}`}
          section={started.section}
          statusLabel={workLabel(started.state, 'Reading, partial')}
          lead={
            <>
              {failure}
              {started.state !== 'finished' && (
                <JobProgress
                  label="Account reading progress"
                  percent={null}
                  job={started}
                  busy={busy}
                  lost={lost}
                  act={act}
                >
                  {count(started.progress.operations)} operations and {count(started.progress.effects)}{' '}
                  balance effects read
                  {started.progress.oldest && `, back to ${started.progress.oldest.slice(0, 10)}`}.
                </JobProgress>
              )}
            </>
          }
        >
          {(data) => (
            <AccountView
              data={data}
              asset={asset}
              supply={supply}
              finished={started.state === 'finished'}
              busy={busy}
              onOlder={act && (() => act('older'))}
            />
          )}
        </ReportSection>
      )}
    </article>
  )
}
