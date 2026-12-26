import type { AssetId } from '../../../shared/assetId.ts'
import type { HolderScan } from '../../../shared/holders.ts'
import type { HorizonGet } from '../../horizon/client.ts'
import { createLimiter, type Limiter } from '../../horizon/limiter.ts'
import { getAssetRecord } from '../asset.ts'
import { analyseSupply } from '../supply.ts'
import { createScan, type Scan } from './scan.ts'

/** Each kept scan is a few dozen kilobytes, whatever the size of the asset. */
const MAX_KEPT = 50

/** Scans held in server memory, so a page reload does not lose progress. */
export function createHolderScans(get: HorizonGet, limiter: Limiter = createLimiter()) {
  const scans = new Map<string, Promise<Scan>>()
  const keyOf = (asset: AssetId) => `${asset.code}:${asset.issuer}`

  async function makeRoom() {
    for (const [key, pending] of scans) {
      if (scans.size < MAX_KEPT) return
      const scan = await pending.catch(() => null)
      if (scan?.state !== 'running') scans.delete(key)
    }
  }

  return {
    async read(asset: AssetId): Promise<HolderScan> {
      const scan = await scans.get(keyOf(asset))
      return scan ? scan.snapshot() : { state: 'not_started' }
    },
    async start(asset: AssetId, restart: boolean): Promise<HolderScan> {
      const key = keyOf(asset)
      const existing = scans.get(key)
      if (existing && restart && (await existing).state !== 'running' && scans.get(key) === existing) {
        scans.delete(key)
      }
      if (!scans.has(key)) {
        await makeRoom()
      }
      let pending = scans.get(key)
      if (!pending) {
        const readSupply = async () => analyseSupply((await getAssetRecord(get, asset)).record).supply
        pending = createScan({ get, limiter, asset, readSupply })
        scans.set(key, pending)
        pending.catch(() => scans.delete(key))
      }
      const scan = await pending
      await scan.start()
      return scan.snapshot()
    },
    async pause(asset: AssetId): Promise<HolderScan> {
      ;(await scans.get(keyOf(asset)))?.pause()
      return this.read(asset)
    },
  }
}
