/** What model-provider lends this module through its declaration (ARCHITECTURE.md §3.4, rule 7). */

import { Lent } from "@langwatch/browser-host/lent";
import {
  ModelDisplayToken,
  ModelSelectorToken,
  type ModelDisplayProps,
  type ModelSelectorProps,
  SavedModelNoticeToken,
  type SavedModelNoticeProps,
} from "@langwatch/model-provider-client";

/** Model-provider's display of one chosen model, rendered as model-provider lends it. */
export function LLMModelDisplay(props: ModelDisplayProps) {
  return <Lent of={ModelDisplayToken} props={props} />;
}

/** Model-provider's model picker, rendered as model-provider lends it. */
export function ModelSelector(props: ModelSelectorProps) {
  return <Lent of={ModelSelectorToken} props={props} />;
}

/** Says which of a row's saved models shut down, as model-provider words it. */
export function SavedModelNotice(props: SavedModelNoticeProps) {
  return <Lent of={SavedModelNoticeToken} props={props} />;
}
