/**
 * Painted size and touch target are separate things. On a coarse pointer a
 * control is PAINTED a little larger than on desktop but never 44px; it reaches
 * the 44px target through this transparent `after:` box, centred on it: at least
 * 44px both ways, the control's own width when it is wider. The host needs
 * `relative` (Button, PILL and the icon sizes carry it). Written out as literal
 * classes so Tailwind's scanner sees them.
 */
export const COARSE_HIT =
  "[@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:left-1/2 [@media(pointer:coarse)]:after:top-1/2 [@media(pointer:coarse)]:after:h-11 [@media(pointer:coarse)]:after:w-full [@media(pointer:coarse)]:after:min-w-11 [@media(pointer:coarse)]:after:-translate-x-1/2 [@media(pointer:coarse)]:after:-translate-y-1/2";
