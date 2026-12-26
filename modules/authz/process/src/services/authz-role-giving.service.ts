/** The writes that give somebody a role at a scope, or change the role a binding gives. */
import type { Actor } from "@langwatch/authorization";
import {
  GrantValidationError,
  scopeOrganizationId,
  type AuthzAttachBindingsInput,
  type AuthzAttachBindingsOutput,
  type AuthzAttachGrantInput,
  type AuthzChangeBindingRoleInput,
  type AuthzReplaceGrantInput,
  type AuthzScopeRef,
  type AuthzUpdateGrantInput,
  type GrantEventSource,
  type GrantPrincipal,
} from "@langwatch/authz-contract";
import { nowInstant } from "@langwatch/time";

import type { AuthzCompatibilityLedger } from "../app/authz.app.ts";
import type { AuthzEpochRepository } from "../repositories/authz-epoch.repository.ts";
import type {
  AuthzGrantRepository,
  BindingPrincipalWhere,
} from "../repositories/authz-grant.repository.ts";
import {
  RESOURCE_SCOPE_REJECTION,
  SCOPE_TYPE_FOR_REF,
  grantLedgerActor,
  grantWriteRow,
} from "../rules/grant-write.rules.ts";
import { AuthzGrantGuardsService } from "./authz-grant-guards.service.ts";
import type { AuthzGrantWriterService } from "./authz-grant-writer.service.ts";

type AuthzRoleGivingOptions = Readonly<{
  repository: AuthzGrantRepository;
  ledger: Pick<AuthzCompatibilityLedger, "attachBindings" | "changeBindingRole">;
  epoch: AuthzEpochRepository;
  newBindingId: () => string;
  bindingWriter: AuthzGrantWriterService;
  guards: AuthzGrantGuardsService;
}>;

export type AuthzAttachGrantRequest = Omit<AuthzAttachGrantInput, "actor" | "where"> & {
  actor: { userId: string } | Actor;
  where: AuthzScopeRef;
  source?: GrantEventSource;
};

export type AuthzReplaceGrantRequest = Omit<AuthzReplaceGrantInput, "from" | "to"> & {
  from: AuthzScopeRef;
  to: AuthzScopeRef;
};

/** The role-giving half of AuthzGrantsService, which is its one caller. */
export class AuthzRoleGivingService {
  static create(options: AuthzRoleGivingOptions): AuthzRoleGivingService {
    return new AuthzRoleGivingService(options);
  }

  private readonly bindingWriter: AuthzGrantWriterService;
  private readonly guards: AuthzGrantGuardsService;

  private constructor(private readonly options: AuthzRoleGivingOptions) {
    this.bindingWriter = options.bindingWriter;
    this.guards = options.guards;
  }

  /** INSERT (who, role, where) — visible on the next check. */
  async attach({
    actor,
    who,
    role,
    where,
    source = "grants-service",
    expiresAtMs,
  }: AuthzAttachGrantRequest): Promise<{ bindingId: string }> {
    if (where.type === "resource") {
      throw new GrantValidationError(RESOURCE_SCOPE_REJECTION, {
        kind: where.kind,
        resourceId: where.id,
      });
    }

    AuthzGrantGuardsService.assertExpiryInFuture({
      expiresAtMs,
      nowMs: this.nowMs(),
      meta: { scopeType: where.type, scopeId: where.id },
    });
    const organizationId = scopeOrganizationId(where);
    const { repository } = this.options;
    await this.guards.assertScopeBelongsToOrganization({ where, organizationId });
    await this.guards.assertRoleUsable({ role, organizationId });
    await this.bindingWriter.assertNoBillingOnlyPrincipal({
      organizationId,
      userIds: who.type === "user" ? [who.id] : [],
    });

    const row = grantWriteRow({
      bindingId: this.options.newBindingId(),
      principal: this.principalWhere(who),
      role,
      where,
      organizationId,
      expiresAtMs,
    });
    try {
      await repository.createBinding({
        row,
        actor: grantLedgerActor(actor),
        source,
      });
    } catch (error) {
      AuthzGrantGuardsService.rethrowKnownWriteFailure(error, {
        scopeType: where.type,
        scopeId: where.id,
      });
    }

    await this.options.epoch.bump({ organizationId });

    return { bindingId: row.bindingId };
  }

  /** UPDATE the row's role — visible on the next check. */
  async update({ actor, bindingId, organizationId, role }: AuthzUpdateGrantInput): Promise<void> {
    const { repository } = this.options;
    await this.guards.assertBindingInOrganization({ bindingId, organizationId });
    await this.guards.assertRoleUsable({ role, organizationId });
    try {
      await repository.updateBindingRole({
        bindingId,
        organizationId,
        role: "customRoleId" in role ? "CUSTOM" : role.builtin,
        customRoleId: "customRoleId" in role ? role.customRoleId : null,
        actor: grantLedgerActor(actor),
      });
    } catch (error) {
      // A role change can collide with a sibling binding the principal
      // already holds at the same scope - same knowable failure as attach.
      AuthzGrantGuardsService.rethrowKnownWriteFailure(error, { bindingId });
    }

    await this.options.epoch.bump({ organizationId });
  }

  /**
   * The REDUCE verb (ADR-092 §3): atomically replace a broad grant with a
   * narrower one — never a second binding fighting the first. The
   * repository runs the delete and the create as one transaction.
   */
  async replace({
    actor,
    who,
    from,
    to,
    role,
    expiresAtMs,
  }: AuthzReplaceGrantRequest): Promise<{ bindingId: string }> {
    if (from.type === "resource" || to.type === "resource") {
      throw new GrantValidationError(RESOURCE_SCOPE_REJECTION);
    }

    // Before the source is revoked: an expired replacement would be a removal shaped as an edit.
    AuthzGrantGuardsService.assertExpiryInFuture({
      expiresAtMs,
      nowMs: this.nowMs(),
      meta: { scopeType: to.type, scopeId: to.id },
    });

    const organizationId = scopeOrganizationId(from);
    if (scopeOrganizationId(to) !== organizationId) {
      throw new GrantValidationError("replace() must stay within one organization");
    }

    const { repository } = this.options;
    await this.guards.assertScopeBelongsToOrganization({ where: to, organizationId });
    await this.guards.assertRoleUsable({ role, organizationId });
    const row = grantWriteRow({
      bindingId: this.options.newBindingId(),
      principal: this.principalWhere(who),
      role,
      where: to,
      organizationId,
      expiresAtMs,
    });
    try {
      await repository.replaceBinding({
        deleteWhere: {
          organizationId,
          scopeType: SCOPE_TYPE_FOR_REF[from.type],
          scopeId: from.id,
          principal: this.principalWhere(who),
        },
        create: row,
        actor: grantLedgerActor(actor),
      });
    } catch (error) {
      AuthzGrantGuardsService.rethrowKnownWriteFailure(error, {
        scopeType: to.type,
        scopeId: to.id,
      });
    }

    await this.options.epoch.bump({ organizationId });

    return { bindingId: row.bindingId };
  }

  async attachBindings({
    caller,
    ...args
  }: AuthzAttachBindingsInput): Promise<AuthzAttachBindingsOutput> {
    const nowMs = this.nowMs();
    for (const binding of args.bindings) {
      AuthzGrantGuardsService.assertExpiryInFuture({
        expiresAtMs: binding.expiresAtMs,
        nowMs,
        meta: { scopeType: binding.scopeType, scopeId: binding.scopeId },
      });
    }
    await this.bindingWriter.assertBindingsWithinCaller({
      organizationId: args.organizationId,
      caller,
      bindings: args.bindings.map((binding) => ({
        ...binding,
        isForPerson: "userId" in binding.principal,
      })),
    });
    await this.bindingWriter.assertNoBillingOnlyPrincipal({
      organizationId: args.organizationId,
      userIds: args.bindings.flatMap(({ principal }) =>
        "userId" in principal ? [principal.userId] : [],
      ),
    });
    return this.options.ledger.attachBindings(args);
  }

  async changeBindingRole({ caller, ...args }: AuthzChangeBindingRoleInput): Promise<void> {
    await this.bindingWriter.assertRoleChangeWithinCaller({ ...args, caller });
    return this.options.ledger.changeBindingRole(args);
  }

  private nowMs(): number {
    return nowInstant().epochMilliseconds;
  }

  private principalWhere(who: GrantPrincipal): BindingPrincipalWhere {
    switch (who.type) {
      case "user":
        return { userId: who.id };
      case "group":
        return { groupId: who.id };
      case "apiKey":
        return { apiKeyId: who.id };
      default: {
        const unreachable: never = who;

        throw new Error(`unhandled grant principal: ${JSON.stringify(unreachable)}`);
      }
    }
  }
}
