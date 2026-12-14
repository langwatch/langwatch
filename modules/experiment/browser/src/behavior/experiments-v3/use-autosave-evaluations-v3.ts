import { type UiAnalytics, useUiAnalytics } from "@langwatch/browser-host/analytics";
import {
  isHandledByGlobalHandler,
  isNotFoundError as isTrpcNotFound,
  showErrorToast,
} from "@langwatch/browser-host/errors";
import { shouldRetryQuery } from "@langwatch/browser-host/query-retry";
import { toaster } from "@langwatch/browser-host/toaster";
import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { useRouter } from "@langwatch/browser-host/use-router";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { AUTOSAVE_OUT_OF_DATE_REASON } from "../../model/experiments-v3/constants.ts";
import {
  createInitialState,
  type EvaluationsV3State,
  type EvaluationsV3Store,
} from "../../model/experiments-v3/types.ts";
import {
  extractPersistedState,
  type PersistedEvaluationsV3State,
} from "../../model/experiments-v3/types/persistence.ts";
import { isAccessRefusal } from "../../model/experiments-v3/workbench-access.ts";
import { captureException, toError } from "../../model/posthog-error-capture.ts";
import { experimentApi } from "../experiment-api.ts";
import { flushLeftDatasetChanges } from "./send-left-dataset-changes.ts";
import { useEvaluationsV3Store } from "./use-evaluations-v3-store.ts";
import {
  readWorkbenchAccess,
  useWorkbenchAccess,
  useWorkbenchAccessRefusal,
} from "./use-workbench-access.ts";

const AUTOSAVE_DEBOUNCE_MS = 1500; // Wait 1.5s after last change before saving

/** Everything the persisted projection reads, and nothing else. */
type PersistedProjectionSource = Pick<
  EvaluationsV3State,
  | "experimentId"
  | "experimentSlug"
  | "name"
  | "datasets"
  | "activeDatasetId"
  | "evaluators"
  | "targets"
  | "results"
> & { ui: Pick<EvaluationsV3State["ui"], "hiddenColumns" | "concurrency"> };

/**
 * The one persisted projection of the workbench.
 */
const buildPersistedState = ({
  experimentId,
  experimentSlug,
  name,
  datasets,
  activeDatasetId,
  evaluators,
  targets,
  results,
  ui,
}: PersistedProjectionSource): PersistedEvaluationsV3State =>
  extractPersistedState({
    experimentId,
    experimentSlug,
    name,
    datasets,
    activeDatasetId,
    evaluators,
    targets,
    results,
    pendingSavedChanges: {},
    ui: {
      selectedRows: new Set(),
      columnWidths: {},
      rowHeightMode: "compact",
      expandedCells: new Set(),
      hiddenColumns: ui.hiddenColumns,
      autosaveStatus: { evaluation: "idle", dataset: "idle" },
      concurrency: ui.concurrency,
      hasRunThisSession: false,
    },
  });

const stringifiedInitialState = JSON.stringify(buildPersistedState(createInitialState()));

/**
 * The persisted projection of the store as it is RIGHT NOW, read outside the render
 * cycle.
 */
const readPersistedSnapshot = (): string =>
  JSON.stringify(buildPersistedState(useEvaluationsV3Store.getState()));

/**
 * What one `saveNow` did, for a caller that must not answer before the write landed.
 */
export type AutosaveOutcome = "saved" | "unchanged" | "refused" | "failed";

/**
 * What a refusal leaves the save loop to do.
 */
type RefusalOutcome = AutosaveOutcome | "adopted";

/**
 * What a refusal says about the version the tab has to reload to, and who wrote it.
 */
function refusedSaveStaleness({
  meta,
  knownVersion,
}: {
  meta?: Record<string, unknown>;
  knownVersion?: number;
}): { serverVersion: number; actorLabel?: string; runId?: string } {
  const serverVersion =
    typeof meta?.currentVersion === "number" ? meta.currentVersion : (knownVersion ?? 0) + 1;
  const actorLabel = typeof meta?.actorLabel === "string" ? meta.actorLabel : undefined;
  const runId = typeof meta?.runId === "string" ? meta.runId : undefined;
  return { serverVersion, actorLabel, runId };
}

/** tRPC query keys like [["experiments", "getEvaluationsV3BySlug"], ...]. */
const isEvaluationsV3BySlugQuery = (query: { queryKey: readonly unknown[] }): boolean => {
  const [path] = query.queryKey;
  return Array.isArray(path) && path[0] === "experiments" && path[1] === "getEvaluationsV3BySlug";
};

/** The autosave status line when a plan limit refused the save. */
const AUTOSAVE_REFUSED_BY_PLAN_REASON = "Not saved: your plan's limit refused this save";

/** An unexpected autosave failure: logged, shown in the status and toasted. */
const reportUnexpectedSaveFailure = (error: unknown): void => {
  console.error("Failed to autosave evaluations v3:", error);
  useEvaluationsV3Store
    .getState()
    .setAutosaveStatus(
      "evaluation",
      "error",
      error instanceof Error ? error.message : "Unknown error",
    );
};

/**
 * What a refused autosave leaves behind. A stale-version refusal caused by a run
 * this page started is adopted (the page already holds that run's cells); any
 * other stale refusal stands autosave down; anything else is a failure.
 */
const handleAutosaveFailure = ({
  analytics,
  error,
  snapshot,
  projectId,
  visit,
}: {
  analytics: UiAnalytics;
  error: unknown;
  snapshot: string;
  projectId: string | undefined;
  visit: number;
}): RefusalOutcome => {
  const state = useEvaluationsV3Store.getState();
  if (isAccessRefusal(error)) {
    // The role, not the edit, is refused: every later save would be too. A Lite Member
    // refusal already opened licensing's modal with Request access, so the toast stays quiet.
    const refusal = useWorkbenchAccessRefusal.getState();
    if (refusal.visit !== visit) return "failed";
    state.setAutosaveStatus("evaluation", "idle");
    refusal.markRefused({ visit });
    showErrorToast({ error, fallbackTitle: "Couldn't save the experiment" });
    return "failed";
  }
  const handled = readHandledError(error);
  if (handled?.code === "experiment_stale_workbench_state") {
    const refusal = refusedSaveStaleness({
      meta: handled.meta,
      knownVersion: state.workbenchVersion,
    });
    if (refusal.runId && state.runsStartedHere?.includes(refusal.runId)) {
      state.setWorkbenchVersion(refusal.serverVersion);
      return "adopted";
    }
    state.setStaleWorkbench(refusal);
    state.setAutosaveStatus("evaluation", "error", AUTOSAVE_OUT_OF_DATE_REASON);
    return "refused";
  }
  // A plan limit already opened licensing's upgrade modal: no second toast.
  if (isHandledByGlobalHandler(error)) {
    state.setAutosaveStatus("evaluation", "error", AUTOSAVE_REFUSED_BY_PLAN_REASON);
    return "refused";
  }
  reportUnexpectedSaveFailure(error);
  toaster.create({ title: "Failed to autosave evaluation", type: "error" });
  // Identifiers, sizes and counts only: the state carries customer content.
  captureException({
    analytics,
    error: toError(error),
    options: {
      extra: {
        context: "Failed to autosave evaluations v3",
        projectId,
        experimentId: state.experimentId,
        workbenchVersion: state.workbenchVersion,
        stateByteSize: snapshot.length,
        datasetCount: state.datasets.length,
        targetCount: state.targets.length,
        evaluatorCount: state.evaluators.length,
      },
    },
  });
  return "failed";
};

/** A save refused or lost once another experiment is open: told, but nothing of it kept. */
const failedAfterLeaving = (): RefusalOutcome => {
  toaster.create({ title: "Failed to autosave the previous experiment", type: "error" });
  return "failed";
};

/** The server's acknowledgement of a save, taken into the store. */
const acceptSavedExperiment = ({
  saved,
  sentName,
}: {
  saved: { id: string; slug: string; version: number; name?: string | null };
  sentName: string;
}): void => {
  const store = useEvaluationsV3Store.getState();
  store.setExperimentId(saved.id);
  store.setExperimentSlug(saved.slug);
  store.setWorkbenchVersion(saved.version);
  // Our own save's broadcast can outrun this response; a staleness it raised
  // for a version this ack covers is not staleness.
  const staleNow = useEvaluationsV3Store.getState().staleWorkbench;
  if (staleNow && staleNow.serverVersion <= saved.version) store.setStaleWorkbench(undefined);
  if (saved.name && saved.name !== sentName) store.setName(saved.name);
};

/** A second stale refusal at the adopted version: a different writer is ahead, so stand down. */
const standDownAfterRetry = (error: unknown): AutosaveOutcome => {
  const store = useEvaluationsV3Store.getState();
  store.setStaleWorkbench(
    refusedSaveStaleness({
      meta: readHandledError(error)?.meta,
      knownVersion: store.workbenchVersion,
    }),
  );
  store.setAutosaveStatus("evaluation", "error", AUTOSAVE_OUT_OF_DATE_REASON);
  return "refused";
};

/** What a failed save comes to: its outcome, or one retry when a run's own write was adopted. */
const settleFailedSave = ({
  failure,
  open,
  isRetry,
  retry,
}: {
  failure: Parameters<typeof handleAutosaveFailure>[0];
  /** Whether the experiment the save was for is still the one in the store. */
  open: boolean;
  isRetry: boolean;
  retry: () => Promise<AutosaveOutcome>;
}): Promise<AutosaveOutcome> | AutosaveOutcome => {
  const outcome = open ? handleAutosaveFailure(failure) : failedAfterLeaving();
  if (outcome !== "adopted") return outcome;
  // Retried once only: looping would spin against whoever is actually ahead.
  return isRetry ? standDownAfterRetry(failure.error) : retry();
};

type SavedExperiment = { id: string; slug: string; version: number; name?: string | null };

/** An experiment's store as it was left, and how many loads the store had had by then. */
type PinnedStore = { store: EvaluationsV3Store; loads: number };

/** Loads taken into the store so far: an answer to a save pinned before a load is not for it. */
let storeLoads = 0;

/** The last save sent for an experiment and the version it was acknowledged at, if it was. */
type LastSent = { id: string; version: number; snapshot: string };

type SaveWorkbench = (input: {
  projectId: string;
  experimentId: string;
  expectedVersion: number | undefined;
  state: PersistedEvaluationsV3State;
}) => Promise<SavedExperiment>;

/** Whether a save's experiment is still the open one, and for a pinned save, not reloaded. */
const stillOpen = (sentFor: string, pinned: PinnedStore | undefined) => (): boolean =>
  useEvaluationsV3Store.getState().experimentId === sentFor &&
  (!pinned || pinned.loads === storeLoads);

/**
 * A lost save (network, 5xx) is not on the server: what it carried is still to be sent. A
 * refusal was already explained, and sending it again would only refuse and tell it twice.
 */
const forgetUnsent = ({
  lastSentRef,
  snapshot,
  previous,
  error,
}: {
  lastSentRef: { current: LastSent | null };
  snapshot: string;
  previous: LastSent | null;
  error: unknown;
}): void => {
  // Final: a role or plan refusal, or one a retry cannot change; a 5xx, 429 or 409 may clear.
  const refused =
    isAccessRefusal(error) || isHandledByGlobalHandler(error) || !shouldRetryQuery(0, error);
  if (!refused && lastSentRef.current?.snapshot === snapshot) lastSentRef.current = previous;
};

/**
 * One save of what the store holds now. Skipped with no experiment yet, refused
 * while out of date (saving would clobber the newer version), unchanged when the
 * server already has it. A run-caused stale refusal is adopted and retried once.
 */
const attemptSave = async ({
  analytics,
  projectId,
  save,
  lastSavedRef,
  lastSentRef,
  markSaved,
  isRetry,
  pinned,
}: {
  analytics: UiAnalytics;
  projectId: string | undefined;
  save: SaveWorkbench;
  lastSavedRef: { current: string | null };
  lastSentRef: { current: LastSent | null };
  markSaved: () => void;
  isRetry: boolean;
  /** The store as it was when its experiment was left: saved as it stands, for that one. */
  pinned?: PinnedStore;
}): Promise<AutosaveOutcome> => {
  const state = pinned?.store ?? useEvaluationsV3Store.getState();
  if (!projectId || !state.experimentId || !state.name) return "unchanged";
  const sentFor = state.experimentId;
  // The store may hold another experiment by the time the server answers.
  const isOpen = stillOpen(sentFor, pinned);
  // Read when the save starts, so a save queued behind a role refusal sends nothing.
  if (!readWorkbenchAccess().maySave) return "failed";
  if (state.staleWorkbench) return "refused";
  const { visit } = useWorkbenchAccessRefusal.getState();
  const persisted = buildPersistedState(state);
  const snapshot = JSON.stringify(persisted);
  const previous = lastSentRef.current?.id === sentFor ? lastSentRef.current : null;
  if (snapshot === lastSavedRef.current || (pinned && snapshot === previous?.snapshot)) {
    return "unchanged";
  }
  lastSentRef.current = { id: sentFor, version: previous?.version ?? 0, snapshot };

  if (isOpen()) state.setAutosaveStatus("evaluation", "saving");
  try {
    const saved = await save({
      projectId,
      experimentId: sentFor,
      // A save queued behind an earlier one of its experiment goes out at that one's version.
      expectedVersion: pinned
        ? Math.max(state.workbenchVersion ?? 0, previous?.version ?? 0) || undefined
        : state.workbenchVersion,
      state: persisted,
    });
    lastSentRef.current = { id: sentFor, version: saved.version, snapshot };
    // A save acknowledged after another experiment loaded says nothing about that one.
    if (isOpen()) {
      acceptSavedExperiment({ saved, sentName: state.name });
      lastSavedRef.current = snapshot;
      markSaved();
    }
    return "saved";
  } catch (error) {
    forgetUnsent({ lastSentRef, snapshot, previous, error });
    return settleFailedSave({
      failure: { analytics, error, snapshot, projectId, visit },
      open: isOpen(),
      isRetry,
      retry: () =>
        attemptSave({
          analytics,
          projectId,
          save,
          lastSavedRef,
          lastSentRef,
          markSaved,
          isRetry: true,
        }),
    });
  }
};

/** The list without its first `item`. */
const withoutFirst = (items: string[], item: string): string[] => {
  const at = items.indexOf(item);
  return at < 0 ? items : items.filter((_, index) => index !== at);
};

/** The experiments with a save queued or running, and how to count one until it settles. */
const useSavingIds = () => {
  const [savingIds, setSavingIds] = useState<string[]>([]);
  const holdSaving = useCallback((id: string | undefined): (() => void) => {
    if (!id) return () => undefined;
    setSavingIds((ids) => [...ids, id]);
    return () => setSavingIds((ids) => withoutFirst(ids, id));
  }, []);
  return { savingIds, holdSaving };
};

/** Cancel a pending timeout and forget it. */
const clearTimer = (ref: { current: ReturnType<typeof setTimeout> | null }): void => {
  if (ref.current) clearTimeout(ref.current);
  ref.current = null;
};

/**
 * The server's copy of an experiment, taken into the store. A different experiment
 * starts from a clean store, so nothing of the previous one is carried over; the
 * same experiment is laid over what the store holds.
 */
const loadExperimentIntoStore = (data: {
  id: string;
  slug: string;
  version: number;
  workbenchState?: unknown;
}): void => {
  storeLoads += 1;
  const store = useEvaluationsV3Store.getState();
  if (store.experimentId !== data.id) {
    store.reset();
    // loadState clears history only when there is a state to load.
    useEvaluationsV3Store.temporal.getState().clear();
  }
  store.setExperimentId(data.id);
  store.setExperimentSlug(data.slug);
  store.setWorkbenchVersion(data.version);
  store.setStaleWorkbench(undefined);
  if (data.workbenchState) store.loadState(data.workbenchState);
};

/**
 * Whether the debounced autosave should arm: never while loading or about to load
 * (that saves blank or stale data), before the experiment exists and is named, while
 * out of date, or when nothing differs from the initial state or the last save.
 */
const autosaveIsDue = ({
  maySave,
  hasProject,
  isLoadingExisting,
  shouldLoadExisting,
  experimentId,
  name,
  staleWorkbench,
  stringifiedState,
  lastSaved,
}: {
  maySave: boolean;
  hasProject: boolean;
  isLoadingExisting: boolean;
  shouldLoadExisting: boolean;
  experimentId: string | undefined;
  name: string;
  staleWorkbench: boolean;
  stringifiedState: string;
  lastSaved: string | null;
}): boolean =>
  maySave &&
  hasProject &&
  !isLoadingExisting &&
  !shouldLoadExisting &&
  !!experimentId &&
  !!name &&
  !staleWorkbench &&
  stringifiedState !== stringifiedInitialState &&
  stringifiedState !== lastSaved;

/** A NOT_FOUND read of the experiment, however the error layer spelled it. */
const isExperimentNotFound = (
  error: { data?: { code?: string; httpStatus?: number } | null } | null | undefined,
): boolean =>
  isTrpcNotFound(error) || error?.data?.code === "NOT_FOUND" || error?.data?.httpStatus === 404;

/** Whether the URL names an experiment this store has not loaded yet. */
const needsExistingLoad = ({
  hasProject,
  routerSlug,
  experimentSlug,
  loadedSlug,
}: {
  hasProject: boolean;
  routerSlug: string | undefined;
  experimentSlug: string | undefined;
  loadedSlug: string | null;
}): boolean =>
  hasProject && !!routerSlug && experimentSlug !== routerSlug && loadedSlug !== routerSlug;

/**
 * Loads the experiment the URL names into the store once per slug, and keeps the
 * URL on the store's slug after a save creates or renames it.
 */
const useWorkbenchLoad = ({
  experimentSlug,
  recordLoadedBaseline,
  leaveExperiment,
  savingIds,
}: {
  experimentSlug: string | undefined;
  recordLoadedBaseline: (input: { snapshotBeforeLoad: string }) => void;
  /** Called with the store as it stands, before another experiment replaces it. */
  leaveExperiment: (left: EvaluationsV3Store) => void;
  /** Experiments with a save on its way to the server. */
  savingIds: string[];
}) => {
  const { project } = useOrganizationTeamProject();
  const router = useRouter();
  // The slug THIS component instance loaded: no reload per render, but a reload
  // after navigating away and back.
  const loadedSlugRef = useRef<string | null>(null);
  const routerSlug = router.query.slug as string | undefined;

  // Detect if the store was reset while component stayed mounted. This happens
  // when user navigates away and back; reset the ref if experimentSlug changed.
  if (loadedSlugRef.current === routerSlug && experimentSlug !== routerSlug) {
    loadedSlugRef.current = null;
  }

  // Determine if we need to load the experiment from the database. We should load if:
  // 1. We have a project and a slug in the URL 2.
  const shouldLoadExisting = needsExistingLoad({
    hasProject: !!project,
    routerSlug,
    experimentSlug,
    loadedSlug: loadedSlugRef.current,
  });

  // Load existing experiment if navigating to one
  const existingExperiment = experimentApi.experiments.getEvaluationsV3BySlug.useQuery(
    {
      projectId: project?.id ?? "",
      experimentSlug: routerSlug ?? "",
    },
    { enabled: shouldLoadExisting },
  );

  // Update URL when experiment slug changes (for URL sync after save)
  useEffect(() => {
    if (!project || !experimentSlug || routerSlug === experimentSlug) return;
    void router.replace(`/${project.slug}/experiments/workbench/${experimentSlug}`, {
      shallow: true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [experimentSlug, project?.slug]);

  // Load existing experiment data into store
  useEffect(() => {
    if (!existingExperiment.data || loadedSlugRef.current === routerSlug) return;
    // A cached copy is old while it is refetched or a save of it is on its way: wait for
    // the fresh one, or a return visit shows the experiment without its latest edits.
    if (existingExperiment.isFetching || savingIds.includes(existingExperiment.data.id)) return;
    const snapshotBeforeLoad = readPersistedSnapshot();
    // Mark this slug as loaded BEFORE updating the store, against races.
    loadedSlugRef.current = routerSlug ?? null;
    const left = useEvaluationsV3Store.getState();
    if (left.experimentId && left.experimentId !== existingExperiment.data.id)
      leaveExperiment(left);
    loadExperimentIntoStore(existingExperiment.data);
    recordLoadedBaseline({ snapshotBeforeLoad });
  }, [
    existingExperiment.data,
    existingExperiment.isFetching,
    savingIds,
    routerSlug,
    loadedSlugRef,
    recordLoadedBaseline,
    leaveExperiment,
  ]);

  return { routerSlug, shouldLoadExisting, existingExperiment, loadedSlugRef };
};

/**
 * Manages syncing the evaluations v3 state with the database. Uses workbenchState field
 * in the Experiment model for persistence. A role that cannot change experiments
 * (`useWorkbenchAccess`) keeps edits in the tab instead of sending saves the server refuses.
 */
export const useAutosaveEvaluationsV3 = () => {
  const { maySave } = useWorkbenchAccess();
  const { project } = useOrganizationTeamProject();
  const analytics = useUiAnalytics();
  const queryClient = useQueryClient();
  const debounceTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const {
    experimentId,
    experimentSlug,
    workbenchVersion,
    staleWorkbench,
    name,
    datasets,
    activeDatasetId,
    evaluators,
    targets,
    results,
    hiddenColumns,
    concurrency,
    setAutosaveStatus,
  } = useEvaluationsV3Store(
    useShallow((state) => ({
      experimentId: state.experimentId,
      experimentSlug: state.experimentSlug,
      workbenchVersion: state.workbenchVersion,
      staleWorkbench: state.staleWorkbench,
      name: state.name,
      datasets: state.datasets,
      activeDatasetId: state.activeDatasetId,
      evaluators: state.evaluators,
      targets: state.targets,
      results: state.results,
      hiddenColumns: state.ui.hiddenColumns,
      concurrency: state.ui.concurrency,
      setAutosaveStatus: state.setAutosaveStatus,
    })),
  );

  const persistedState = buildPersistedState({
    experimentId,
    experimentSlug,
    name,
    datasets,
    activeDatasetId,
    evaluators,
    targets,
    results,
    ui: { hiddenColumns, concurrency },
  });

  const stringifiedState = JSON.stringify(persistedState);

  const saveExperiment = experimentApi.experiments.saveEvaluationsV3.useMutation();

  // What the server last acknowledged, as the exact string this hook would
  // send. `stringifiedState !== lastSavedRef.current` is the ONE definition of
  // a dirty workbench; the update listener reads it through `isDirty` below.
  const lastSavedRef = useRef<string | null>(null);
  const lastSentRef = useRef<LastSent | null>(null);
  // Rule: a save counts against its experiment from queued to settled, and that experiment
  // loads only after. Its answer reaches the store only while its experiment is still the
  // one open and, for a save pinned on leaving, no load has happened since.
  const { savingIds, holdSaving } = useSavingIds();
  const justLoadedRef = useRef(false);

  /**
   * Record what the store holds after a load as the saved baseline, and decide whether
   * the autosave pass that follows has to be skipped.
   */
  const recordLoadedBaseline = useCallback(
    ({ snapshotBeforeLoad }: { snapshotBeforeLoad: string }) => {
      const snapshotAfterLoad = readPersistedSnapshot();
      lastSavedRef.current = snapshotAfterLoad;
      justLoadedRef.current = snapshotAfterLoad !== snapshotBeforeLoad;
    },
    [],
  );

  // Transition to "saved" then back to "idle" after delay
  const markSaved = useCallback(() => {
    setAutosaveStatus("evaluation", "saved");
    clearTimer(savedTimeoutRef);
    savedTimeoutRef.current = setTimeout(() => {
      setAutosaveStatus("evaluation", "idle");
    }, 2000);
  }, [setAutosaveStatus]);

  /**
   * Save what the store holds RIGHT NOW, or the pinned store of an experiment being left,
   * and answer when the server has it.
   */
  const inFlightRef = useRef<Promise<AutosaveOutcome>>(Promise.resolve("unchanged"));
  const queueSave = useCallback(
    (pinned?: PinnedStore): Promise<AutosaveOutcome> => {
      clearTimer(debounceTimeoutRef);
      const save: SaveWorkbench = (input) =>
        saveExperiment.mutateAsync({
          ...input,
          // The schema is lenient for storage; the live types are richer than it.
          state: input.state as Parameters<typeof saveExperiment.mutateAsync>[0]["state"],
        });
      // A save counts against its experiment from the moment it is queued until it settles.
      const release = holdSaving(
        pinned?.store.experimentId ?? useEvaluationsV3Store.getState().experimentId,
      );
      const link = inFlightRef.current
        .then(() =>
          attemptSave({
            analytics,
            projectId: project?.id,
            save,
            lastSavedRef,
            lastSentRef,
            markSaved,
            isRetry: false,
            pinned,
          }),
        )
        .catch((error) => {
          // Only a throw outside the save's own guard lands here; nothing was
          // written, and the next change gets a fresh attempt.
          reportUnexpectedSaveFailure(error);
          return "failed" as const;
        })
        .finally(() => {
          // The cached copy of what was just saved is old, whichever experiment is open now.
          void queryClient.invalidateQueries({ predicate: isEvaluationsV3BySlugQuery });
          release();
        });
      inFlightRef.current = link;
      return link;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [analytics, project?.id, queryClient],
  );
  const saveNow = useCallback(() => queueSave(), [queueSave]);

  /** Edits made since the last save go to the experiment being left, not into the next one. */
  const leaveExperiment = useCallback(
    (left: EvaluationsV3Store) => {
      // Dataset edits wait out their own debounce, which the reset below would cancel.
      flushLeftDatasetChanges({ left, projectId: project?.id });
      const snapshot = JSON.stringify(buildPersistedState(left));
      // Not what the server has, and not what a save already on its way carries.
      const known = [lastSavedRef.current, lastSentRef.current?.snapshot];
      if (!known.includes(snapshot)) void queueSave({ store: left, loads: storeLoads });
    },
    [queueSave, project?.id],
  );

  const { routerSlug, shouldLoadExisting, existingExperiment, loadedSlugRef } = useWorkbenchLoad({
    experimentSlug,
    recordLoadedBaseline,
    leaveExperiment,
    savingIds,
  });

  // Clear timeouts and invalidate query cache on unmount
  // Invalidating the cache ensures that when user navigates back,
  // fresh data is fetched from DB instead of returning stale cached data
  useEffect(() => {
    return () => {
      clearTimer(savedTimeoutRef);
      clearTimer(debounceTimeoutRef);
      // A return visit fetches fresh data instead of this cached copy.
      if (routerSlug) void queryClient.invalidateQueries({ predicate: isEvaluationsV3BySlugQuery });
    };
  }, [queryClient, routerSlug]);

  // Autosave effect with debounce
  useEffect(() => {
    // The pass in the same commit as a load still sees the pre-load string;
    // the load effect already recorded the real baseline.
    if (justLoadedRef.current) {
      justLoadedRef.current = false;
      return;
    }
    const isDue = autosaveIsDue({
      maySave,
      hasProject: !!project,
      isLoadingExisting: existingExperiment.isLoading,
      shouldLoadExisting,
      experimentId,
      name,
      staleWorkbench: !!staleWorkbench,
      stringifiedState,
      lastSaved: lastSavedRef.current,
    });
    if (!isDue) return;

    clearTimer(debounceTimeoutRef);
    // Set debounced save - waits until user stops making changes
    debounceTimeoutRef.current = setTimeout(() => {
      void saveNow();
    }, AUTOSAVE_DEBOUNCE_MS);

    return () => clearTimer(debounceTimeoutRef);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    stringifiedState,
    project?.id,
    shouldLoadExisting,
    experimentId,
    existingExperiment.isLoading,
    staleWorkbench,
    workbenchVersion,
    maySave,
  ]);

  // Determine if experiment was truly not found
  // Check if the error is a NOT_FOUND error (using multiple checks for robustness)
  const isNotFoundError = isExperimentNotFound(existingExperiment.error);

  // isNotFound: query completed with error AND that error is NOT_FOUND
  const isNotFound = existingExperiment.isError && isNotFoundError;

  const trpcUtils = experimentApi.useUtils();

  const reset = useCallback(() => {
    loadedSlugRef.current = null;
    void trpcUtils.experiments.getEvaluationsV3BySlug.reset({
      projectId: project?.id ?? "",
      experimentSlug: routerSlug ?? "",
    });
  }, [project?.id, routerSlug, trpcUtils, loadedSlugRef]);

  /**
   * Pull the server's current state into the store, discarding local edits. The
   * reconciliation path: the update listener calls it silently on a clean workbench,
   * and the stale banner's Reload button calls it on a dirty one.
   */
  const reloadFromServer = useCallback(async () => {
    if (!project || !routerSlug) return;
    const fresh = await trpcUtils.experiments.getEvaluationsV3BySlug.fetch({
      projectId: project.id,
      experimentSlug: routerSlug,
    });
    const snapshotBeforeLoad = readPersistedSnapshot();
    loadExperimentIntoStore(fresh);
    setAutosaveStatus("evaluation", "idle");
    recordLoadedBaseline({ snapshotBeforeLoad });
  }, [project, routerSlug, trpcUtils, setAutosaveStatus, recordLoadedBaseline]);

  return {
    isLoading: existingExperiment.isLoading,
    isSaving: saveExperiment.isPending,
    existingExperiment: existingExperiment.data,
    isNotFound,
    // Only show isError for non-NOT_FOUND errors (e.g., permission denied)
    isError: existingExperiment.isError && !isNotFoundError,
    error: existingExperiment.error,
    reset: reset,
    /** True when the store differs from the last state the server acknowledged. */
    isDirty: lastSavedRef.current !== null && stringifiedState !== lastSavedRef.current,
    reloadFromServer,
    /**
     * Persist the current store immediately instead of waiting out the debounce.
     */
    saveNow,
  };
};
