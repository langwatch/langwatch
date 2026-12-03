/**
 * The server half of `traceRemoval.*` (ADR-217). Project procedures declare `traces:delete` (or
 * `traces:view` for a trace's removal state); organization procedures are service-authorized,
 * keeping only the projects where the caller holds `traces:delete`. Transport only.
 */
import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";
import { TraceApi, traceRemovalTrpc } from "@langwatch/trace-contract";

/** The reason every organization procedure declares. */
const PER_PROJECT =
  "a person's traces span every project of the organization, so the application keeps only the projects where the caller holds traces:delete and refuses as forbidden when none is left";

const ORGANIZATION_ENFORCED = {
  organizationId:
    "TraceErasureService.permittedProjects asks authz for traces:delete on each live project of this organization",
};

export const traceRemovalTrpcTransport: TrpcRouterDeclaration<TraceApi, typeof traceRemovalTrpc> =
  defineTrpcRouter(TraceApi, traceRemovalTrpc)
    .procedure("archive")
    .withAudit({ target: "organization", via: "projectId" })
    .withPermission("traces:delete")
    .handle(({ app, input, actor }) =>
      app.archiveTraces({
        projectId: input.projectId,
        traceIds: input.traceIds,
        callerUserId: actor.id,
      }),
    )

    .procedure("restore")
    .withAudit({ target: "organization", via: "projectId" })
    .withPermission("traces:delete")
    .handle(({ app, input, actor }) =>
      app.restoreTraces({
        projectId: input.projectId,
        traceIds: input.traceIds,
        callerUserId: actor.id,
      }),
    )

    .procedure("requestErasure")
    .withAudit({ target: "organization", via: "projectId" })
    .withPermission("traces:delete")
    .handle(({ app, input, actor }) =>
      app.requestTraceErasure({
        projectId: input.projectId,
        traceIds: input.traceIds,
        reference: input.reference,
        source: input.source,
        callerUserId: actor.id,
      }),
    )

    .procedure("findTracesByUser")
    .serviceAuthorized({
      reason: `${PER_PROJECT}; nothing is hidden or deleted`,
      permissions: ["traces:delete"],
      enforces: ORGANIZATION_ENFORCED,
    })
    .handle(({ app, input, actor }) =>
      app.findTracesByUser({
        organizationId: input.organizationId,
        userId: input.userId,
        callerUserId: actor.id,
      }),
    )

    .procedure("requestUserErasure")
    .serviceAuthorized({
      reason: `${PER_PROJECT}; projects the caller named outside that set are left out`,
      permissions: ["traces:delete"],
      enforces: ORGANIZATION_ENFORCED,
    })
    .handle(({ app, input, actor }) =>
      app.requestUserErasure({
        organizationId: input.organizationId,
        userId: input.userId,
        projectIds: input.projectIds,
        reference: input.reference,
        callerUserId: actor.id,
      }),
    )

    .procedure("listErasureRequests")
    .serviceAuthorized({
      reason: `${PER_PROJECT}; only requests touching one of those projects are listed`,
      permissions: ["traces:delete"],
      enforces: ORGANIZATION_ENFORCED,
    })
    .handle(({ app, input, actor }) =>
      app.listErasureRequests({ organizationId: input.organizationId, callerUserId: actor.id }),
    )

    .procedure("getErasureRequest")
    .serviceAuthorized({
      reason: `${PER_PROJECT}; a request touching none of those projects is answered as not found`,
      permissions: ["traces:delete"],
      enforces: ORGANIZATION_ENFORCED,
    })
    .handle(({ app, input, actor }) =>
      app.getErasureRequest({
        organizationId: input.organizationId,
        requestId: input.requestId,
        callerUserId: actor.id,
      }),
    )

    .procedure("retryErasure")
    .serviceAuthorized({
      reason: `${PER_PROJECT}; a request touching none of those projects is answered as not found`,
      permissions: ["traces:delete"],
      enforces: ORGANIZATION_ENFORCED,
    })
    .handle(({ app, input, actor }) =>
      app.retryErasureRequest({
        organizationId: input.organizationId,
        requestId: input.requestId,
        callerUserId: actor.id,
      }),
    )

    .procedure("removalState")
    .withPermission("traces:view")
    .handle(({ app, input }) =>
      app.traceRemovalState({ projectId: input.projectId, traceId: input.traceId }),
    )
    .build();
