import { MediaQuery } from 'svelte/reactivity'

// Below Tailwind's `lg` breakpoint the 300 px sidebar would starve the table,
// so its filters open as a drawer instead.
export const drawerSidebar = new MediaQuery('(max-width: 1023px)', false)
