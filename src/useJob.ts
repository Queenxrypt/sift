import { useEffect, useRef, useState } from 'react'
import type { AssetId } from '../shared/assetId.ts'
import { controlJob, type JobAction } from './api.ts'
import { followJob, type JobView } from './followJob.ts'

/** Follows one server job for as long as the component is shown. */
export function useJob<J extends { state: string }>(
  base: string,
  asset: AssetId,
  autoStart: boolean,
  account?: string,
) {
  const [view, setView] = useState<JobView<J>>({ job: null, error: null, busy: false, retrying: false, lost: false })
  const perform = useRef<(action: JobAction) => void>(() => {})
  const { code, issuer } = asset

  useEffect(() => {
    const follower = followJob<J>({
      autoStart,
      control: (action, signal) => controlJob<J>(base, action, { code, issuer }, signal, account),
      update: (patch) => setView((current) => ({ ...current, ...patch })),
    })
    perform.current = follower.act
    follower.act('read')
    return follower.stop
  }, [base, code, issuer, autoStart, account])

  return { ...view, act: (action: JobAction) => perform.current(action) }
}
