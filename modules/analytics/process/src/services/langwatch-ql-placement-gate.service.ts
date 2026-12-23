import {
  LangWatchQLNotProvisionedError,
  LangWatchQLUnavailableError,
} from "@langwatch/analytics-contract";
import { HandledError } from "@langwatch/handled-error";
import { createLogger } from "@langwatch/observability";

import {
  LWQL_ACCESS_MODEL_ANSWER_TTL_MS,
  LWQL_REFRESHED_ANSWER_TTL_MS,
  type LangWatchQLAccessModelAnswer,
  type LangWatchQLAccessModelAnswerRepository,
} from "../repositories/langwatch-ql-access-model-answer.repository.ts";
import type { LwqlKeyMapConflictRepository } from "../repositories/langwatch-ql-key-map-conflict.repository.ts";
import type {
  LangWatchQLPlacement,
  LangWatchQLPlacementRepository,
} from "../repositories/langwatch-ql-placement.repository.ts";
import type { LwqlAccessModelOwner } from "../rules/langwatch-ql-config-store.rules.ts";
import { isPassingReadFailure } from "../rules/lwql-passing-failure.rules.ts";
import type { LwqlKeyMapModeResult } from "../rules/lwql-private-key-map-mode.rules.ts";

const logger = createLogger("langwatch:analytics:lwql:placement-gate");

/** Message B (ADR-200): names no URL, login, hash or other organisation. */
const KEY_MAP_CONFLICT_MESSAGE =
  "LangWatchQL cannot answer: this organisation's key map on its own ClickHouse holds a " +
  "project of another organisation. Contact LangWatch support.";

/** An unreadable mode names no variable, URL or other organisation. */
const KEY_MAP_MODE_UNREADABLE_MESSAGE =
  "LangWatchQL cannot answer: this organisation's key map mode is not readable. " +
  "Contact LangWatch support.";

/** The gate cannot decide, and config lacks the answer: the refusal's own default words. */
const UNDECIDED_MESSAGE = "The LangWatchQL analytics SQL API is not available on this deployment.";

/** A read the gate needs failed in a way a retry can clear. */
const UNDECIDED_RIGHT_NOW_MESSAGE =
  "LangWatchQL could not check where this organisation's data is right now. Try again shortly.";

/** Whether config names a server to hold the access model, and the probe the worker asks it. */
type LangWatchQLAccessModelProbe = Readonly<{
  configured: boolean;
  /** Null where the process holds no system credential to read `system.*` with. */
  probeOwner: (() => Promise<LwqlAccessModelOwner>) | null;
}>;

/** The server LangWatchQL queries, by origin; unconfigured where it has none. */
export type LangWatchQLPlacementTarget = Readonly<
  { configured: true; origin: string } | { configured: false }
>;

type LangWatchQLPlacementGateDeps = Readonly<{
  placement: Pick<LangWatchQLPlacementRepository, "placementOf">;
  target: LangWatchQLPlacementTarget;
  accessModel: LangWatchQLAccessModelProbe;
  /** Asks a private server, as its own reader login, whether its access model is in place. */
  privateAccessModel: LangWatchQLPrivateAccessModelProbe;
  answers: LangWatchQLAccessModelAnswerRepository;
  /** Organisations whose pushed key map holds another organisation's project. */
  conflicts: Pick<LwqlKeyMapConflictRepository, "findMarkedOrganizationIds">;
  keyMapModeOf(input: { organizationId: string }): LwqlKeyMapModeResult;
}>;

/** The private servers' probe: one organisation's server, reached through its own route. */
type LangWatchQLPrivateAccessModelProbe = Readonly<{
  probe(input: {
    projectIds: readonly string[];
    organizationId: string;
  }): Promise<LangWatchQLAccessModelAnswer>;
}>;

/** Where a run's projects are: one shared server, or one organisation's own, by origin. */
type LangWatchQLPlacedOn = Readonly<
  { kind: "shared"; origin: string } | { kind: "private"; origin: string; organizationId: string }
>;

function ownerAnswer(owner: LwqlAccessModelOwner): LangWatchQLAccessModelAnswer {
  return owner === "none" ? "not_provisioned" : "provisioned";
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * The one placement gate every LangWatchQL run passes before any SQL (ADR-200): it answers only
 * where each project's rows and the provisioned access model are on the same server, and fails
 * closed. A private server is probed as its own reader login. Spec: specs/lwql/isolation.feature.
 */
export class LangWatchQLPlacementGateService {
  private constructor(private readonly deps: LangWatchQLPlacementGateDeps) {}

  static create(deps: LangWatchQLPlacementGateDeps): LangWatchQLPlacementGateService {
    return new LangWatchQLPlacementGateService(deps);
  }

  /** Refuses `lwql_not_provisioned` where it cannot answer, `lwql_unavailable` where undecided. */
  async admit({ projectIds }: { projectIds: readonly string[] }): Promise<void> {
    const target = this.deps.target;
    if (!target.configured) {
      throw this.#undecided({
        projectIds,
        error: new Error("No LangWatchQL server is configured"),
        retryable: false,
      });
    }
    const placements = await this.#decide({
      projectIds,
      read: () =>
        Promise.all(projectIds.map((tenantId) => this.deps.placement.placementOf({ tenantId }))),
    });
    const placedOn = this.#placedOn({ projectIds, placements, shared: target.origin });
    if (placedOn === null) {
      logger.warn({ projectIds }, "LangWatchQL refused: the data is not on one LangWatchQL server");
      throw new LangWatchQLNotProvisionedError();
    }
    await this.#refuseConflict({ projectIds, placedOn });
    const answer = await this.#accessModelAnswer({ projectIds, placedOn });
    if (answer === null) {
      logger.warn(
        { projectIds },
        "LangWatchQL refused: not provisioned yet, as no worker has stored whether an access model is provisioned",
      );
      throw new LangWatchQLNotProvisionedError();
    }
    if (answer === "not_provisioned") {
      logger.warn({ projectIds }, "LangWatchQL refused: no access model is provisioned");
      throw new LangWatchQLNotProvisionedError();
    }
  }

  /**
   * The one server every project's rows are on, or null where they are on several or the shared
   * ones are not the LangWatchQL server. An unresolvable placement is undecided, never shared.
   */
  #placedOn({
    projectIds,
    placements,
    shared,
  }: {
    projectIds: readonly string[];
    placements: readonly LangWatchQLPlacement[];
    shared: string;
  }): LangWatchQLPlacedOn | null {
    if (placements.some((each) => each.recordedPrivate && !each.routedPrivately)) {
      const error = new Error("An organisation recorded private has no route in this process");
      throw this.#undecided({ projectIds, error, retryable: false });
    }
    if (placements.length === 0) return { kind: "shared", origin: shared };
    const origins = [...new Set(placements.map((each) => each.origin))];
    if (origins.includes(null)) {
      const error = new Error("A project's server has no origin");
      throw this.#undecided({ projectIds, error, retryable: false });
    }
    const [origin] = origins;
    if (origin === undefined || origin === null || origins.length !== 1) return null;
    const isPrivate = placements.every((each) => each.routedPrivately);
    const isShared = placements.every((each) => !each.routedPrivately);
    if (isShared && origin === shared) return { kind: "shared", origin };
    if (!isPrivate) return null;
    // Two organisations at one origin may hold different databases: never one server's answer.
    const organizations = [...new Set(placements.map((each) => each.organizationId))];
    const [organizationId] = organizations;
    if (organizationId === undefined || organizationId === null || organizations.length !== 1) {
      return null;
    }
    return { kind: "private", origin, organizationId };
  }

  /** A pushed organisation with a conflict marker is refused; an unreadable marker refuses too. */
  async #refuseConflict({
    projectIds,
    placedOn,
  }: {
    projectIds: readonly string[];
    placedOn: LangWatchQLPlacedOn;
  }): Promise<void> {
    if (placedOn.kind !== "private") return;
    const { organizationId } = placedOn;
    const mode = this.deps.keyMapModeOf({ organizationId });
    if (mode.kind === "refused") {
      logger.warn({ organizationId }, "LangWatchQL refused: the key map mode is unreadable");
      throw new LangWatchQLUnavailableError({ message: KEY_MAP_MODE_UNREADABLE_MESSAGE });
    }
    if (mode.mode !== "pushed") return;
    const marked = await this.#decide({
      projectIds,
      read: () => this.deps.conflicts.findMarkedOrganizationIds(),
    });
    if (!marked.includes(organizationId)) return;
    logger.warn({ organizationId }, "LangWatchQL refused: the key map holds another organisation");
    throw new LangWatchQLUnavailableError({ message: KEY_MAP_CONFLICT_MESSAGE });
  }

  /**
   * The worker's probe, stored for every gate in the fleet; nothing where config names no
   * server or the process cannot probe. A failed probe or store throws to the caller.
   */
  async refreshAccessModelAnswer(): Promise<void> {
    const { target, accessModel, answers } = this.deps;
    if (!target.configured || !accessModel.configured || accessModel.probeOwner === null) return;
    const owner = await accessModel.probeOwner();
    await answers.recordAnswer({
      origin: target.origin,
      answer: owner === "none" ? "not_provisioned" : "provisioned",
      ttlMs: LWQL_REFRESHED_ANSWER_TTL_MS,
    });
  }

  /**
   * Config decides where it can; otherwise the stored answer, probing once it has expired. A
   * process with no system credential never probes the shared server: null until a worker stores.
   */
  async #accessModelAnswer({
    projectIds,
    placedOn,
  }: {
    projectIds: readonly string[];
    placedOn: LangWatchQLPlacedOn;
  }): Promise<LangWatchQLAccessModelAnswer | null> {
    // A private answer is the organisation's own: never the shared server's, nor another
    // organisation's on the same origin, whose reader and database are not this one's.
    // The mode is in the key, so a switch between modes probes afresh rather than reusing the
    // other mode's answer.
    const origin =
      placedOn.kind === "private"
        ? `private:${placedOn.origin}:${placedOn.organizationId}:${this.#modeNameOf(placedOn.organizationId)}`
        : placedOn.origin;
    const { accessModel } = this.deps;
    if (placedOn.kind === "shared" && !accessModel.configured) return "not_provisioned";
    const held = await this.#decide({
      projectIds,
      read: () => this.deps.answers.findAnswer({ origin }),
    });
    if (held !== null) return held;
    // With no system credential (ADR-272) the shared answer is the worker's alone to store.
    const probe = this.#probeOf({ projectIds, placedOn });
    if (probe === null) return null;
    const answer = await this.#decide({ projectIds, read: probe });
    await this.#decide({
      projectIds,
      read: () =>
        this.deps.answers.recordAnswer({ origin, answer, ttlMs: LWQL_ACCESS_MODEL_ANSWER_TTL_MS }),
    });
    return answer;
  }

  /** The private server's own probe, or the shared one's; null with no system credential. */
  #probeOf({
    projectIds,
    placedOn,
  }: {
    projectIds: readonly string[];
    placedOn: LangWatchQLPlacedOn;
  }): (() => Promise<LangWatchQLAccessModelAnswer>) | null {
    if (placedOn.kind === "private") {
      const { organizationId } = placedOn;
      return () => this.deps.privateAccessModel.probe({ projectIds, organizationId });
    }
    const { probeOwner } = this.deps.accessModel;
    if (probeOwner === null) return null;
    return async () => ownerAnswer(await probeOwner());
  }

  #modeNameOf(organizationId: string): string {
    const mode = this.deps.keyMapModeOf({ organizationId });
    return mode.kind === "mode" ? mode.mode : "unreadable";
  }

  /** A read the gate cannot complete refuses: never a fallback to the shared server. */
  async #decide<T>({
    projectIds,
    read,
  }: {
    projectIds: readonly string[];
    read: () => Promise<T>;
  }): Promise<T> {
    try {
      return await read();
    } catch (error) {
      throw this.#undecided({ projectIds, error, retryable: isPassingReadFailure(error) });
    }
  }

  /** Retryable where a read failed and may answer next time; not where config lacks the answer. */
  #undecided({
    projectIds,
    error,
    retryable,
  }: {
    projectIds: readonly string[];
    error: unknown;
    retryable: boolean;
  }): LangWatchQLUnavailableError {
    logger.error({ projectIds, error }, "LangWatchQL refused: the placement gate cannot decide");
    const message = messageForUndecided({ error, retryable });
    return new LangWatchQLUnavailableError({ message, reasons: [toError(error)], retryable });
  }
}

/** An unavailable refusal from below keeps its own words; otherwise the cause picks the message. */
function messageForUndecided({ error, retryable }: { error: unknown; retryable: boolean }): string {
  const isUnavailable = HandledError.isHandled(error) && error.code === "lwql_unavailable";
  if (isUnavailable) return error.message;
  return retryable ? UNDECIDED_RIGHT_NOW_MESSAGE : UNDECIDED_MESSAGE;
}
