/**
 * The server half of `dataPrivacy.*`: a permission and a handler per
 * procedure. Writes are authorized on the TARGET scope's own tier, anchored
 * to the acting project's organization — no member can push a rule up.
 */

import { permissionBy } from "@langwatch/api/access";
import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";
import { DataPrivacyApi, dataPrivacyTrpc } from "@langwatch/data-privacy-contract";

const SCOPE_TARGETED_PERMISSIONS = [
  "organization:manage",
  "team:manage",
  "project:manage",
] as const;

function scopeTargeted(act: string): {
  reason: string;
  permissions: typeof SCOPE_TARGETED_PERMISSIONS;
  enforces: { projectId: string };
} {
  return {
    reason:
      "The authorized target is the organization, department, team or project named by `scope`, " +
      "which the app anchors to this project's organization first — the `projectId` this input " +
      "also carries is not acted on.",
    permissions: SCOPE_TARGETED_PERMISSIONS,
    enforces: {
      projectId: `assertScopeBelongsToProjectOrganization anchors the scope to this project's organization; assertCanWriteScope authorizes the ${act}`,
    },
  };
}

/** An organization-anchored write asks the permission of the tier it writes, at that target. */
const WRITE_ON_ORGANIZATION_SCOPE = permissionBy({
  field: "scope.scopeType",
  map: {
    ORGANIZATION: {
      permission: "organization:manage",
      tier: "organization",
      field: "organizationId",
    },
    DEPARTMENT: {
      permission: "organization:manage",
      tier: "organization",
      field: "organizationId",
    },
    TEAM: { permission: "team:manage", tier: "team", field: "scope.scopeId" },
    PROJECT: { permission: "project:manage", tier: "project", field: "scope.scopeId" },
  },
});

export const dataPrivacyTrpcTransport: TrpcRouterDeclaration<
  DataPrivacyApi,
  typeof dataPrivacyTrpc
> = defineTrpcRouter(DataPrivacyApi, dataPrivacyTrpc)
  /**
   * `project:view`: reading the screen is a project read. The snapshot filters
   * the rules and the writable scopes it returns by what the caller may
   * actually see, so a wider gate here would not widen the answer.
   */
  .procedure("getSnapshot")
  .withPermission("project:view")
  .handle(async ({ app, input, actor }) =>
    app.getSnapshot({ projectId: input.projectId, userId: actor.id }),
  )

  .procedure("setForScope")
  .serviceAuthorized(scopeTargeted("write"))
  .handle(async ({ app, input, actor }) =>
    app.setScopeRule({
      projectId: input.projectId,
      scope: input.scope,
      personalOnly: input.personalOnly,
      config: input.config,
      acceptPaidPii: input.acceptPaidPii,
      userId: actor.id,
    }),
  )

  .procedure("removeForScope")
  .serviceAuthorized(scopeTargeted("removal"))
  .handle(async ({ app, input, actor }) => {
    await app.removeScopeRule({
      projectId: input.projectId,
      scope: input.scope,
      personalOnly: input.personalOnly,
      acceptPaidPii: input.acceptPaidPii,
      userId: actor.id,
    });
  })

  /** Rules and writable scopes are still filtered per reader, as for a project read. */
  .procedure("getOrganizationSnapshot")
  .withPermission("organization:view")
  .handle(async ({ app, input, actor }) =>
    app.getOrganizationSnapshot({ organizationId: input.organizationId, userId: actor.id }),
  )

  .procedure("setForOrganizationScope")
  .withPermission(WRITE_ON_ORGANIZATION_SCOPE)
  .handle(async ({ app, input, actor }) =>
    app.setOrganizationScopeRule({
      organizationId: input.organizationId,
      scope: input.scope,
      personalOnly: input.personalOnly,
      config: input.config,
      acceptPaidPii: input.acceptPaidPii,
      userId: actor.id,
    }),
  )

  .procedure("removeForOrganizationScope")
  .withPermission(WRITE_ON_ORGANIZATION_SCOPE)
  .handle(async ({ app, input, actor }) => {
    await app.removeOrganizationScopeRule({
      organizationId: input.organizationId,
      scope: input.scope,
      personalOnly: input.personalOnly,
      acceptPaidPii: input.acceptPaidPii,
      userId: actor.id,
    });
  })

  /** Accepting the model's price binds the whole organization: its admins' act alone. */
  .procedure("acceptPiiRedactionModel")
  .withPermission("organization:manage")
  .handle(async ({ app, input, actor }) => {
    await app.acceptPiiRedactionModel({ organizationId: input.organizationId, userId: actor.id });
  })

  /** A project read, as the privacy snapshot is. */
  .procedure("getPiiRedactionLevel")
  .withPermission("project:view")
  .handle(async ({ app, input }) => ({
    level: await app.getPiiRedactionLevel({ projectId: input.projectId }),
  }))

  /** Writes the project's own rule, so it asks what a project rule write asks: project:manage. */
  .procedure("turnOnPiiRedaction")
  .refusedOnAggregate()
  .withPermission("project:manage")
  .handle(async ({ app, input }) => ({
    level: await app.turnOnPiiRedaction({ projectId: input.projectId }),
  }))
  .build();
