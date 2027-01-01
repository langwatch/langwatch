/** What model-provider lends this module through its declaration (ARCHITECTURE.md §3.4, rule 7). */

import { Lent } from "@langwatch/browser-host/lent";
import {
  SavedModelNoticeToken,
  type SavedModelNoticeProps,
} from "@langwatch/model-provider-client";

/** Says which of a row's saved models shut down, as model-provider words it. */
export function SavedModelNotice(props: SavedModelNoticeProps) {
  return <Lent of={SavedModelNoticeToken} props={props} />;
}
