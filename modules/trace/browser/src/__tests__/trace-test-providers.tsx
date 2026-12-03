/**
 * What the application mounts a trace screen in, with tRPC as the one faked boundary: a link
 * that answers the procedures a test names and leaves every other read pending.
 */
import {
  createUiScopeHost,
  UiScopeHostProvider,
} from "@langwatch/browser-host/use-organization-team-project";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import type { ReactNode } from "react";

import { traceApi } from "../behavior/trace-api.ts";
import {
  TraceHostApi,
  type TraceHostOrganization,
  type TraceHostProject,
  TraceHostProvider,
} from "../behavior/trace-host.ts";

/** One procedure call the link received. */
export type RecordedCall = { path: string; input: unknown };

/** The answer per procedure path (`traces.header`); a path not named here never answers. */
export type TrpcAnswers = Readonly<Record<string, unknown>>;

/** A host standing in one project, granting every permission, with no reader signed in. */
export class FixtureTraceHost extends TraceHostApi {
  private readonly scope: { project: TraceHostProject; organization?: TraceHostOrganization };

  constructor(scope: { project: TraceHostProject; organization?: TraceHostOrganization }) {
    super();
    this.scope = scope;
  }

  project() {
    return this.scope.project;
  }
  organization() {
    return this.scope.organization;
  }
  team() {
    return void 0;
  }
  organizationRole() {
    return void 0;
  }
  currentUser() {
    return void 0;
  }
  hasPermission() {
    return true;
  }
  isLoading() {
    return false;
  }
  route() {
    return { params: {}, query: {}, pathname: "/[project]/traces" };
  }
  setQuery() {}
  navigate() {}
  succeeded() {}
  failed() {}
  registerLangyActions() {
    return () => {};
  }
  askLangy() {}
}

function answeringLink({
  answers,
  calls,
}: {
  answers: TrpcAnswers;
  calls: RecordedCall[];
}): TRPCLink<never> {
  return () =>
    ({ op }) =>
      observable((observer) => {
        calls.push({ path: op.path, input: op.input });
        if (op.path in answers) {
          observer.next({ result: { type: "data", data: answers[op.path] } });
          observer.complete();
        }
        return () => void 0;
      });
}

/**
 * The providers for one render: tRPC and React Query over {@link answeringLink}, and the
 * trace and shell scope hosts both reading `host`. Every call the link receives lands in `calls`.
 */
export function traceTestProviders({
  host,
  answers,
  calls = [],
}: {
  host: TraceHostApi;
  answers: TrpcAnswers;
  calls?: RecordedCall[];
}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const client = traceApi.createClient({ links: [answeringLink({ answers, calls })] });
  const scopeHost = createUiScopeHost({
    project: () => host.project(),
    organization: () => host.organization(),
    team: () => host.team(),
  });

  return function TraceTestProviders({ children }: { children: ReactNode }) {
    return (
      <traceApi.Provider client={client} queryClient={queryClient}>
        <QueryClientProvider client={queryClient}>
          <UiScopeHostProvider value={scopeHost}>
            <TraceHostProvider value={host}>{children}</TraceHostProvider>
          </UiScopeHostProvider>
        </QueryClientProvider>
      </traceApi.Provider>
    );
  };
}
