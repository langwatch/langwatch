/** What experiment and prompt lend this module (§3.4 rule 7). */

import { Lent } from "@langwatch/browser-host/lent";
import {
  ComparisonConfigFormToken,
  type ComparisonConfigFormProps,
} from "@langwatch/experiment-client";
import { LlmConfigPopoverToken, type LlmConfigPopoverProps } from "@langwatch/prompt-client";

/** Experiment's form for a comparison evaluator's variants. */
export function ComparisonConfigForm(props: ComparisonConfigFormProps) {
  return <Lent of={ComparisonConfigFormToken} props={props} />;
}

/** Prompt's LLM parameter popover content. */
export function LLMConfigPopover(props: LlmConfigPopoverProps) {
  return <Lent of={LlmConfigPopoverToken} props={props} />;
}
