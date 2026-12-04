/**
 * The periodic key-map push (§2.2): every 5 minutes one intent per pushed-mode organisation,
 * keyed by organisation and slot so two workers' copies of a wake dedupe, and each organisation
 * delivered alone so one failing never holds the next.
 */
import type { IntentSpec, WakeHandler } from "@langwatch/eventing";
import { z } from "zod";

export const LWQL_KEY_MAP_PUSH_PROCESS_NAME = "lwql_key_map_push";
export const LWQL_KEY_MAP_PUSH_INTERVAL_MS = 5 * 60_000;

export const lwqlKeyMapPushSchema = z.object({
  organizationId: z.string().min(1),
  scheduledFor: z.number().int(),
});

export const lwqlKeyMapPushStateSchema = z.object({ lastWakeAt: z.number().nullable() });
type LwqlKeyMapPushState = z.infer<typeof lwqlKeyMapPushStateSchema>;

type LwqlKeyMapPushIntents = { push: IntentSpec<typeof lwqlKeyMapPushSchema> };

/** `organizationIds` is read at each wake: pushed mode is process config, not stored state. */
export function lwqlKeyMapPushWake({
  organizationIds,
}: {
  organizationIds: () => readonly string[];
}): WakeHandler<LwqlKeyMapPushState, LwqlKeyMapPushIntents> {
  return (_state, ctx) => ({
    state: { lastWakeAt: ctx.at },
    intents: organizationIds().map((organizationId) =>
      ctx.intent("push", `push:${organizationId}:${ctx.at}`, {
        organizationId,
        scheduledFor: ctx.at,
      }),
    ),
  });
}
