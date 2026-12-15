// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { JsonValue } from "@langwatch/eventing";
import { OCSF_BODY_TRACE_ID_PATH, withoutOcsfUsers } from "@langwatch/webhook-contract";
import { z } from "zod";

/** Where a push intent names its trace. */
export const OCSF_PUSH_TRACE_ID_PATHS: readonly (readonly string[])[] = [
  ["body", ...OCSF_BODY_TRACE_ID_PATH],
];

const jsonObjectSchema = z.record(z.string(), z.json());

/**
 * A push intent of the project without the people in its event; the same value when it names none
 * or belongs to another project. An intent that names no project is cleared by its trace alone.
 */
export function clearOcsfPushUsers({
  persisted,
  projectId,
}: {
  persisted: JsonValue;
  projectId: string;
}): JsonValue {
  const intent = jsonObjectSchema.safeParse(persisted).data;
  const body = jsonObjectSchema.safeParse(intent?.body).data;
  if (!intent || !body) return persisted;
  if (intent.projectId !== undefined && intent.projectId !== projectId) return persisted;
  const cleared = withoutOcsfUsers(body);
  return cleared === body ? persisted : { ...intent, body: cleared };
}
