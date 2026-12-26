import { createContext, type MouseEvent, type ReactNode, useContext } from 'react'
import type { AssetId } from '../../shared/assetId.ts'

interface Navigation {
  asset: AssetId
  openAccount: (account: string) => void
}

export const AccountNavigation = createContext<Navigation | null>(null)

export const accountUrl = (asset: AssetId, account: string) =>
  `?asset=${asset.code}:${asset.issuer}&account=${account}`

/** Opens an account inside the current investigation. Contracts stay as text. */
export function AccountLink({ address, children }: { address: string; children?: ReactNode }) {
  const navigation = useContext(AccountNavigation)
  if (!navigation || !address.startsWith('G')) return <span className="address">{children ?? address}</span>

  function open(event: MouseEvent) {
    // Leave new-tab and new-window clicks to the browser.
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return
    event.preventDefault()
    navigation!.openAccount(address)
  }
  return (
    <a className="address" href={accountUrl(navigation.asset, address)} onClick={open}>
      {children ?? address}
    </a>
  )
}
