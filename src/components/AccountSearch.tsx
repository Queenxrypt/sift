import { type SubmitEvent, useContext, useState } from 'react'
import type { AssetId } from '../../shared/assetId.ts'
import { isPublicKey } from '../../shared/strkey.ts'
import { AccountLink, AccountNavigation } from './AccountLink.tsx'

export function AccountSearch({ asset }: { asset: AssetId }) {
  const navigation = useContext(AccountNavigation)
  const [value, setValue] = useState('')
  const [error, setError] = useState('')

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const account = value.trim()
    if (!isPublicKey(account)) {
      setError('Enter a full account address. It starts with G and has 56 characters.')
      document.getElementById('account-address')?.focus()
      return
    }
    setError('')
    navigation?.openAccount(account)
  }

  return (
    <section className="report-section" id="accounts">
      <header><h3>Investigate an account</h3></header>
      <p className="calculation">
        Select any account address in this report, or enter one here, to see its balances, its
        transfers of {asset.code} and who it deals with.
      </p>
      <form className="asset-form account-form" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="account-address">Account address</label>
          <input
            id="account-address"
            value={value}
            onChange={(event) => {
              setValue(event.target.value)
              setError('')
            }}
            placeholder="G…"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={Boolean(error)}
            aria-describedby="account-address-error"
          />
          <p id="account-address-error" className="field-error">{error}</p>
        </div>
        <button type="submit">Investigate account</button>
      </form>
      <p>Start with the issuer: <AccountLink address={asset.issuer} /></p>
    </section>
  )
}
