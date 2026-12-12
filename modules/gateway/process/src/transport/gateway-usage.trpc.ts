/**
 * The server half of `gatewayUsage.*`. The keys a caller may total over are data the resolver
 * loads, so the membership filter is the check, declared as such; another member's personal key
 * stays out of both unless the caller may see its spend.
 */
import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";
import { GatewayApi, gatewayUsageTrpc } from "@langwatch/gateway-contract";
import { type Instant, Temporal, toEpochMs } from "@langwatch/time";

/** The window a caller asked for, as the usage reader takes it. */
function usageWindow(input: { fromDate: string; toDate: string }): {
  fromDate: Instant;
  toDate: Instant;
} {
  return {
    fromDate: Temporal.Instant.fromEpochMilliseconds(toEpochMs(input.fromDate)),
    toDate: Temporal.Instant.fromEpochMilliseconds(toEpochMs(input.toDate)),
  };
}

export const gatewayUsageTrpcTransport: TrpcRouterDeclaration<GatewayApi, typeof gatewayUsageTrpc> =
  defineTrpcRouter(GatewayApi, gatewayUsageTrpc)
    // Membership-based like virtualKeys.list: the summary totals the keys the
    // caller can see, so its numbers reconcile with the table a click arrives
    // from. A non-member sees no keys and gets an empty summary.
    .procedure("summary")
    .serviceAuthorized({
      reason:
        "usage is summed only over the keys the caller's membership in this organization makes visible, less other members' personal keys unless the caller holds virtualKeys:viewOtherPersonal at the organization; the membership filter in the resolver is the check",
      permissions: ["gatewayUsage:view"],
    })
    .handle(async ({ app, input, actor }) => {
      const keys = await app.listVisibleVirtualKeys({
        organizationId: input.organizationId,
        userId: actor.id,
      });

      return app.usageSummary({
        organizationId: input.organizationId,
        reader: { kind: "member", userId: actor.id },
        virtualKeyIds: keys.map((k) => k.id),
        window: usageWindow(input),
      });
    })

    .procedure("summaryForVirtualKey")
    .serviceAuthorized({
      reason:
        "the key is loaded within this organization and must be visible to the caller's membership set, and another member's personal key needs virtualKeys:viewOtherPersonal at the organization; a miss is answered as not found",
      permissions: ["gatewayUsage:view"],
    })
    .handle(async ({ app, input, actor }) => {
      // Same visibility rule as virtualKeys.get: a key the caller cannot see, or
      // whose spend they may not see, is indistinguishable from one that does not exist.
      await app.getVisibleVirtualKeyForUser({
        organizationId: input.organizationId,
        id: input.virtualKeyId,
        userId: actor.id,
      });

      return app.usageSummaryForVirtualKey({
        organizationId: input.organizationId,
        reader: { kind: "member", userId: actor.id },
        virtualKeyId: input.virtualKeyId,
        window: usageWindow(input),
        model: input.model,
      });
    })
    .build();
