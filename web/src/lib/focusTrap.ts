// Dialog focus handling shared by every modal: focus a control on open, keep Tab
// inside the dialog, and give focus back to whatever opened it on close.
// Initial focus goes to [data-autofocus], else the first focusable, else the box.

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])'

function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement)
}

export function focusTrap(node: HTMLElement) {
  const opener = document.activeElement as HTMLElement | null
  const target = node.querySelector<HTMLElement>('[data-autofocus]') ?? focusables(node)[0] ?? node
  target.focus()

  function onKeydown(e: KeyboardEvent) {
    if (e.key !== 'Tab') return
    // a dialog stacked above this one owns Tab while focus is in it
    if (!node.contains(document.activeElement)) return
    const f = focusables(node)
    if (f.length === 0) {
      e.preventDefault()
      node.focus()
      return
    }
    const first = f[0]
    const last = f[f.length - 1]
    const active = document.activeElement
    if (e.shiftKey && (active === first || active === node)) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && active === last) {
      e.preventDefault()
      first.focus()
    }
  }
  node.addEventListener('keydown', onKeydown)
  return {
    destroy() {
      node.removeEventListener('keydown', onKeydown)
      // only when focus is still ours (or lost to <body>): never yank it away
      // from something the user moved to meanwhile
      const a = document.activeElement
      if (opener?.isConnected && (!a || a === document.body || node.contains(a))) opener.focus()
    },
  }
}
