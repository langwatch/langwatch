import { generate } from "@langwatch/ksuid";
import {
  SECRET_KSUID_RESOURCE,
  SecretDuplicateError,
  SecretNotFoundError,
  secretSchema,
  type Secret,
} from "@langwatch/secret-contract";
import { fromDate, nowInstant, toDate, Temporal, type Instant } from "@langwatch/time";

import type {
  CreateStoredSecretInput,
  SecretIdentity,
  NamedSecretsScope,
  OpenedSecretValue,
  SecretProjectScope,
  SecretRepository,
  UpdateStoredSecretIfUnchangedInput,
  UpdateStoredSecretInput,
} from "../secret.repository.ts";

/** Two writes in one millisecond must still move the stamp the guarded write compares. */
function laterThan({ now, previous }: { now: Instant; previous: Instant }) {
  return Temporal.Instant.compare(now, previous) > 0 ? now : previous.add({ milliseconds: 1 });
}

type StoredRow = Readonly<{ secret: Secret; value: string }>;

/**
 * The Prisma repository's observable behaviour over a map: name ordering, the
 * duplicate refusal on `(projectId, name)`, the not-found refusal on a write
 * addressing another project's row. The plaintext value sits beside metadata.
 */
export class MemorySecretRepository implements SecretRepository {
  #rows = new Map<string, StoredRow>();
  #unreadable = new Set<string>();
  #interleave: (() => Promise<void>) | undefined;

  private constructor(private readonly userNames: Readonly<Record<string, string>>) {}

  /** `userNames` stands in for the user table the Prisma rows join an actor's name from. */
  static create(
    input: { userNames?: Readonly<Record<string, string>> } = {},
  ): MemorySecretRepository {
    return new MemorySecretRepository(input.userNames ?? {});
  }

  async findAll(input: SecretProjectScope): Promise<Secret[]> {
    return this.#ofProject(input.projectId)
      .map((row) => structuredClone(row.secret))
      .toSorted((left, right) => left.name.localeCompare(right.name));
  }

  /** Models a row sealed under another key: it reads as unreadable until a write replaces it. */
  makeUnreadable(input: { projectId: string; name: string }): void {
    const row = this.#ofProject(input.projectId).find(
      (candidate) => candidate.secret.name === input.name,
    );
    if (row) this.#unreadable.add(row.secret.id);
  }

  /** Runs `racer` once, before the next guarded write checks its stamp: another writer's turn. */
  interleaveNextGuardedWrite(racer: () => Promise<void>): void {
    this.#interleave = racer;
  }

  async findAllValues(input: SecretProjectScope): Promise<OpenedSecretValue[]> {
    return this.#ofProject(input.projectId).map((row) =>
      this.#unreadable.has(row.secret.id)
        ? {
            name: row.secret.name,
            readable: false,
            reason: "sealed under another key",
            keyMismatch: true,
          }
        : { name: row.secret.name, readable: true, value: row.value },
    );
  }

  async findValuesByName(input: NamedSecretsScope): Promise<OpenedSecretValue[]> {
    const values = await this.findAllValues({ projectId: input.projectId });

    return values.filter((value) => input.names.includes(value.name));
  }

  async findById(input: SecretIdentity): Promise<Secret | undefined> {
    const row = this.#rows.get(input.id);
    if (!row || row.secret.projectId !== input.projectId) return undefined;

    return structuredClone(row.secret);
  }

  async count(input: SecretProjectScope): Promise<number> {
    return this.#ofProject(input.projectId).length;
  }

  async create(input: CreateStoredSecretInput): Promise<Secret> {
    const taken = this.#ofProject(input.projectId).some((row) => row.secret.name === input.name);
    if (taken) throw new SecretDuplicateError(input.name);

    const now = toDate(nowInstant());
    const secret = secretSchema.parse({
      id: generate(SECRET_KSUID_RESOURCE).toString(),
      projectId: input.projectId,
      name: input.name,
      createdAt: now,
      updatedAt: now,
      createdBy: this.#actor(input.actorId),
      updatedBy: this.#actor(input.actorId),
    });

    this.#rows.set(secret.id, { secret, value: input.value });

    return structuredClone(secret);
  }

  async update(input: UpdateStoredSecretInput): Promise<Secret> {
    const row = this.#rows.get(input.id);
    if (!row || row.secret.projectId !== input.projectId) throw new SecretNotFoundError();

    const secret = secretSchema.parse({
      ...row.secret,
      updatedAt: toDate(laterThan({ now: nowInstant(), previous: fromDate(row.secret.updatedAt) })),
      updatedBy: this.#actor(input.actorId),
    });
    this.#rows.set(secret.id, { secret, value: input.value });
    this.#unreadable.delete(secret.id);

    return structuredClone(secret);
  }

  async updateIfUnchanged(input: UpdateStoredSecretIfUnchangedInput): Promise<boolean> {
    const racer = this.#interleave;
    this.#interleave = undefined;
    await racer?.();
    const row = this.#rows.get(input.id);
    if (!row || row.secret.projectId !== input.projectId) return false;
    if (!fromDate(row.secret.updatedAt).equals(input.expectedUpdatedAt)) return false;

    await this.update(input);

    return true;
  }

  async delete(input: SecretIdentity): Promise<void> {
    const row = this.#rows.get(input.id);
    if (!row || row.secret.projectId !== input.projectId) throw new SecretNotFoundError();

    this.#rows.delete(input.id);
    this.#unreadable.delete(input.id);
  }

  #actor(actorId: string): { name: string | null } {
    return { name: this.userNames[actorId] ?? null };
  }

  #ofProject(projectId: string): StoredRow[] {
    return [...this.#rows.values()].filter((row) => row.secret.projectId === projectId);
  }
}
