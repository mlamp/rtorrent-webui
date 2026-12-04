<script lang="ts">
  import type { Snippet } from 'svelte'
  import { focusTrap } from '$lib/focusTrap'

  let {
    open = $bindable(false),
    title = '',
    sd = '',
    width = 580,
    // bdClass adds a class to the backdrop so a stacked dialog (e.g. the remove
    // confirm over the detail modal) can raise its own z-index.
    bdClass = '',
    // dismissible gates backdrop-click and ✕ close; set false to block dismissal
    // mid-operation (e.g. while a destructive action is in flight).
    dismissible = true,
    children,
    footer,
  }: {
    open?: boolean
    title?: string
    sd?: string
    width?: number
    bdClass?: string
    dismissible?: boolean
    children?: Snippet
    footer?: Snippet
  } = $props()

  // focus: initial focus on [data-autofocus] (else the first control), a Tab
  // trap, and focus restored to the opener on close (see focusTrap)
</script>

{#if open}
  <div
    class="modal-bd {bdClass}"
    onclick={(e) => {
      if (dismissible && e.target === e.currentTarget) open = false
    }}
    role="presentation"
  >
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <!-- title is the accessible name (no aria-labelledby — the visible .modal-title is decorative text) -->
    <div class="modal" style="width:{width}px" role="dialog" aria-modal="true" aria-label={title || undefined} tabindex="-1" use:focusTrap>
      <div class="modal-top">
        <div class="modal-title">{#if sd}<span class="sd">{sd}</span>{/if}{title}</div>
        <button class="modal-x" onclick={() => dismissible && (open = false)} aria-label="Close">✕</button>
      </div>
      <div class="modal-body">{@render children?.()}</div>
      {#if footer}<div class="modal-foot">{@render footer()}</div>{/if}
    </div>
  </div>
{/if}
