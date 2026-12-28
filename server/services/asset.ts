import type { AssetId } from '../../shared/assetId.ts'
import type { ApiError, AssetReport, Coverage, IssuerInfo, Section } from '../../shared/report.ts'
import { HorizonError, type HorizonGet, type HorizonResponse, LOOKUP, type RequestOptions } from '../horizon/client.ts'
import type { HorizonAccount, HorizonAsset } from '../horizon/types.ts'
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

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const absent = (value: unknown) => value === undefined || value === null

function malformed(problem: string, response: HorizonResponse<unknown>) {
  return new HorizonError('upstream', `Horizon answered, but ${problem}.`, response.url, response.retries)
}

/** Names the first field SIFT could misread. Fields left out are reported elsewhere. */
function badAssetField(record: Record<string, unknown>): string | null {
  const isAmount = (value: unknown) => typeof value === 'string' && /^\d+(\.\d{1,7})?$/.test(value)
  const isCount = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0
  const isFlag = (value: unknown) => typeof value === 'boolean'
  if (typeof record.asset_type !== 'string') return 'asset_type'
  if (!absent(record.contract_id) && typeof record.contract_id !== 'string') return 'contract_id'

  const groups: [string, string[], (value: unknown) => boolean][] = [
    ['balances', ['authorized', 'authorized_to_maintain_liabilities', 'unauthorized'], isAmount],
    ['accounts', ['authorized', 'authorized_to_maintain_liabilities', 'unauthorized'], isCount],
  ]
  for (const [name, keys, valid] of groups) {
    const group = record[name]
    if (absent(group)) continue
    if (!isObject(group)) return name
    const bad = keys.find((key) => !absent(group[key]) && !valid(group[key]))
    if (bad) return `${name}.${bad}`
  }
  const fields = (keys: string[], valid: (value: unknown) => boolean) => keys.find((key) => !absent(record[key]) && !valid(record[key]))
  const bad =
    fields(['claimable_balances_amount', 'liquidity_pools_amount', 'contracts_amount'], isAmount) ??
    fields(['num_claimable_balances', 'num_liquidity_pools', 'num_contracts'], isCount)
  if (bad) return bad

  // A missing flag would otherwise be shown as "No".
  const { flags } = record
  if (absent(flags)) return null
  if (!isObject(flags)) return 'flags'
  const flag = ['auth_required', 'auth_revocable', 'auth_immutable', 'auth_clawback_enabled'].find((key) => !isFlag(flags[key]))
  return flag ? `flags.${flag}` : null
}

async function getIssuer(get: HorizonGet, issuer: string): Promise<Section<IssuerInfo>> {
  const scope = `Issuer account ${issuer}`
  try {
    const response = await get<HorizonAccount>(`/accounts/${issuer}`, {}, LOOKUP)
    const { body } = response
    const usable =
      isObject(body) &&
      (absent(body.home_domain) || typeof body.home_domain === 'string') &&
      (absent(body.last_modified_time) || typeof body.last_modified_time === 'string') &&
      (absent(body.last_modified_ledger) || typeof body.last_modified_ledger === 'number')
    if (!usable) throw malformed('its record of the issuer account was not in the expected form', response)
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
export async function getAssetRecord(get: HorizonGet, asset: AssetId, options: RequestOptions = LOOKUP) {
  const query = { asset_code: asset.code, asset_issuer: asset.issuer }
  const response = await get<unknown>('/assets', query, options)
  // Match exactly rather than trusting the filter: codes are case-sensitive.
  const embedded = isObject(response.body) ? response.body._embedded : null
  const records = isObject(embedded) ? embedded.records : null
  if (!Array.isArray(records) || !records.every(isObject)) {
    throw malformed('its list of assets was missing or not in the expected form', response)
  }
  const record = records.find((item) => item.asset_code === asset.code && item.asset_issuer === asset.issuer)
  if (!record) {
    throw new LookupError({
      code: 'asset_not_found',
      message: `Horizon lists no asset with the code ${asset.code} from this issuer on Stellar Mainnet. Asset codes are case-sensitive.`,
      evidenceUrl: response.url,
    })
  }
  const bad = badAssetField(record)
  if (bad) throw malformed(`the asset record had a missing or unexpected value for ${bad}`, response)
  return { response, record: record as unknown as HorizonAsset }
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
