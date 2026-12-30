/**
 * The server half of `share.*`: a permission and a handler per procedure the
 * contract already named. The domain guards (sharing kill switch, thread
 * derivation, allowlist) live in the app and surface as HandledErrors (ADR-057).
 */

import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";
import { ShareApi, shareTrpc } from "@langwatch/share-contract";

export const shareTrpcTransport: TrpcRouterDeclaration<ShareApi, typeof shareTrpc> =
  defineTrpcRouter(ShareApi, shareTrpc)
    /**
     * The list re-displays the secret tokens, so it asks to share as well as to view.
     * A thread is read under `traces:view` too.
     */
    .procedure("listForResource")
    .withPermission(["traces:share", "traces:view"])
    .handle(async ({ app, input }) => app.listForResource(input))

    // A link shows the trace, so who may not read it may not publish it either.
    .procedure("createShare")
    .withPermission(["traces:share", "traces:view"])
    .handle(async ({ app, input, actor }) =>
      app.createShare({
        projectId: input.projectId,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        visibility: input.visibility,
        expiresAt: input.expiresAt ?? null,
        maxViews: input.maxViews ?? null,
        userId: actor.id,
      }),
    )

    .procedure("revoke")
    .withPermission("traces:share")
    .handle(async ({ app, input }) => {
      await app.revokeById(input);
    })

    /** Same standing as switching trace sharing off, which this count is asked before. */
    .procedure("countTraceShares")
    .withPermission("project:manage")
    .handle(async ({ app, input }) => app.countTraceShares(input))

    .procedure("revokeAllTraceShares")
    .withPermission("project:update")
    .handle(async ({ app, input }) => {
      await app.revokeAllTraceShares(input.projectId);
    })
    .build();
