/**
 * The span names and metadata keys the project's traces carried over the last 30 days, which the
 * Variables picker offers as fields. None while they load or when the read fails.
 */
import { nowInstant } from "@langwatch/time";
import { reservedTraceMetadataSchema } from "@langwatch/trace-contract";
import { useState } from "react";

import {
  NO_PROJECT_FIELDS,
  type ProjectFields,
} from "../model/online-evaluation-variable-mapping.ts";
import { monitorApi } from "./monitor-api.ts";

const HOUR_MS = 60 * 60 * 1000;
const WINDOW_MS = 30 * 24 * HOUR_MS;

/** Reserved keys are not custom metadata, so `Attributes['metadata.<key>']` never reads them. */
const RESERVED_KEYS: ReadonlySet<string> = new Set([
  ...Object.keys(reservedTraceMetadataSchema.shape),
  "custom",
  "all_keys",
]);

export function useProjectFields({ projectId }: { projectId: string | undefined }): ProjectFields {
  const [window] = useState(() => {
    // Up to the next full hour, so the panes that read them within the hour share one read.
    const endDate = Math.ceil(nowInstant().epochMilliseconds / HOUR_MS) * HOUR_MS;
    return { startDate: endDate - WINDOW_MS, endDate };
  });
  const read = monitorApi.traces.getFieldNames.useQuery(
    { projectId: projectId ?? "", ...window },
    { enabled: !!projectId },
  );
  if (!read.data) return NO_PROJECT_FIELDS;
  return {
    spanNames: [...new Set(read.data.spanNames.map((span) => span.key))],
    metadataKeys: [
      ...new Set(
        read.data.metadataKeys.map((key) => key.key).filter((key) => !RESERVED_KEYS.has(key)),
      ),
    ],
  };
}
