import type { ReactNode } from 'react'
import { groupDigits } from '../../shared/decimal.ts'
import type { Coverage, CoverageStatus, Section } from '../../shared/report.ts'

const STATUS_LABELS: Record<CoverageStatus, string> = {
  complete: 'Complete',
  partial: 'Partial',
  unavailable: 'Unavailable',
  not_applicable: 'Not applicable',
}

const utc = (iso: string) => `${iso.slice(0, 19).replace('T', ' ')} UTC`

function CoverageDetails({ coverage }: { coverage: Coverage }) {
  return (
    <details className="coverage">
      <summary>Source and coverage</summary>
      <dl className="facts">
        <dt>Source</dt>
        <dd>{coverage.source}, <code>{coverage.endpoint}</code></dd>
        <dt>Scope</dt>
        <dd className="break">{coverage.scope}</dd>
        <dt>Time window</dt>
        <dd>{coverage.timeWindow}</dd>
        <dt>Retrieved</dt>
        <dd>
          {utc(coverage.retrievedAt)}
          {coverage.latestLedger && `, ledger ${groupDigits(String(coverage.latestLedger))}`}
        </dd>
        <dt>Pages and records</dt>
        <dd>
          {groupDigits(String(coverage.pages))} and {groupDigits(String(coverage.records))},{' '}
          {coverage.paginationComplete ? 'pagination complete' : 'pagination incomplete'}
        </dd>
        <dt>Retries</dt>
        <dd>{coverage.retries}</dd>
        {coverage.resourceLimits.length > 0 && (
          <>
            <dt>Limits reached</dt>
            <dd>{coverage.resourceLimits.join(' ')}</dd>
          </>
        )}
        <dt>Errors</dt>
        <dd>{coverage.errors.join(' ') || 'None'}</dd>
      </dl>
    </details>
  )
}

interface Props<T> {
  id?: string
  title: string
  section: Section<T>
  /** Replaces the coverage label while work is under way. */
  statusLabel?: string
  /** Shown above the data, for progress and controls. */
  lead?: ReactNode
  children: (data: T) => ReactNode
}

/** Common frame for report sections: status, content, caveats, evidence. */
export function ReportSection<T>({ id, title, section, statusLabel, lead, children }: Props<T>) {
  const { coverage, data, notes } = section
  return (
    <section className="report-section" id={id}>
      <header>
        <h3>{title}</h3>
        <span className={`status status-${coverage.status}`}>{statusLabel ?? STATUS_LABELS[coverage.status]}</span>
      </header>
      {lead}
      {data !== null && children(data)}
      {notes.length > 0 && (
        <ul className="notes">
          {notes.map((note) => <li key={note}>{note}</li>)}
        </ul>
      )}
      <div className="provenance">
        <a href={coverage.url} target="_blank" rel="noreferrer">View Horizon record</a>
        <CoverageDetails coverage={coverage} />
      </div>
    </section>
  )
}
