const ISSUE_LINE = '[role="alert"]:not([data-testid="save-issues"])';
const MARKED_FIELD = '[aria-invalid="true"], [data-invalid]';

/** After a refused Save, centres the first issue line, or the first marked field without one. */
export function scrollToFirstIssue(pane: HTMLElement | null): void {
  requestAnimationFrame(() => {
    const target = pane?.querySelector(ISSUE_LINE) ?? pane?.querySelector(MARKED_FIELD);
    target?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  });
}
