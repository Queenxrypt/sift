import { createContext, type MouseEvent, type ReactNode, useContext } from 'react'

interface Navigation {
  openAccount: (account: string) => void
  urlOf: (account: string) => string
  /** The only accounts that can be opened, as in a saved report. Any, if absent. */
  only?: ReadonlySet<string>
}

export const AccountNavigation = createContext<Navigation | null>(null)

/** Opens an account inside the current investigation. Contracts stay as text. */
export function AccountLink({ address, children }: { address: string; children?: ReactNode }) {
  const navigation = useContext(AccountNavigation)
  if (!navigation || !address.startsWith('G') || navigation.only?.has(address) === false) return <span className="address">{children ?? address}</span>

  function open(event: MouseEvent) {
    // Leave new-tab and new-window clicks to the browser.
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return
    event.preventDefault()
    navigation!.openAccount(address)
  }
  return (
    <a className="address" href={navigation.urlOf(address)} onClick={open}>
      {children ?? address}
    </a>
  )
}
