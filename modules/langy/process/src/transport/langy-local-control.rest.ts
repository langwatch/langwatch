/**
 * The terminal's control requests, `/api/v1/langy/control/requests` (ADR-129), on the developer's
 * own key: the door puts the key's owner on the actor, and each route makes one LangyApi call.
 */

import { defineRestRouter, MANAGEMENT_API_VERSION } from "@langwatch/api/rest";
import {
  approveControlRequestBodySchema,
  approveControlRequestResponseSchema,
  controlActionBodySchema,
  LangyApi,
  listControlRequestsResponseSchema,
  langyControlIdParamsSchema,
  langyControlCancelResultSchema,
} from "@langwatch/langy-contract";

/** Main mounted the family at its dated version and at `latest` as well as bare. */
export const LANGY_CONTROL_DATED_MOUNTS: readonly ["/2026-08-27", "/latest"] = [
  "/2026-08-27",
  "/latest",
];

export type LangyControlMount = "" | (typeof LANGY_CONTROL_DATED_MOUNTS)[number];

/** A dated mount repeats the bare one, so only the bare address is published. */
export function langyControlDocs<Docs extends object>(
  mount: LangyControlMount,
  docs: Docs,
): Docs | { hide: true } {
  return mount === "" ? docs : { hide: true };
}

function localControlRest(mount: LangyControlMount) {
  return defineRestRouter(LangyApi)
    .withNamespace("langy")
    .withVersion(MANAGEMENT_API_VERSION)
    .withCredential("project")
    .withAddressing("literal", { v1Twin: true })

    .get(`/api/langy/control${mount}/requests`, "listLangyControlRequests")
    .withPermission("langy:view")
    .withOutput(listControlRequestsResponseSchema)
    .withDocs(
      langyControlDocs(mount, {
        description:
          "List the open requests Langy made for a folder of mine, on every project I can read. Only the " +
          "person Langy asked ever sees a request, and each one expires thirty minutes after " +
          "it was made.",
      }),
    )
    .handle(({ app, actor }) => app.listLocalControlRequests({ actor }))

    .post(`/api/langy/control${mount}/requests/:requestId/approve`, "approveLangyControlRequest")
    .keepsRecords()
    .withAudit("langy.approveLocalControlRequest")
    .withCredential("project", { key: true })
    .withPermission("langy:create")
    .withParams(langyControlIdParamsSchema)
    .withInput(approveControlRequestBodySchema)
    .withOutput(approveControlRequestResponseSchema)
    .withDocs(
      langyControlDocs(mount, {
        description:
          "Approve one request and share the current folder with the conversation that asked. " +
          "Answers with a Langy session key scoped to that conversation, which is never shown " +
          "again. A request is single use: a second approval is refused.",
      }),
    )
    .handle(({ app, input, actor, key }) =>
      app.approveLocalControlRequest({
        actor,
        requestId: input.requestId,
        ...(key.apiKeyId ? { requestingApiKeyId: key.apiKeyId } : {}),
      }),
    )

    .post(`/api/langy/control${mount}/requests/:requestId/cancel`, "cancelLangyControlRequest")
    .keepsRecords()
    .withAudit("langy.cancelLocalControlRequest")
    .withPermission("langy:create")
    .withParams(langyControlIdParamsSchema)
    .withInput(controlActionBodySchema)
    .withOutput(langyControlCancelResultSchema)
    .withDocs(
      langyControlDocs(mount, {
        description:
          "Refuse one request from the terminal. The card in the chat reads that sharing was " +
          "cancelled, and Langy's next turn offers the choice again.",
      }),
    )
    .handle(({ app, input, actor }) =>
      app.cancelLocalControlRequest({ actor, requestId: input.requestId }),
    )

    .build();
}

export const langyLocalControlRest = localControlRest("");

export const langyLocalControlDatedRests = LANGY_CONTROL_DATED_MOUNTS.map(localControlRest);
