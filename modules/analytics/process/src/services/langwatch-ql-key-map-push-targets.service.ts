import type { LangWatchQLTenantRouting } from "../repositories/langwatch-ql-executor.repository.ts";
import type { LwqlPushedKeyMapRepository } from "../repositories/langwatch-ql-pushed-key-map.repository.ts";
import { readPrivateRoute } from "../rules/lwql-private-route.rules.ts";

/** An organisation's own server, opened as the route admin for one push. */
export interface LwqlPushConnection {
  readonly repository: LwqlPushedKeyMapRepository;
  readonly database: string;
  /** Origin and database, the identity two organisations must not share. */
  readonly server: string;
  release(): Promise<void>;
}

/** Where a push goes; the project names the organisation, so the service never sees a URL. */
export interface LwqlPushTargets {
  /** Empty where the project's organisation is on the shared server or has no usable route. */
  findConnections(input: { projectId: string }): Promise<LwqlPushConnection[]>;
  /** The identity `findConnections` reports, without connecting; empty as for it. */
  findServers(input: { projectId: string }): Promise<string[]>;
}

/** Resolves a project's route through the stores' router, the one reading of a route's URL. */
export class LwqlRoutedPushTargetsService implements LwqlPushTargets {
  private constructor(
    private readonly deps: {
      route: LangWatchQLTenantRouting;
      openRepository: (input: { url: string }) => {
        repository: LwqlPushedKeyMapRepository;
        close: () => Promise<void>;
      };
    },
  ) {}

  static create(deps: {
    route: LangWatchQLTenantRouting;
    openRepository: (input: { url: string }) => {
      repository: LwqlPushedKeyMapRepository;
      close: () => Promise<void>;
    };
  }): LwqlRoutedPushTargetsService {
    return new LwqlRoutedPushTargetsService(deps);
  }

  async findConnections({ projectId }: { projectId: string }): Promise<LwqlPushConnection[]> {
    const resolved = await this.resolve({ projectId });
    if (resolved === null) return [];
    const { repository, close } = this.deps.openRepository({ url: resolved.url });
    return [{ repository, database: resolved.database, server: resolved.server, release: close }];
  }

  async findServers({ projectId }: { projectId: string }): Promise<string[]> {
    const resolved = await this.resolve({ projectId });
    return resolved === null ? [] : [resolved.server];
  }

  private async resolve({
    projectId,
  }: {
    projectId: string;
  }): Promise<{ url: string; database: string; server: string } | null> {
    const route = await this.deps.route({ tenantIds: [projectId] });
    if (route.kind === "shared") return null;
    const read = readPrivateRoute({ url: route.url });
    if ("refusal" in read) return null;
    const { origin, database } = read.route;
    return { url: route.url, database, server: `${origin}/${database}` };
  }
}
