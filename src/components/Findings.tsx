import { useState } from 'react'
import type { HolderScan } from '../../shared/holders.ts'
import type {
  Evidence,
  EvidenceStrength,
  Finding,
  FindingCategory,
  FindingItem,
  PatternAnalysis,
  PatternJob,
  RuleCheck,
} from '../../shared/patterns.ts'
import type { TradingJob } from '../../shared/trading.ts'
import { count, plural } from '../format.ts'
import type { JobSource } from '../followJob.ts'
import { AccountLink } from './AccountLink.tsx'
import { JobFailure, JobProgress, LOST_TEXT, RestartButton, workLabel } from './JobStatus.tsx'
import { ReportSection } from './ReportSection.tsx'

const TITLE = 'Findings'
const SHOWN_ITEMS = 3

const CATEGORIES: [FindingCategory, string][] = [
  ['cross', 'Across the investigation'],
  ['holders', 'Holders and supply'],
  ['trading', 'Trading'],
  ['transfers', 'Transfers'],
  ['accounts', 'Account behaviour'],
]
const STRENGTH: Record<EvidenceStrength, string> = {
  strong: 'Strong evidence',
  moderate: 'Moderate evidence',
  limited: 'Limited evidence',
}
const ORDINALS = ['First', 'Second', 'Third', 'Fourth', 'Fifth']

function EvidenceLine({ evidence }: { evidence: Evidence }) {
  return (
    <li>
      <a href={evidence.url} target="_blank" rel="noreferrer">{evidence.label}</a>
      {evidence.check && (
        <>
          {`, ${evidence.check.at.slice(0, 10)}. ${evidence.check.successful ? 'Confirmed on the ledger' : 'Its transaction failed'}. `}
          <span className="address">Transaction {evidence.check.transaction}</span>
        </>
      )}
      {evidence.check === null && ', not yet read back'}
    </li>
  )
}

function Item({ item }: { item: FindingItem }) {
  return (
    <li className="finding-item">
      {item.accounts.map((account, index) => (
        <p key={`${account} ${index}`}>
          {item.accounts.length > 1 && `${ORDINALS[index]}: `}<AccountLink address={account} />
        </p>
      ))}
      <p>{item.text}.</p>
      <dl className="measures">
        {item.measurements.map(({ label, value }) => (
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      <ul className="evidence" aria-label="Evidence">
        {item.evidence.map((one, index) => <EvidenceLine key={`${one.url} ${index}`} evidence={one} />)}
      </ul>
    </li>
  )
}

function FindingCard({ finding, titles }: { finding: Finding; titles: ReadonlyMap<string, string> }) {
  // The cross-analysis is the summary, so its evidence starts open.
  const [open, setOpen] = useState(finding.category === 'cross')
  const [all, setAll] = useState(false)
  const { items, moreItems } = finding
  return (
    <section className="finding-card" id={`finding-${finding.id}`}>
      <header>
        <h5>{finding.title}</h5>
        <span className={`status strength-${finding.strength}`}>{STRENGTH[finding.strength]}</span>
      </header>
      <p><strong>Observed.</strong> {finding.observed}</p>
      <p><strong>Why it matters.</strong> {finding.interpretation}</p>
      <button type="button" className="secondary show-more" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide evidence' : `Show evidence (${items.length})`}
      </button>
      {open && (
        <ol className="finding-items">
          {(all ? items : items.slice(0, SHOWN_ITEMS)).map((item, index) => <Item key={index} item={item} />)}
        </ol>
      )}
      {open && items.length > SHOWN_ITEMS && (
        <button type="button" className="secondary show-more" onClick={() => setAll(!all)}>
          {all ? `Show first ${SHOWN_ITEMS}` : `Show ${items.length - SHOWN_ITEMS} more`}
        </button>
      )}
      {open && moreItems > 0 && <p className="detail">{count(moreItems)} further matches are not listed.</p>}
      <details className="coverage">
        <summary>Method, period and limits</summary>
        <dl className="facts">
          <dt>Period examined</dt><dd>{finding.period}</dd>
          <dt>Method and threshold</dt><dd>{finding.method}</dd>
          <dt>Why this threshold</dt><dd>{finding.thresholdReason}</dd>
          <dt>{STRENGTH[finding.strength]}</dt><dd>{finding.strengthReason}</dd>
          <dt>Limits</dt>
          <dd>{finding.limitations.join(' ')}</dd>
          {finding.related.length > 0 && (
            <>
              <dt>Draws on</dt>
              <dd>
                {finding.related.map((id, index) => (
                  <span key={id}>{index > 0 && '; '}<a href={`#finding-${id}`}>{titles.get(id)}</a></span>
                ))}
              </dd>
            </>
          )}
        </dl>
      </details>
    </section>
  )
}

function Checks({ checks, outcome, title }: { checks: RuleCheck[]; outcome: RuleCheck['outcome']; title: string }) {
  const rows = checks.filter((check) => check.outcome === outcome)
  if (rows.length === 0) return null
  return (
    <details className="coverage">
      <summary>{title} ({rows.length})</summary>
      <dl className="facts">
        {rows.map((check) => (
          <div className="pair" key={check.id}><dt>{check.title}</dt><dd>{check.detail}</dd></div>
        ))}
      </dl>
    </details>
  )
}

function Results({ data }: { data: PatternAnalysis }) {
  const titles = new Map(data.findings.map((finding) => [finding.id, finding.title]))
  const { cited, verified } = data.verification
  return (
    <>
      <p className="finding">
        {data.findings.length === 0
          ? 'None of the rules was met in the records read.'
          : `${data.findings.length} of ${data.checks.length} rules found something worth a closer look.`}{' '}
        {cited > 0 && `${count(verified)} of ${plural(cited, 'cited operation')} ${verified === 1 ? 'was' : 'were'} read back from the ledger.`}
      </p>
      {CATEGORIES.map(([category, label]) => {
        const group = data.findings.filter((finding) => finding.category === category)
        return group.length > 0 && (
          <section key={category}>
            <h4>{label}</h4>
            {group.map((finding) => <FindingCard key={finding.id} finding={finding} titles={titles} />)}
          </section>
        )
      })}
      <div className="provenance">
        <Checks checks={data.checks} outcome="none" title="Rules checked that found nothing" />
        <Checks checks={data.checks} outcome="not_checked" title="Rules that could not be fully checked" />
        <details className="coverage">
          <summary>Accounts examined ({data.accounts.length})</summary>
          <dl className="facts">
            {data.accounts.map((entry) => (
              <div className="pair" key={entry.account}>
                <dt>{entry.roles.join(', ')}</dt>
                <dd>
                  <AccountLink address={entry.account} />
                  <span className="detail">
                    {!entry.read
                      ? 'Could not be read.'
                      : entry.from === null
                        ? 'No activity in Horizon’s history.'
                        : `${plural(entry.operations, 'operation')} from ${entry.from.slice(0, 10)} to ${entry.to!.slice(0, 10)}. ${entry.reachedStart ? 'All that Horizon keeps.' : 'Older activity was not read.'}`}
                  </span>
                </dd>
              </div>
            ))}
          </dl>
        </details>
      </div>
    </>
  )
}

interface Props {
  source: JobSource<PatternJob>
  holders: HolderScan | null
  trading: TradingJob | null
}

export function Findings({ source, holders, trading }: Props) {
  const { job, error, busy, retrying, lost, act } = source
  const scans = [['holder', holders], ['trading', trading]] as const
  const waiting = scans.filter(([, scan]) => scan?.state !== 'finished').map(([name]) => name)
  // Reading alone would never start an analysis whose first start failed.
  const retry = (!job || job.state === 'not_started') && waiting.length === 0 ? 'start' : 'read'
  const failure = error && <JobFailure error={error} retrying={retrying} onReconnect={() => act?.(retry)} />
  const running = scans.some(([, scan]) => scan?.state === 'running')

  if (!job || job.state === 'not_started') {
    return (
      <section className="report-section" id="findings">
        <header>
          <h3>{TITLE}</h3>
          <span className="status status-not_applicable">{job ? 'Waiting' : 'Loading'}</span>
        </header>
        {failure}
        {job && !failure && (
          <div className="scan">
            {lost && <p>{LOST_TEXT}</p>}
            <p>
              {waiting.length === 0
                ? 'The scans have finished, so the analysis can start.'
                : `SIFT looks for patterns once the ${waiting.join(' and ')} ${waiting.length > 1 ? 'scans have' : 'scan has'} finished. You can also analyse what has been read so far. Rules without enough data will say so.`}
            </p>
            <button type="button" className={running ? 'secondary' : undefined} disabled={busy} onClick={() => act?.('start')}>
              {busy ? 'Starting…' : waiting.length > 0 ? 'Analyse now' : 'Start analysis'}
            </button>
          </div>
        )}
      </section>
    )
  }

  const { state, progress, section } = job
  const inputs = section.data?.inputs
  const tradingData = trading && trading.state === 'finished' ? trading.section.data : null
  const older = inputs !== undefined && (tradingData?.orderBook.pages ?? 0) > inputs.orderBookPages
  const newer =
    state === 'finished' &&
    inputs !== undefined &&
    ((inputs.holders !== 'complete' && holders?.state === 'finished') || (inputs.trading !== 'complete' && trading?.state === 'finished') || older)
  return (
    <ReportSection
      id="findings"
      title={TITLE}
      section={section}
      statusLabel={workLabel(state, 'Analysing')}
      lead={
        <>
          {failure}
          {state !== 'finished' && (
            <JobProgress
              label="Pattern analysis progress"
              percent={progress.phase === 'verifying' ? null : Math.floor((progress.accountsRead / progress.accountsFound) * 100)}
              job={job}
              busy={busy}
              lost={lost}
              act={act}
            >
              {progress.phase === 'verifying'
                ? 'Reading back the operations cited as evidence.'
                : `Reading the histories of key accounts: ${progress.accountsRead} of ${progress.accountsFound} done.`}
            </JobProgress>
          )}
          {newer && act && (
            <div className="scan"><p>{older ? 'Older trades have been read since this analysis ran.' : 'A scan has finished since this analysis ran.'} Analyse again to include {older ? 'them' : 'it'}.</p></div>
          )}
        </>
      }
    >
      {(data) => (
        <>
          <Results data={data} />
          {state === 'finished' && act && (
            // New data is worth analysing at once.
            <RestartButton label="Analyse again" busy={busy} restartAt={newer ? null : job.restartAt} onRestart={() => act('restart')} />
          )}
        </>
      )}
    </ReportSection>
  )
}
