import { useEffect, useRef, useState } from 'react'
import type { AssetId } from '../shared/assetId.ts'
import type { ApiError } from '../shared/report.ts'
import { controlJob, type JobAction } from './api.ts'

const POLL_MS = 1000

/** Runs one action on a server job, then polls while the job is running. */
export function useJob<J extends { state: string }>(
  base: string,
  asset: AssetId,
  autoStart: boolean,
  account?: string,
) {
  const [job, setJob] = useState<J | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState(false)
  const perform = useRef<(action: JobAction) => void>(() => {})
  const { code, issuer } = asset

  useEffect(() => {
    const target = { code, issuer }
    let current = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined

    async function go(action: JobAction, first = false) {
      clearTimeout(timer)
      current.abort()
      current = new AbortController()
      const { signal } = current
      if (action !== 'read') setBusy(true)
      try {
        let result = await controlJob<J>(base, action, target, signal, account)
        if (first && autoStart && result.ok && result.job.state === 'not_started') {
          result = await controlJob<J>(base, 'start', target, signal, account)
        }
        if (signal.aborted) return
        setBusy(false)
        if (!result.ok) return setError(result.error)
        setError(null)
        setJob(result.job)
        if (result.job.state === 'running') timer = setTimeout(go, POLL_MS, 'read')
      } catch {
        // Aborted: replaced by a newer action, or the report was closed.
      }
    }

    perform.current = go
    go('read', true)
    return () => {
      clearTimeout(timer)
      current.abort()
    }
  }, [base, code, issuer, autoStart, account])

  return { job, error, busy, act: (action: JobAction) => perform.current(action) }
}
