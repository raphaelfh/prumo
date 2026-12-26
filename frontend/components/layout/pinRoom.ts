/**
 * The room a row leaves for a toggle pinned over it (`PinnedToggle`). The
 * toggle is 12px from the window edge and 28px wide (36px painted on touch);
 * change these together with that inset. Literal class strings: Tailwind
 * reads them from the source.
 */
export const PIN_ROOM = {
  headerLeft:
    'lg:pl-9 lg:@[48rem]/headerbar:pl-6 lg:[@media(pointer:coarse)]:pl-11 lg:[@media(pointer:coarse)]:@[48rem]/headerbar:pl-8',
  headerRight:
    'pr-9 @[48rem]/headerbar:pr-6 [@media(pointer:coarse)]:pr-11 [@media(pointer:coarse)]:@[48rem]/headerbar:pr-8',
  panelRow: 'pr-12 [@media(pointer:coarse)]:pr-14',
  sidebarRow: 'pl-12 [@media(pointer:coarse)]:pl-14',
};
