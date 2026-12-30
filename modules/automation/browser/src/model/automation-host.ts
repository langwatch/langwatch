// Host port for the automations screen; defines browser capabilities the screen needs (React
// context only, no UI/router/toast imports); supports tri-state feature flag for webhook channel.

import type { DatasetColumns } from "@langwatch/dataset-contract";
import type { SlackConnectionSaved } from "@langwatch/slack-contract";
import { createContext, useContext } from "react";

/** The organization, team and project the current page is about. */
export type AutomationScope = {
  organizationId: string | null;
  teamId: string | null;
  projectId: string | null;
};

/** The organization the reader is standing in. */
export type AutomationOrganization = {
  id: string;
  name: string;
  slug: string;
};

export type AutomationTeam = {
  id: string;
  name: string;
  slug: string;
};

/** The project every automation in this family belongs to. */
export type AutomationProject = {
  id: string;
  name: string;
  slug: string;
  /** The project's kind (`application`, `aggregate`, ...), once the shell has read it. */
  kind?: string;
};

/** The path parameters and query string the screen was opened with. */
export type AutomationRouteReading = {
  params: Readonly<Record<string, string | undefined>>;
  query: Readonly<Record<string, string | undefined>>;
};

/** A short confirmation of something the reader just did. */
export type AutomationSuccessNotice = {
  title: string;
  description?: string;
  id?: string;
  action?: { label: string; run: () => void };
};

/**
 * A failure, as the screen knows it. The raw `error` travels, never a
 * screen-composed sentence -- a handled error's wire message is its code
 * slug, so local copy would print the slug. `fallbackTitle` names the action.
 */
export type AutomationFailureNotice = {
  error: unknown;
  fallbackTitle: string;
  /** Overrides the title outright, for a code the screen can name better. */
  title?: string;
  id?: string;
};

// Methods for the automations screen; drawers named by the application to prevent addressing
// unregistered overlays.
export type AutomationDrawer = "automation" | "viewAutomation" | "automationStatement";

/** A dataset the reader created without leaving the automation they were
 *  authoring. `columnTypes` is the dataset's column list, which the automation
 *  turns into its trace mapping. */
export type AutomationDatasetCreation = {
  datasetId: string;
  columnTypes: DatasetColumns;
};

export abstract class AutomationHost {
  /** The organization, team and project this page is about. */
  abstract scope(): AutomationScope;

  abstract organization(): AutomationOrganization | undefined;

  abstract team(): AutomationTeam | undefined;

  /** The project the address is about. Automations are project-scoped. */
  abstract project(): AutomationProject | undefined;

  /** Fails closed: an answer that has not arrived reads as no. */
  abstract hasPermission(permission: string): boolean;

  abstract route(): AutomationRouteReading;

  /** Replaces the whole query string; a key left out is a key removed. */
  abstract setQuery(
    next: Readonly<Record<string, string | undefined>>,
    options?: { replace?: boolean },
  ): void;

  abstract navigate(to: string): void;

  /** Put a registered drawer's address in the URL; screen names drawer, host writes
   *  ?drawer.open and per-drawer parameters. */
  abstract openDrawer(request: {
    drawer: AutomationDrawer;
    params?: Readonly<Record<string, string | undefined>>;
  }): void;

  /** Closes the open drawer and its whole stack, as a registered drawer's own close does. */
  abstract closeDrawer(): void;

  /** Hands over to dataset drawer and returns with created dataset; reports dataset via
   *  handover callback and navigates back rather than closing the stack. */
  abstract createDataset(handover: {
    created: (dataset: AutomationDatasetCreation) => void;
    returned: () => void;
  }): void;

  /** Hands over to slack's connection drawer and returns, as createDataset does. */
  abstract createSlackConnection(handover: {
    created: (saved: SlackConnectionSaved) => void;
    returned: () => void;
  }): void;

  /**
   * The application's own address, for the links a rendered preview prints:
   * a deployment property, not a browser-tab property, so it comes from the
   * host and a test can state it directly.
   */
  abstract appBaseUrl(): string;

  /** Whether the installation can send email; without it the email channel is disabled (§6). */
  abstract hasEmailProvider(): boolean;

  /** Whether a webhook URL may use http or a port, as the server's dev switch allows. */
  abstract allowsInsecureLocalUrls(): boolean;

  /** release_online_evaluations_editor: triggers as one statement; undefined until answered. */
  abstract isQueryEditorEnabled(): boolean | undefined;

  abstract succeeded(notice: AutomationSuccessNotice): void;

  /** A caution that is not a failure, drawn as a warning. */
  abstract warned(notice: AutomationSuccessNotice): void;

  /** A plain fact, drawn as information. */
  abstract informed(notice: AutomationSuccessNotice): void;

  abstract failed(failure: AutomationFailureNotice): void;

  /** One line of copy for a failure, for the surfaces too tight for a toast. */
  abstract describeFailure(failure: AutomationFailureNotice): string;
}

const AutomationHostContext = createContext<AutomationHost | undefined>(void 0);

/** Publishes the host to every automations screen and drawer below it. */
export const AutomationHostProvider = AutomationHostContext.Provider;

/**
 * The application this screen is running in. Missing means it was
 * mounted outside its frontend feature -- a composition fault, not
 * something the screen can degrade around.
 */
export function useAutomationHost(): AutomationHost {
  const host = useContext(AutomationHostContext);
  if (!host) {
    throw new Error(
      "No automation host is mounted above this screen; render it inside the automations frontend feature.",
    );
  }
  return host;
}
