/**
 * the size every control takes once a thumb is likely to press it.
 *
 * one rule for all of them rather than one in each module, so a control added
 * later is either in this list or plainly missing from it. 60rem is where the
 * index becomes a sheet, which is where a tablet starts; 44px is the smallest
 * target a thumb hits reliably (WCAG 2.2 SC 2.5.5).
 */
export const TOUCH_CSS = `
@media (max-width:60rem){
  :root{--bar:60px}
  :is(summary,.ask[open] > .ask-row,.btn,.copy,.scheme,.q-chip,.section-asks .q-chip,.chip,.reply-show,.reply-close,.approve-rest,.summary-jump,.board-set a,.board-link,.drawer-nav a,.note-edit,.note-remove-row,.note-clear,.note-save,.note-cancel,.note-drop,.probe-move,.kanban-close,.embed-viewport,.embed-rotate,.spine-link,.spine-name,.triage-link,.map-filter button,.cmp-slide input,.observation-tick,.dg-parts .ask-pin){min-height:2.75rem}
  :is(.copy,.scheme,.q-chip,.probe-move,.embed-viewport,.embed-rotate,.map-filter button){min-width:2.75rem}
  :is(.section-asks .q-chip,.reply-show,.reply-close,.board-set a,.board-link,.drawer-nav a,.summary-jump,.mermaid-source summary,.note-edit,.note-remove-row,.note-save,.note-cancel,.note-drop){align-content:center; align-items:center}
  /* drawn small on purpose, so the target grows around them instead */
  :is(.note-add,.pin)::after{content:""; position:absolute; inset:-8px}
}
`.trim();
