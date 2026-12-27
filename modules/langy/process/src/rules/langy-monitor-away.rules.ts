/**
 * The away half of the online evaluation editor's actions. An unsaved draft lives in the open page
 * alone, so with no page there is nothing to read or write: the answer is a link to open one.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
/** Read by the agent: without it a link reads like a write that landed. */
const AWAY_NOTE =
  "No open online evaluation editor answered, so nothing was read or written. The draft exists " +
  "only in the page: ask the user to open the link, then run the command again.";

const EDITOR_LINK_LABEL = "Open the online evaluation editor";

/** Whether a kind is the editor's, the server's own steps included. */
export function isMonitorKind(kind: string): boolean {
  return kind.startsWith("monitor.");
}

export function monitorEditorLink({ projectSlug }: { projectSlug: string }): {
  note: string;
  href: string;
  label: string;
} {
  return {
    note: AWAY_NOTE,
    href: `/${projectSlug}/online-evaluations/new`,
    label: EDITOR_LINK_LABEL,
  };
}
