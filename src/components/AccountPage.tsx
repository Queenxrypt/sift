import { type MouseEvent, useEffect, useRef } from 'react'
import type { AccountJob } from '../../shared/account.ts'
import type { AssetId } from '../../shared/assetId.ts'
import type { Supply } from '../../shared/report.ts'
import { count } from '../format.ts'
import { useJob } from '../useJob.ts'
import { AccountFindings } from './AccountFindings.tsx'
import { AccountView } from './AccountView.tsx'
import { JobFailure, JobProgress } from './JobStatus.tsx'
import { ReportSection } from './ReportSection.tsx'

interface Props {
  asset: AssetId
  account: string
  supply: Supply | null
  onClose: () => void
}

export function AccountPage({ asset, account, supply, onClose }: Props) {
  const heading = useRef<HTMLHeadingElement>(null)
  const { job, error, busy, retrying, act } = useJob<AccountJob>('/api/account', asset, true, account)
  const failure = error && <JobFailure error={error} retrying={retrying} onReconnect={() => act('read')} />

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
        <a href={`?asset=${asset.code}:${asset.issuer}`} onClick={back}>Back to the {asset.code} report</a>
      </p>
      <h2 ref={heading} tabIndex={-1}>Account</h2>
      <p className="address">{account}</p>
      <AccountFindings asset={asset} account={account} />
      {!started && (failure ?? <p className="loading">Reading this account from Stellar Mainnet&hellip;</p>)}
      {started && (
        <ReportSection
          title={`Activity in ${asset.code}`}
          section={started.section}
          statusLabel={started.state === 'running' ? 'Reading, partial' : undefined}
          lead={
            <>
              {failure}
              {started.state !== 'finished' && (
                <JobProgress
                  label="Account reading progress"
                  percent={null}
                  running={started.state === 'running'}
                  pauseReason={started.pauseReason}
                  busy={busy}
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
              onOlder={() => act('older')}
            />
          )}
        </ReportSection>
      )}
    </article>
  )
}
