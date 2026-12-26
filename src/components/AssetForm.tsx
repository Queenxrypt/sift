import { type SubmitEvent, useState } from 'react'
import { type AssetField, type AssetId, splitCanonical, validateAssetId } from '../../shared/assetId.ts'

interface Props {
  initial: AssetId | null
  loading: boolean
  onSubmit: (asset: AssetId) => void
}

export function AssetForm({ initial, loading, onSubmit }: Props) {
  const [code, setCode] = useState(initial?.code ?? '')
  const [issuer, setIssuer] = useState(initial?.issuer ?? '')
  const [errors, setErrors] = useState<Partial<Record<AssetField, string>>>({})

  /** Pasting CODE:ISSUER into either field fills both. */
  function change(field: AssetField, value: string) {
    const pair = splitCanonical(value)
    if (pair) {
      setCode(pair.code)
      setIssuer(pair.issuer)
      setErrors({})
      return
    }
    if (field === 'code') setCode(value)
    else setIssuer(value)
    setErrors((current) => ({ ...current, [field]: undefined }))
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const result = validateAssetId(code, issuer)
    if (result.ok) {
      setErrors({})
      onSubmit(result.asset)
      return
    }
    setErrors(result.errors)
    document.getElementById(result.errors.code ? 'asset-code' : 'asset-issuer')?.focus()
  }

  return (
    <form className="asset-form" onSubmit={submit} noValidate>
      <div className="field">
        <label htmlFor="asset-code">Asset code</label>
        <input
          id="asset-code"
          value={code}
          onChange={(event) => change('code', event.target.value)}
          placeholder="USDC"
          autoComplete="off"
          spellCheck={false}
          required
          aria-invalid={Boolean(errors.code)}
          aria-describedby="asset-code-error"
        />
        <p id="asset-code-error" className="field-error">{errors.code}</p>
      </div>
      <div className="field">
        <label htmlFor="asset-issuer">Issuer public key</label>
        <input
          id="asset-issuer"
          value={issuer}
          onChange={(event) => change('issuer', event.target.value)}
          placeholder="G…"
          autoComplete="off"
          spellCheck={false}
          required
          aria-invalid={Boolean(errors.issuer)}
          aria-describedby="asset-issuer-error"
        />
        <p id="asset-issuer-error" className="field-error">{errors.issuer}</p>
      </div>
      <button type="submit" disabled={loading}>{loading ? 'Checking…' : 'Investigate'}</button>
    </form>
  )
}
