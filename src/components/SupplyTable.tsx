import { groupDigits } from '../../shared/decimal.ts'
import type { Supply } from '../../shared/report.ts'
import { shareLabel } from '../format.ts'

export function SupplyTable({ supply }: { supply: Supply }) {
  const partial = supply.total !== null && supply.denominator === null
  return (
    <>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Balance location</th>
              <th scope="col" className="number">Amount</th>
              <th scope="col" className="number">Share</th>
              <th scope="col" className="number">Records</th>
            </tr>
          </thead>
          <tbody>
            {supply.components.map((row) => (
              <tr key={row.key}>
                <th scope="row">
                  {row.label}
                  <span className="bar" aria-hidden="true">
                    <span style={{ width: `${row.share ?? 0}%` }} />
                  </span>
                </th>
                <td className="number">{row.amount === null ? 'Not returned' : groupDigits(row.amount)}</td>
                <td className="number">{shareLabel(row.share, row.amount)}</td>
                <td className="number">
                  {row.count === null ? 'Not returned' : `${groupDigits(String(row.count))} ${row.count === 1 ? row.countUnit.replace(/s$/, '') : row.countUnit}`}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">{partial ? 'Total of the locations returned' : 'Total across these locations'}</th>
              <td className="number">{supply.total === null ? 'Unavailable' : groupDigits(supply.total)}</td>
              <td className="number">{/[1-9]/.test(supply.denominator ?? '') ? '100.00%' : 'n/a'}</td>
              <td className="number">n/a</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="calculation">{supply.calculation}</p>
    </>
  )
}
