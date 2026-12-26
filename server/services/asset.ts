import type { AssetId } from '../../shared/assetId.ts'
import type { ApiError, AssetReport, Coverage, IssuerInfo, Section } from '../../shared/report.ts'
import { HorizonError, type HorizonGet, type HorizonResponse } from '../horizon/client.ts'
import type { HorizonAccount, HorizonAsset, HorizonPage } from '../horizon/types.ts'
import { analyseSupply } from './supply.ts'

export class LookupError extends Error {
  readonly detail: ApiError

  constructor(detail: ApiError) {
    super(detail.message)
    this.name = 'LookupError'
    this.detail = detail
  }
}

export const SOURCE = 'Stellar Mainnet Horizon'
const CURRENT_STATE = 'Current ledger state at retrieval. No historical window.'

function coverageFrom(
  response: HorizonResponse<unknown>,
  endpoint: string,
  scope: string,
  records: number,
): Coverage {
  return {
    status: 'complete',
    source: SOURCE,
    endpoint,
    url: response.url,
    scope,
    timeWindow: CURRENT_STATE,
    pages: 1,
    records,
    paginationComplete: true,
    resourceLimits: [],
    errors: [],
    retries: response.retries,
    retrievedAt: response.retrievedAt,
    latestLedger: response.latestLedger,
  }
}

async function getIssuer(get: HorizonGet, issuer: string): Promise<Section<IssuerInfo>> {
  const scope = `Issuer account ${issuer}`
  try {
    const response = await get<HorizonAccount>(`/accounts/${issuer}`)
    const { body } = response
    return {
      data: {
        homeDomain: body.home_domain || null,
        lastModifiedAt: body.last_modified_time ?? null,
        lastModifiedLedger: body.last_modified_ledger ?? null,
      },
      coverage: coverageFrom(response, 'GET /accounts/{account_id}', scope, 1),
      notes: [
        'The home domain is set by the issuer account and has not been verified. It does not establish who controls the account.',
      ],
    }
  } catch (error) {
    if (!(error instanceof HorizonError)) throw error
    const missing = error.kind === 'not_found'
    return {
      data: null,
      coverage: {
        status: missing ? 'not_applicable' : 'unavailable',
        source: SOURCE,
        endpoint: 'GET /accounts/{account_id}',
        url: error.url,
        scope,
        timeWindow: CURRENT_STATE,
        pages: 0,
        records: 0,
        paginationComplete: missing,
        resourceLimits: [],
        errors: missing ? [] : [error.message],
        retries: error.retries,
        retrievedAt: new Date().toISOString(),
        latestLedger: null,
      },
      notes: [
        missing
          ? 'The issuer account does not currently exist on Mainnet.'
          : 'Issuer account details could not be retrieved.',
      ],
    }
  }
}

/** Reads one asset. Throws a LookupError when Horizon does not list it. */
export async function getAssetRecord(get: HorizonGet, asset: AssetId) {
  const response = await get<HorizonPage<HorizonAsset>>('/assets', {
    asset_code: asset.code,
    asset_issuer: asset.issuer,
  })
  // Match exactly rather than trusting the filter: codes are case-sensitive.
  const record = response.body._embedded.records.find(
    (item) => item.asset_code === asset.code && item.asset_issuer === asset.issuer,
  )
  if (!record) {
    throw new LookupError({
      code: 'asset_not_found',
      message: `Horizon lists no asset with the code ${asset.code} from this issuer on Stellar Mainnet. Asset codes are case-sensitive.`,
      evidenceUrl: response.url,
    })
  }
  return { response, record }
}

/** Validates a classic asset on Mainnet and builds the first report sections. */
export async function investigateAsset(get: HorizonGet, asset: AssetId): Promise<AssetReport> {
  const [lookup, issuer] = await Promise.all([
    // Held as a value so that a missing issuer can give a more precise answer.
    getAssetRecord(get, asset).catch((error: unknown) => {
      if (error instanceof LookupError) return error
      throw error
    }),
    getIssuer(get, asset.issuer),
  ])
  if (lookup instanceof LookupError) {
    if (issuer.coverage.status !== 'not_applicable') throw lookup
    throw new LookupError({
      code: 'issuer_not_found',
      message: 'No asset was found, and this issuer account does not exist on Stellar Mainnet.',
      evidenceUrl: issuer.coverage.url,
    })
  }
  const { response, record } = lookup

  const coverage = coverageFrom(
    response,
    'GET /assets',
    `asset_code=${asset.code}, asset_issuer=${asset.issuer}`,
    1,
  )
  const { supply, missing } = analyseSupply(record)
  const { flags } = record

  return {
    asset,
    overview: {
      data: {
        assetType: record.asset_type,
        contractId: record.contract_id ?? null,
        flags: flags
          ? {
              authRequired: flags.auth_required,
              authRevocable: flags.auth_revocable,
              authImmutable: flags.auth_immutable,
              authClawbackEnabled: flags.auth_clawback_enabled,
            }
          : null,
      },
      coverage,
      notes: [],
    },
    supply: {
      data: supply,
      coverage: {
        ...coverage,
        status: missing.length === 0 ? 'complete' : missing.length === supply.components.length ? 'unavailable' : 'partial',
        errors: missing.map((field) => `Horizon did not return ${field}.`),
      },
      notes: [
        'These are aggregates calculated by Horizon. The holder section checks the trustline and liquidity pool totals against individual records.',
        'The total is not a circulating supply figure. It does not identify balances that are locked, reserved or controlled by the issuer.',
        'Trustline counts include accounts with a zero balance, so they are not holder counts.',
      ],
    },
    issuer,
  }
}
