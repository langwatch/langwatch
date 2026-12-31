import type { SuggestBodyProps } from "@langwatch/annotation-contract";

import { useFieldRedaction } from "../../behavior/use-field-redaction.ts";
import { useAnnotationHost } from "../../model/annotation-host.ts";
import { SuggestBody } from "../blocks/annotation-form-body.tsx";

/** The suggestion form as annotation lends it, told whether its reviewer can see the original. */
export function AnnotationSuggestBody({ state, originalOutput }: SuggestBodyProps) {
  const host = useAnnotationHost();
  const redaction = useFieldRedaction({
    projectId: host.project()?.id,
    canRead: host.hasPermission("project:view"),
  });

  return (
    <SuggestBody
      state={state}
      originalOutput={originalOutput}
      isOriginalHidden={redaction[state.suggestTarget].isRedacted}
    />
  );
}
