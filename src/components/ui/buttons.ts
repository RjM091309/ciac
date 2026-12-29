/**
 * Page toolbar buttons: the "+ New …" (and its outlined neighbours) beside a
 * list's search box. Same height as the search box (h-9), so every page lines
 * up. Colours stay with the caller (`style`), since they come from theme variables.
 */
export const TOOLBAR_BTN =
  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 text-xs font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';
/** Filled (navy) toolbar button. */
export const TOOLBAR_BTN_PRIMARY = `${TOOLBAR_BTN} shadow-sm`;
/** Outlined toolbar button. */
export const TOOLBAR_BTN_OUTLINE = `${TOOLBAR_BTN} border`;
