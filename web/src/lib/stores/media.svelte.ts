import { MediaQuery } from 'svelte/reactivity'

// Below Tailwind's `md` breakpoint: the phone layout (compact two-line rows,
// sidebar as a drawer).
export const narrow = new MediaQuery('(max-width: 767px)', false)
