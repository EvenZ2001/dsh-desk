// Preserve pointer ownership while dragging the toolbar.
export function pointerGate() {
  let previous = 0
  let owned = false
  return ({ left, right, middle, inside, modal, enabled }) => {
    const mask = Number(left) | Number(right) << 1 | Number(middle) << 2
    const press = (mask & ~previous) !== 0
    if (left && !(previous & 1)) owned = inside
    if (modal || !enabled) owned = true
    const probe = enabled && !modal && !owned
    const dismiss = press && !inside && !modal && !(owned && (previous & 1))
    previous = mask
    if (!left) owned = false
    return { probe, dismiss }
  }
}
