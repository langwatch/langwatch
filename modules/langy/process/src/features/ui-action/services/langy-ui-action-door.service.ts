import { createHash } from "node:crypto";

import { ConfirmationRequiredError } from "@langwatch/api";
import { ApiKeyPermissionDeniedError } from "@langwatch/api-key-contract";
import type { RestConfirmationGate } from "@langwatch/api/rest";
import type { AuthzPermission, RestResolvedProjectCredential } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  LangyApiRequestInvalidError,
  LangyConversationNotFoundError,
  langyUiActionDispatchBodySchema,
  type LangyUiActionDispatched,
  type LangyUiActionDispatchInput,
  type LangyUiActionsListed,
  type LangyUiActionsListInput,
  LangyUiMemberDeniedError,
} from "@langwatch/langy-contract";
import { z } from "zod";

import { unboundRefusalMessage } from "../../../rules/langy-delete-confirmation.rules.ts";
import type { LangyRestCallerService } from "../../../services/langy-rest-caller.service.ts";
import type {
  LangyUiActionCatalogService,
  LangyUiActionConfirmation,
} from "./langy-ui-action-catalog.service.ts";
import type { LangyUiActionReleaseService } from "./langy-ui-action-release.service.ts";
import type { LangyUiActionService } from "./langy-ui-action.service.ts";

type LangyUiActionDoorDependencies = {
  callers: Pick<LangyRestCallerService, "getCaller">;
  catalog: LangyUiActionCatalogService;
  releases: Pick<LangyUiActionReleaseService, "findClosed">;
  authz: Pick<AuthzApi, "hasApiKeyPermission" | "can">;
  actions: Pick<LangyUiActionService, "dispatch">;
  confirmations: RestConfirmationGate;
};

/** Everything one dispatch carries but its kind and payload. */
type DispatchTarget = Omit<
  Parameters<LangyUiActionService["dispatch"]>[0],
  "kind" | "payload" | "conversationId"
> & { conversationId: string };

/** A page that can start says what the start costs; any other answer is the caller's own. */
const readyQuoteSchema = z.object({
  status: z.literal("ready"),
  /** Names exactly what would run, so a yes to it covers nothing else. */
  key: z.string().min(1),
  name: z.string(),
  cost: z.string(),
});

/** What the click is kept under: what would run and every word the card says of it. */
function cardIdOf({ key, name, cost }: { key: string; name: string; cost: string }): string {
  return createHash("sha256")
    .update(JSON.stringify([key, name, cost]))
    .digest("hex");
}

/** A body that is not JSON reads as nothing, and nothing fails the dispatch schema by name. */
function parseDispatchBody(raw: string) {
  let json: unknown = null;
  try {
    json = JSON.parse(raw);
  } catch {
    json = null;
  }
  const parsed = langyUiActionDispatchBodySchema.safeParse(json);
  if (!parsed.success) throw new LangyApiRequestInvalidError(parsed.error.issues);
  return parsed.data;
}

/**
 * The CLI's UI-action door: the rollout, the key's owner, then the action's own permission as the
 * key's ceiling, since the page runs under the person's full session. A team conversation's key
 * also stays within what the turn's member holds, in their own tab.
 */
export class LangyUiActionDoorService {
  static create(deps: LangyUiActionDoorDependencies): LangyUiActionDoorService {
    return new LangyUiActionDoorService(deps);
  }

  private constructor(private readonly deps: LangyUiActionDoorDependencies) {}

  async list(input: LangyUiActionsListInput): Promise<LangyUiActionsListed> {
    const caller = await this.deps.callers.getCaller({ ...input, surface: "ui_actions" });
    if (caller.dark) return { dark: true };
    const { projectId, userId } = caller;
    const flags = this.deps.catalog.listFlags();
    const closed = await this.deps.releases.findClosed({ flags, projectId, userId });
    return { dark: false, actions: this.deps.catalog.list({ closed }) };
  }

  /** Unknown kinds refuse before the ceiling, so the error names the real problem. */
  async dispatch(input: LangyUiActionDispatchInput): Promise<LangyUiActionDispatched> {
    const caller = await this.deps.callers.getCaller({
      actor: input.actor,
      projectId: input.projectId,
      surface: "ui_actions",
      credential: input.credential,
      onActingFor: input.onActingFor,
    });
    if (caller.dark) return { dark: true };
    const { teamTurn, userId } = caller;
    const { conversationId, kind, payload, experimentSlug } = parseDispatchBody(input.raw);
    // The key belongs to one conversation; any other is answered as one that does not exist.
    if (teamTurn && teamTurn.conversationId !== conversationId) {
      throw new LangyConversationNotFoundError(conversationId);
    }
    const { projectId } = caller;
    const flags = this.deps.catalog.listFlags({ kind });
    const closed = await this.deps.releases.findClosed({ flags, projectId, userId });
    const definition = this.deps.catalog.getOffered({ kind, closed });
    for (const permission of [definition.requiredPermission, ...(definition.alsoRequires ?? [])]) {
      await this.assertCeiling({
        credential: input.credential,
        permission,
        ...(teamTurn ? { memberId: userId } : {}),
      });
    }
    // The page reads dataset rows under the person's own access; the fallback asks for it here.
    // A legacy project key holds no permission of its own to ask, so it gets no rows.
    const canReadDatasets =
      definition.backend === "read" &&
      input.credential.type !== "legacyProjectKey" &&
      (await this.holds({ credential: input.credential, permission: "datasets:view" }));
    const target = {
      projectId,
      userId,
      ...(teamTurn ? { onlyTurnId: teamTurn.turnId } : {}),
      conversationId,
      canReadDatasets,
      ...(experimentSlug ? { experimentSlug } : {}),
    };
    // Without Redis no page can claim anything, exactly as the panel's own claim answers.
    const outcome = definition.confirms
      ? await this.dispatchConfirmed({
          credential: input.credential,
          kind,
          payload: payload ?? {},
          confirms: definition.confirms,
          target,
        })
      : await this.deps.actions.dispatch({ ...target, kind, payload: payload ?? {} });
    return { dark: false, outcome };
  }

  /** A team key is no person's, so the member it acts for must hold the permission too. */
  private async assertCeiling({
    credential,
    permission,
    memberId,
  }: {
    credential: RestResolvedProjectCredential;
    permission: AuthzPermission;
    memberId?: string;
  }): Promise<void> {
    if (!(await this.holds({ credential, permission }))) {
      throw new ApiKeyPermissionDeniedError(permission);
    }
    if (!memberId || credential.type === "legacyProjectKey") return;
    const { project } = credential;
    if (!(await this.canPerson({ userId: memberId, project, permission }))) {
      throw new LangyUiMemberDeniedError(permission);
    }
  }

  private async canPerson({
    userId,
    project,
    permission,
  }: {
    userId: string;
    project: Readonly<{ id: string; teamId: string; organizationId: string }>;
    permission: AuthzPermission;
  }): Promise<boolean> {
    return this.deps.authz.can({
      principal: { type: "user", id: userId },
      permission,
      scope: {
        type: "project",
        id: project.id,
        teamId: project.teamId,
        organizationId: project.organizationId,
      },
    });
  }

  /**
   * An action that spends, in two steps on the page: what it would cost, then its start. Between
   * them the member says yes, and the click is theirs for that quote alone.
   * @throws {ConfirmationRequiredError} until they did
   */
  private async dispatchConfirmed({
    credential,
    kind,
    payload,
    confirms,
    target,
  }: {
    credential: RestResolvedProjectCredential;
    kind: string;
    payload: unknown;
    confirms: LangyUiActionConfirmation;
    target: DispatchTarget;
  }): ReturnType<LangyUiActionService["dispatch"]> {
    const { quoteKind, startKind, resource, action } = confirms;
    if (credential.type !== "apiKey") {
      const message = unboundRefusalMessage(action);
      throw new ConfirmationRequiredError({ message, resource, action });
    }

    const quoted = await this.deps.actions.dispatch({ ...target, kind: quoteKind, payload });
    const quote = readyQuoteSchema.safeParse(quoted.result);
    if (!quote.success) return { ...quoted, kind };

    const { key, name, cost } = quote.data;
    await this.deps.confirmations.confirm({
      apiKeyId: credential.apiKeyId,
      ownerUserId: credential.userId,
      projectId: target.projectId,
      resource,
      action,
      targets: [{ id: cardIdOf({ key, name, cost }), name: async () => name, starts: { cost } }],
    });

    const started = await this.deps.actions.dispatch({
      ...target,
      kind: startKind,
      payload: { quoteKey: key },
    });
    return { ...started, kind };
  }

  /**
   * A legacy project key has no per-permission ceiling (it predates RBAC and carries full project
   * access by design); a scoped key must hold the action's permission.
   */
  private async holds({
    credential,
    permission,
  }: {
    credential: RestResolvedProjectCredential;
    permission: AuthzPermission;
  }): Promise<boolean> {
    if (credential.type === "legacyProjectKey") return true;
    const { project } = credential;
    return credential.type === "cliAccessToken"
      ? this.canPerson({ userId: credential.userId, project, permission })
      : this.deps.authz.hasApiKeyPermission({
          apiKeyId: credential.apiKeyId,
          userId: credential.userId,
          organizationId: credential.organizationId,
          scope: {
            type: "project",
            id: credential.project.id,
            teamId: credential.project.teamId,
          },
          permission,
        });
  }
}
