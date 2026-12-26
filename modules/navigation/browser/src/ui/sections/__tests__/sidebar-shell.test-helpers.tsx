/**
 * The navigation shell for the sidebar suites: the package's own tRPC hooks over a network the
 * test answers, and the stub host. A read no suite expects fails the test that made it.
 */

import { createUiQueryClient } from "@langwatch/browser/query-client";
import { answeringUiTransport } from "@langwatch/browser/testing-transport";
import { cleanup } from "@testing-library/react";
import { type ReactNode, useState } from "react";

import { navigationApi } from "../../../behavior/navigation-api.ts";
import { type StubNavigationReadings, WithStubNavigationHost } from "../../../testing.tsx";
import { NavigationShell } from "../navigation-shell.tsx";

const team = {
  id: "team_1",
  name: "Core",
  isPersonal: false,
  ownerUserId: null,
  members: [{ userId: "user_1" }],
  projects: [{ id: "project_1", slug: "demo", name: "Demo", isPersonal: false }],
};
const organization = { id: "org_1", name: "ACME", teams: [team] };

const ANSWERS: Readonly<Record<string, unknown>> = {
  "annotation.getPendingItemsCount": { count: 0 },
  "featureFlag.isEnabledForEachOrganization": {},
  "limits.getUsage": {
    activePlan: { free: true, maxMessagesPerMonth: 10_000 },
    currentMonthMessagesCount: 100,
    currentMonthCost: 0,
    maxMonthlyUsageLimit: 0,
  },
  "user.getSsoStatus": {},
  "workflow.hasStandalone": true,
};

const unexpectedReads = new Set<string>();
let suiteAnswers: Readonly<Record<string, unknown>> = {};

/** Answers reads for one test in place of the shell's own; forgotten by `leaveTheShell`. */
export function answerReads(answers: Readonly<Record<string, unknown>>) {
  suiteAnswers = answers;
}

const transport = answeringUiTransport(({ path }) => {
  if (path in suiteAnswers) return Promise.resolve(suiteAnswers[path]);
  if (path in ANSWERS) return Promise.resolve(ANSWERS[path]);
  unexpectedReads.add(path);
  return Promise.reject(new Error(`${path} is not answered in this test`));
});

export type SidebarTestShellProps = {
  children?: ReactNode;
  pathname?: string;
  mode?: "product-switcher" | "icon-rail";
  isLoading?: boolean;
  /** Read in place of the shell's own. */
  readings?: Partial<StubNavigationReadings>;
  /** Extra release flags and a Cloud deployment, for a product only Cloud shows. */
  flags?: Readonly<Record<string, { enabled: boolean; isLoading: boolean }>>;
  isSaaS?: boolean;
};

export function SidebarTestShell({
  children,
  pathname = "/demo/traces",
  mode = "product-switcher",
  isLoading = false,
  readings = {},
  flags = {},
  isSaaS = false,
}: SidebarTestShellProps) {
  const [queryClient] = useState(() => createUiQueryClient({ onMutationError: () => void 0 }));
  return (
    <navigationApi.Provider client={transport} queryClient={queryClient}>
      <WithStubNavigationHost
        readings={{
          isLoading,
          organization,
          organizations: [organization],
          project: team.projects[0],
          team,
          openableTeams: [team],
          currentUser: { id: "user_1", name: "Ada", email: "ada@acme.test", image: null },
          pathname,
          permissions: ["virtualKeys:view", "governance:view", "organization:view"],
          flags: {
            release_ui_ai_gateway_menu_enabled: { enabled: true, isLoading: false },
            release_ui_ai_governance_enabled: { enabled: true, isLoading: false },
            ...flags,
          },
          deployment: { isSaaS },
          commandBar: { shortcut: "⌘K", open: () => void 0, trigger: null },
          ...readings,
        }}
      >
        <NavigationShell mode={mode} personalScope={pathname === "/coding-agents"}>
          {children}
        </NavigationShell>
      </WithStubNavigationHost>
    </navigationApi.Provider>
  );
}

/** Takes the shell down, and fails for any read the suite had no answer for. */
export function leaveTheShell() {
  cleanup();
  const missed = [...unexpectedReads];
  unexpectedReads.clear();
  suiteAnswers = {};
  if (missed.length > 0) throw new Error(`No answer for ${missed.join(", ")}`);
}
