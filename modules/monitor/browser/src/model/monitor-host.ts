/**
 * The host port for online evaluation screens; sealed from @langwatch/ui per
 * ADR-004.
 */

import { createContext, useContext } from "react";

/** The project the current page is about. */
export type MonitorScope = {
  projectId: string | undefined;
  projectSlug: string | undefined;
  /** The project's organization, whose plan words a paused online evaluation. */
  organizationId?: string | undefined;
};

/** One project the reader may replicate a monitor into. */
export type MonitorCopyTarget = {
  id: string;
  /** "Organization / Team / Project", as the select renders it. */
  name: string;
  /** Whether the reader may create in it; a closed target is greyed, not hidden. */
  canCreate: boolean;
};

/**
 * A failure, as the screen knows it. The raw `error` travels and never a
 * sentence the screen composed: the wire message of a handled error IS its code
 * slug since #5984.
 */
export type MonitorFailureNotice = {
  error: unknown;
  fallbackTitle: string;
  /** A headline that wins over the registry's, for a failure whose part matters more. */
  title?: string;
  description?: string;
  id?: string;
};

/** A short confirmation of something the reader just did. */
export type MonitorSuccessNotice = {
  title: string;
  description?: string;
  id?: string;
};

/** An overlay this family does not own, named by the address that opens it. */
export type MonitorOverlayRequest = {
  /** The registered drawer's key, e.g. `onlineEvaluation`. */
  drawer: string;
  params?: Readonly<Record<string, string | undefined>>;
};

export type MonitorRouteReading = {
  params: Readonly<Record<string, string | undefined>>;
  query: Readonly<Record<string, string | undefined>>;
};

/** The one thing a screen is handed. */
export abstract class MonitorHostApi {
  abstract scope(): MonitorScope;

  /** Whether the reader holds a grant, answered synchronously and fail-closed. */
  abstract hasPermission(permission: string): boolean;

  /** Every project the reader could replicate an online evaluation into. */
  abstract copyTargets(): readonly MonitorCopyTarget[];

  /** The port carries the zone so tests can pin the monitor's time buckets. */
  abstract timeZone(): string;

  abstract route(): MonitorRouteReading;

  abstract navigate(to: string): void;

  /** Whether the project has the online evaluation editor; undefined while not yet answered. */
  abstract isEditorEnabled(): boolean | undefined;

  /** Whether LangWatch's judge router answers for the organization (ADR-190); see above. */
  abstract isJudgeRouted(): boolean | undefined;

  abstract openOverlay(request: MonitorOverlayRequest): void;

  /** Opens the create-an-evaluator steps over the page and closes them once one is saved. */
  abstract createEvaluator(request: {
    onCreated: (evaluatorId: string) => void;
    /** What the evaluation gives its judge, which a new workflow starts out reading. */
    inputs: readonly string[];
  }): void;

  /** Opens "Add to Dataset" over the page on these rows, each its values by name. */
  abstract addToDataset(rows: readonly Readonly<Record<string, string>>[]): void;

  abstract succeeded(notice: MonitorSuccessNotice): void;
  abstract failed(failure: MonitorFailureNotice): void;
}

const MonitorHostContext = createContext<MonitorHostApi | undefined>(void 0);

/** Publishes the host to the screen and everything it renders. */
export const MonitorHostProvider = MonitorHostContext.Provider;

export function useMonitorHost(): MonitorHostApi {
  const host = useContext(MonitorHostContext);
  if (!host) {
    throw new Error(
      "No monitor host is mounted above this screen; render it inside the monitor frontend feature.",
    );
  }
  return host;
}

/** The grant the platform page carried, unchanged. */
export const ONLINE_EVALUATIONS_PAGE_PERMISSION = "evaluations:view";
