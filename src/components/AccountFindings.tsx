import type { AssetId } from '../../shared/assetId.ts'
import type { PatternJob } from '../../shared/patterns.ts'
import { plural } from '../format.ts'
import { useJob } from '../useJob.ts'

/** Findings from the asset report that name this account. */
export function AccountFindings({ asset, account }: { asset: AssetId; account: string }) {
  const { job } = useJob<PatternJob>('/api/patterns', asset, false)
  const findings = job && job.state !== 'not_started' ? (job.section.data?.findings ?? []) : []
  const named = findings.flatMap((finding) => {
    const items = finding.items.filter((item) => item.accounts.includes(account))
    return items.length > 0 ? [{ finding, items }] : []
  })
  if (named.length === 0) return null
  return (
    <section className="report-section">
      <header><h3>Named in {plural(named.length, 'finding')}</h3></header>
      <dl className="facts">
        {named.map(({ finding, items }) => (
          <div className="pair" key={finding.id}>
            <dt>{finding.title}</dt>
            <dd>
              {items[0]!.text}
              <span className="detail">
                {items[0]!.measurements.map(({ label, value }) => `${label}: ${value}`).join('. ')}.
                {items.length > 1 && ` ${items.length - 1} more in the report.`}
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
