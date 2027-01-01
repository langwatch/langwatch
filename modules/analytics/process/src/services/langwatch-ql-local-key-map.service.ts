import { createLogger, type Logger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type {
  LwqlLocalKeyMapRepository,
  LwqlLocalKeyMapRun,
  LwqlLocalKeyMapRuns,
} from "../repositories/langwatch-ql-local-key-map.repository.ts";
import { clickHouseErrorSummary } from "../rules/langwatch-ql-config-store.rules.ts";

/** How long a finished copy stands, found or not, before the same project is asked for again. */
export const LWQL_LOCAL_COPY_HELD_MS = 5_000;
/** How long after a copy a replica may still lack its rows. */
export const LWQL_REPLICA_LAG_MS = 2_000;
/** Pauses before a run is sent again, for the replica that answers it to receive the row. */
export const LWQL_SENT_AGAIN_AFTER_MS = [0, 100, 300, 700] as const;
/** Projects remembered for each server; the oldest is forgotten first. */
const MAX_COPIES_HELD = 10_000;

/** One statement's worth of projects, asked for once whatever the number of runs that wait. */
interface Copy {
  finishedAt: number | null;
  readonly done: Promise<void>;
}

/** One server's copies: a single one runs at a time, and the projects that arrive join the next. */
interface ServerCopies {
  readonly byProject: Map<string, Copy>;
  last: Promise<void>;
  next: { readonly projectIds: Set<string>; readonly copy: Copy } | null;
}

interface LwqlLocalKeyMapDeps {
  /** Opened for one copy, as the route URL's user. */
  readonly openRepository: (input: { url: string }) => {
    repository: Pick<LwqlLocalKeyMapRepository, "copyProjects">;
    close: () => Promise<void>;
  };
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly logger?: Pick<Logger, "warn">;
}

type Server = Pick<LwqlLocalKeyMapRun<unknown>, "organizationId" | "url" | "database">;

/**
 * Copies the key rows a run finds missing on a managed server and sends the run again. A copy that
 * fails, or finds no row, leaves the refusal as it was: a run is never answered without its rows.
 * @see specs/lwql/isolation.feature
 */
export class LwqlLocalKeyMapService implements LwqlLocalKeyMapRuns {
  readonly #servers = new Map<string, ServerCopies>();
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #logger: Pick<Logger, "warn">;

  static create(deps: LwqlLocalKeyMapDeps): LwqlLocalKeyMapService {
    return new LwqlLocalKeyMapService(deps);
  }

  private constructor(private readonly deps: LwqlLocalKeyMapDeps) {
    this.#now = deps.now ?? (() => nowInstant().epochMilliseconds);
    this.#sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#logger = deps.logger ?? createLogger("langwatch:lwql-local-key-map");
  }

  async run<T>(input: LwqlLocalKeyMapRun<T>): Promise<T> {
    try {
      return await input.send();
    } catch (error) {
      if (!input.isUncovered(error)) throw error;
      return this.#sendCovered({ input, refusal: error });
    }
  }

  async #sendCovered<T>({
    input,
    refusal,
  }: {
    input: LwqlLocalKeyMapRun<T>;
    refusal: unknown;
  }): Promise<T> {
    const copiedAt = await this.#copiedAt(input).catch(() => null);
    if (copiedAt === null) throw refusal;
    let last = refusal;
    for (const pause of LWQL_SENT_AGAIN_AFTER_MS) {
      if (this.#now() + pause - copiedAt > LWQL_REPLICA_LAG_MS) break;
      await this.#sleep(pause);
      try {
        return await input.send();
      } catch (error) {
        if (!input.isUncovered(error)) throw error;
        last = error;
      }
    }
    throw last;
  }

  /** When the last of the run's projects was copied; throws where a copy failed. */
  async #copiedAt({
    organizationId,
    url,
    database,
    projectIds,
  }: Server & { projectIds: readonly string[] }): Promise<number> {
    const server = this.#serverOf(url);
    const missing = projectIds.filter((id) => !this.#isHeld(server.byProject.get(id)));
    if (missing.length > 0) {
      const { copy } = this.#nextCopy({ server, at: { organizationId, url, database } });
      for (const id of missing) this.#hold({ server, id, copy });
    }
    const copies = projectIds.flatMap((id) => server.byProject.get(id) ?? []);
    await Promise.all(copies.map((copy) => copy.done));
    return Math.max(...copies.map((copy) => copy.finishedAt ?? this.#now()));
  }

  #isHeld(copy: Copy | undefined): boolean {
    if (copy === undefined) return false;
    return copy.finishedAt === null || this.#now() - copy.finishedAt < LWQL_LOCAL_COPY_HELD_MS;
  }

  #serverOf(url: string): ServerCopies {
    const known = this.#servers.get(url);
    if (known !== undefined) return known;
    const server: ServerCopies = { byProject: new Map(), last: Promise.resolve(), next: null };
    this.#servers.set(url, server);
    return server;
  }

  /** The copy that has not started yet, made where there is none. */
  #nextCopy({
    server,
    at,
  }: {
    server: ServerCopies;
    at: Server;
  }): NonNullable<ServerCopies["next"]> {
    if (server.next !== null) return server.next;
    const projectIds = new Set<string>();
    const done = server.last.then(async () => {
      server.next = null;
      try {
        await this.#copy({ ...at, projectIds: [...projectIds] });
      } finally {
        copy.finishedAt = this.#now();
      }
    });
    const copy: Copy = { finishedAt: null, done };
    server.last = done.catch(() => undefined);
    server.next = { projectIds, copy };
    return server.next;
  }

  #hold({ server, id, copy }: { server: ServerCopies; id: string; copy: Copy }): void {
    server.next?.projectIds.add(id);
    // Set anew, so the map's first key stays the oldest.
    server.byProject.delete(id);
    server.byProject.set(id, copy);
    if (server.byProject.size <= MAX_COPIES_HELD) return;
    const oldest = server.byProject.keys().next();
    if (!oldest.done) server.byProject.delete(oldest.value);
  }

  async #copy({
    organizationId,
    url,
    database,
    projectIds,
  }: Server & { projectIds: readonly string[] }): Promise<void> {
    const { repository, close } = this.deps.openRepository({ url });
    try {
      await repository.copyProjects({ database, projectIds });
    } catch (error) {
      // The summary, never the error: a client error can carry the route URL.
      this.#logger.warn(
        { organizationId, projects: projectIds.length, error: clickHouseErrorSummary(error) },
        "LangWatchQL could not copy project keys to a local key map; the runs over them stay refused",
      );
      throw error;
    } finally {
      await close();
    }
  }
}
