type Request = <T>(path: string) => Promise<{ body: T }>

/** First day of the history that Horizon keeps, or null if it does not say. */
export async function readHistoryStart(request: Request): Promise<string | null> {
  const root = await request<{ history_elder_ledger?: number }>('/')
  const ledger = await request<{ closed_at?: string }>(`/ledgers/${root.body?.history_elder_ledger}`)
  return ledger.body?.closed_at?.slice(0, 10) ?? null
}
