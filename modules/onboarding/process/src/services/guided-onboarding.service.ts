import { createLogger } from "@langwatch/observability";
/**
 * Guided onboarding state, owned by `modules/organization`
 * (`Organization.signupData.guidedOnboarding`) and reached only through
 * `OrganizationApi`. A path outside the five the product knows is refused.
 * @see specs/features/onboarding/guided-onboarding-variant.feature
 */
import {
  GUIDED_PATHS,
  GuidedOnboardingPathUnknownError,
  guidedOnboardingRecordedEventNameSchema,
  guidedOnboardingRecordedStateSchema,
  isGuidedPath,
  type GuidedOnboardingRecord,
  type GuidedOnboardingRecordedEventData,
  type GuidedOnboardingRecordedEventName,
  type GuidedOnboardingState,
  type GuidedPath,
  type LangyStart,
} from "@langwatch/onboarding-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { nowInstant } from "@langwatch/time";

import { definedGuidedPayload } from "../rules/guided-onboarding-record.rules.ts";

const logger = createLogger("langwatch:onboarding:guided");

/** Tells the lifecycle pipeline about a write a peer hears of. */
export type GuidedOnboardingAnnouncer = (
  input: Omit<GuidedOnboardingRecordedEventData, "tenantId" | "occurredAt">,
) => Promise<void>;

/** Every guided write: the steps a peer hears of, and the two that are only bookkeeping. */
type GuidedOnboardingEvent =
  | GuidedOnboardingRecordedEventName
  | "conversation_attached"
  | "provider_prompt_dismissed"
  | "virtual_key_minted";

type TourStatus = "completed" | "skipped" | "replayed";

interface GuidedOnboardingActor {
  readonly organizationId: string;
  /** Absent when the write came through a project credential with no user. */
  readonly userId: string | undefined;
}

/**
 * Whether this person is offered the `models` path. While it is off the path is unknown here as
 * it is to a pod from before it existed, so no progress is written that such a pod would drop.
 */
type ModelsPathOffer = (input: {
  organizationId: string;
  userId: string | undefined;
}) => Promise<boolean>;

const PATHS_WITHOUT_MODELS = GUIDED_PATHS.filter((path) => path !== "models");

function hasModelsPath(state: GuidedOnboardingState): boolean {
  return [...state.paths, ...state.donePaths, state.currentPath].includes("models");
}

function withoutModelsPath(state: GuidedOnboardingState): GuidedOnboardingState {
  return {
    ...state,
    paths: state.paths.filter((path) => path !== "models"),
    donePaths: state.donePaths.filter((path) => path !== "models"),
    currentPath: state.currentPath === "models" ? undefined : state.currentPath,
  };
}

function assertGuidedPath(path: string): GuidedPath {
  if (!isGuidedPath(path)) throw new GuidedOnboardingPathUnknownError(path);
  return path;
}

function assertGuidedPaths(paths: readonly string[]): GuidedPath[] {
  const unique: GuidedPath[] = [];
  for (const path of paths) {
    const known = assertGuidedPath(path);
    if (!unique.includes(known)) unique.push(known);
  }
  return unique;
}

export class GuidedOnboardingService {
  private readonly organizations: OrganizationApi;
  private readonly announce: GuidedOnboardingAnnouncer;
  private readonly isModelsPathOffered: ModelsPathOffer;
  private readonly now: () => string;

  private constructor(options: {
    organizations: OrganizationApi;
    announce: GuidedOnboardingAnnouncer;
    isModelsPathOffered: ModelsPathOffer;
    now: () => string;
  }) {
    this.organizations = options.organizations;
    this.announce = options.announce;
    this.isModelsPathOffered = options.isModelsPathOffered;
    this.now = options.now;
  }

  static create(options: {
    organizations: OrganizationApi;
    announce: GuidedOnboardingAnnouncer;
    isModelsPathOffered: ModelsPathOffer;
    now?: () => string;
  }): GuidedOnboardingService {
    return new GuidedOnboardingService({
      ...options,
      now: options.now ?? (() => nowInstant().toString()),
    });
  }

  async getState(actor: {
    organizationId: string;
    userId?: string | undefined;
  }): Promise<GuidedOnboardingState> {
    const { state } = await this.record(actor.organizationId);
    return this.readable({ ...actor, state });
  }

  /**
   * The state with the variant the organization was assigned at sign-up,
   * null for one that predates the experiment. The Home offer shows only
   * in the guided variant.
   */
  async getStateWithVariant(actor: {
    organizationId: string;
    userId?: string | undefined;
  }): Promise<GuidedOnboardingState & { variant: GuidedOnboardingRecord["variant"] }> {
    const record = await this.record(actor.organizationId);
    const state = await this.readable({ ...actor, state: record.state });
    return { ...state, variant: record.variant };
  }

  /** The picks from the value screen, in order. The first one starts now. */
  async recordPaths(
    actor: GuidedOnboardingActor,
    { paths }: { paths: readonly string[] },
  ): Promise<GuidedOnboardingState> {
    const picked = assertGuidedPaths(paths);
    await this.assertPathsOffered(actor, picked);
    return this.write(actor, {
      event: "paths_selected",
      payload: { paths: picked, primaryPath: picked[0] },
      mutate: (state) => ({ ...state, paths: picked, currentPath: picked[0] ?? state.currentPath }),
    });
  }

  async recordProvider(
    actor: GuidedOnboardingActor,
    { provider, model }: { provider: string; model: string },
  ): Promise<GuidedOnboardingState> {
    return this.write(actor, {
      event: "provider_connected",
      payload: { provider, model },
      mutate: (state) => ({ ...state, provider, providerModel: model }),
    });
  }

  /**
   * "Skip anyway" on the provider screen skips the provider step only: the tour
   * needs no model, so the landing still runs it and Langy asks for a model after.
   */
  async recordProviderSkipped(actor: GuidedOnboardingActor): Promise<GuidedOnboardingState> {
    return this.write(actor, {
      event: "provider_skipped",
      payload: {},
      mutate: (state) => ({ ...state, providerSkippedAt: this.now() }),
    });
  }

  /** "Later" on Langy's model prompt: the landing stops prompting and opening the panel. */
  async recordProviderPromptDismissed(
    actor: GuidedOnboardingActor,
  ): Promise<GuidedOnboardingState> {
    return this.write(actor, {
      event: "provider_prompt_dismissed",
      payload: {},
      mutate: (state) => ({ ...state, providerPromptDismissedAt: this.now() }),
    });
  }

  async recordTour(
    actor: GuidedOnboardingActor,
    { status }: { status: TourStatus },
  ): Promise<GuidedOnboardingState> {
    const at = this.now();
    if (status === "completed") {
      return this.write(actor, {
        event: "tour_completed",
        payload: {},
        mutate: (state) => ({ ...state, tourCompletedAt: at }),
      });
    }
    if (status === "skipped") {
      return this.write(actor, {
        event: "tour_skipped",
        payload: {},
        mutate: (state) => ({ ...state, tourSkippedAt: at }),
      });
    }
    return this.write(actor, {
      event: "tour_replayed",
      payload: {},
      mutate: (state) => ({ ...state, tourReplays: (state.tourReplays ?? 0) + 1 }),
    });
  }

  /**
   * Makes `path` the one being guided. A path the user never picked (the Home
   * offer lets a new user wander into any space) is appended to the picks.
   */
  async beginPath(
    actor: GuidedOnboardingActor,
    { path }: { path: string },
  ): Promise<GuidedOnboardingState> {
    const known = assertGuidedPath(path);
    await this.assertPathsOffered(actor, [known]);
    return this.write(actor, {
      event: "path_begun",
      payload: { path: known },
      mutate: (state) => ({
        ...state,
        paths: state.paths.includes(known) ? state.paths : [...state.paths, known],
        currentPath: known,
      }),
    });
  }

  /**
   * Marks `path` done. Idempotent: a second completion changes nothing and
   * tracks nothing, so a retried CLI call cannot fire an analytics event twice.
   */
  async completePath(
    actor: GuidedOnboardingActor,
    { path }: { path: string },
  ): Promise<GuidedOnboardingState> {
    const known = assertGuidedPath(path);
    await this.assertPathsOffered(actor, [known]);
    const current = await this.getState(actor);
    if (current.donePaths.includes(known)) return current;
    return this.write(actor, {
      event: "path_completed",
      payload: { path: known },
      mutate: (state) => ({
        ...state,
        donePaths: [...state.donePaths, known],
        currentPath: state.currentPath === known ? undefined : state.currentPath,
      }),
    });
  }

  /**
   * The start picked on Langy's governance opener. A second pick replaces the first, so the
   * trait follows the latest answer; "call" is the choice, never a booking. Repeating the
   * current start changes and announces nothing, so a retried CLI call cannot count twice.
   */
  async recordLangyStart(
    actor: GuidedOnboardingActor,
    { start }: { start: LangyStart },
  ): Promise<GuidedOnboardingState> {
    const current = await this.getState(actor);
    if (current.langyStart === start) return current;
    return this.write(actor, {
      event: "start_chosen",
      payload: { start },
      mutate: (state) => ({ ...state, langyStart: start }),
    });
  }

  async attachConversation(
    actor: GuidedOnboardingActor,
    { conversationId }: { conversationId: string },
  ): Promise<GuidedOnboardingState> {
    return this.write(actor, {
      event: "conversation_attached",
      payload: { conversationId },
      mutate: (state) => ({ ...state, conversationId }),
    });
  }

  /**
   * Records the virtual key the gateway tour minted: its name, its display
   * prefix and the one-time reveal id that serves its secret to the Langy
   * card. A replay that mints another key replaces the earlier one.
   */
  async recordVirtualKeyReveal(
    actor: GuidedOnboardingActor,
    { name, preview, revealId }: { name: string; preview: string; revealId: string },
  ): Promise<GuidedOnboardingState> {
    return this.write(actor, {
      event: "virtual_key_minted",
      payload: { name },
      mutate: (state) => ({
        ...state,
        virtualKeyName: name,
        virtualKeyPreview: preview,
        virtualKeyRevealId: revealId,
      }),
    });
  }

  /** Refuses `models` as any unknown path is refused, at every door, while it is not offered. */
  private async assertPathsOffered(
    actor: GuidedOnboardingActor,
    paths: readonly GuidedPath[],
  ): Promise<void> {
    if (!paths.includes("models") || (await this.isModelsPathOffered(actor))) return;
    throw new GuidedOnboardingPathUnknownError("models", { knownPaths: PATHS_WITHOUT_MODELS });
  }

  /** The state as it is answered: a stored `models` is left out while it is not offered. */
  private async readable({
    organizationId,
    userId,
    state,
  }: {
    organizationId: string;
    userId?: string | undefined;
    state: GuidedOnboardingState;
  }): Promise<GuidedOnboardingState> {
    if (!hasModelsPath(state)) return state;
    if (await this.isModelsPathOffered({ organizationId, userId })) return state;
    return withoutModelsPath(state);
  }

  private record(organizationId: string): Promise<GuidedOnboardingRecord> {
    return this.organizations.readGuidedOnboardingState({ organizationId });
  }

  private async write(
    { organizationId, userId }: GuidedOnboardingActor,
    {
      event,
      payload,
      mutate,
    }: {
      event: GuidedOnboardingEvent;
      payload: Record<string, string | string[] | number | undefined>;
      mutate: (state: GuidedOnboardingState) => GuidedOnboardingState;
    },
  ): Promise<GuidedOnboardingState> {
    const previous = await this.record(organizationId);
    // The stored picks are kept whole: turning the offer off for a while must not erase one.
    const next = mutate(previous.state);
    await this.organizations.writeGuidedOnboardingState({
      organizationId,
      record: { state: next, variant: previous.variant },
    });
    const isModelsHidden =
      (hasModelsPath(next) || hasModelsPath(previous.state)) &&
      !(await this.isModelsPathOffered({ organizationId, userId }));
    const shown = isModelsHidden ? withoutModelsPath : (full: GuidedOnboardingState) => full;
    const state = shown(next);
    await this.publish({
      organizationId,
      userId,
      event,
      payload,
      state,
      previousPaths: shown(previous.state).paths,
    });
    return state;
  }

  /**
   * Never fails the write. A write through a project credential has no user, so the
   * organization's admin stands in, the same person the other onboarding milestones
   * are tracked against; an organization without one announces nothing.
   */
  private async publish({
    organizationId,
    userId,
    event,
    payload,
    state,
    previousPaths,
  }: {
    organizationId: string;
    userId: string | undefined;
    event: GuidedOnboardingEvent;
    payload: Record<string, string | string[] | number | undefined>;
    state: GuidedOnboardingState;
    previousPaths: GuidedPath[];
  }): Promise<void> {
    const signalled = guidedOnboardingRecordedEventNameSchema.safeParse(event);
    if (!signalled.success) return;
    const attributed = userId ?? (await this.findAdminUserIds(organizationId))[0];
    if (!attributed) return;
    await this.announce({
      organizationId,
      userId: attributed,
      event: signalled.data,
      payload: definedGuidedPayload(payload),
      previousPaths,
      state: guidedOnboardingRecordedStateSchema.parse(state),
    }).catch((error: unknown) =>
      logger.error({ error, organizationId, event }, "guided onboarding signal not announced"),
    );
  }

  private async findAdminUserIds(organizationId: string): Promise<string[]> {
    try {
      const administrators = await this.organizations.findAdministrators({ organizationId });
      return administrators.map((administrator) => administrator.userId);
    } catch (error) {
      logger.warn({ error, organizationId }, "guided onboarding event found no admin to attribute");
      return [];
    }
  }
}
