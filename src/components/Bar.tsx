/** Decorative bar. The figure itself is always shown as text beside it. */
export function Bar({ share }: { share: string | null }) {
  return (
    <span className="bar" aria-hidden="true">
      <span style={{ width: `${Math.min(100, Number(share ?? 0))}%` }} />
    </span>
  )
}
