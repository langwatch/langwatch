import {
  evaluatorConfigSchema,
  EvaluatorIdTakenError,
  evaluatorSchema,
  EvaluatorVersionNotFoundError,
  EvaluatorWorkflowAlreadyAssignedError,
  EvaluatorWorkflowChangedError,
  type Evaluator,
  type EvaluatorConfig,
  type EvaluatorCopy,
  type EvaluatorEngine,
  type EvaluatorModelCount,
  type EvaluatorModelUse,
  type EvaluatorPromptConditions,
  type EvaluatorPromptConditionsQuery,
  type EvaluatorWriteAuthor,
} from "@langwatch/evaluator-contract";
import { generate } from "@langwatch/ksuid";
import { fromDate, nowInstant, toDate, type Instant } from "@langwatch/time";

import { compareEvaluatorsForList } from "../../rules/evaluator-list-order.rules.ts";
import {
  countEvaluatorsByModel,
  findEvaluatorModelUses,
} from "../../rules/evaluator-model-count.rules.ts";
import { findEvaluatorPromptConditions } from "../../rules/evaluator-prompt-conditions.rules.ts";
import { generateEvaluatorSlug } from "../../rules/evaluator-slug.rules.ts";
import { evaluatorVersionChanged, readDiffers } from "../../rules/evaluator-version.rules.ts";
import {
  EvaluatorReadStaleError,
  type AppendEngineMoveInput,
  type EngineMoveWrite,
  type EvaluatorIdsInput,
  type EvaluatorLabelRecord,
  type EvaluatorRepository,
  type EvaluatorVersionLookup,
  type EvaluatorVersionRecord,
  type HeldEvaluatorWrites,
  type PersistEvaluatorInput,
  type UpdatePersistedEvaluatorInput,
  type WorkflowPinPage,
} from "../evaluator.repository.ts";

/**
 * The project path a copy is listed under. Postgres reads it through the
 * project's team and organization rows, which nothing in memory holds, so the
 * twin answers the id and the same shape of path.
 */
const memoryFullPath = (projectId: string): string => `memory / memory / ${projectId}`;

type WriteTarget = Pick<
  UpdatePersistedEvaluatorInput,
  "id" | "projectId" | "onRead" | "onWorkflowId" | "isRestore"
>;

export class MemoryEvaluatorRepository implements EvaluatorRepository {
  #rows = new Map<string, Evaluator>();
  #versions: EvaluatorVersionRecord[] = [];
  #labels: (Omit<EvaluatorLabelRecord, "version"> & { projectId: string })[] = [];

  #held: Promise<unknown> = Promise.resolve();

  private constructor() {}

  /** `unversioned` seeds rows as an older release wrote them, with no versions and no creator. */
  static create(input: { unversioned?: Evaluator[] } = {}): MemoryEvaluatorRepository {
    const repository = new MemoryEvaluatorRepository();
    for (const row of input.unversioned ?? []) repository.seedUnversioned(row);
    return repository;
  }

  /** One hold at a time, whichever evaluators it names. */
  holdGuardrails<Result>({
    evaluators,
    write,
  }: {
    evaluators: readonly Pick<Evaluator, "id" | "projectId">[];
    write: (held: HeldEvaluatorWrites) => Promise<Result>;
  }): Promise<Result> {
    const ids = new Set(evaluators.map(({ id }) => id));
    const held = this.#held.then(() => this.#keptOrUndone({ ids, write: () => write(this) }));
    this.#held = held.catch(() => undefined);
    return held;
  }

  /** Puts the evaluators, their versions and their labels back when the write fails. */
  async #keptOrUndone<Result>({
    ids,
    write,
  }: {
    ids: ReadonlySet<string>;
    write: () => Promise<Result>;
  }): Promise<Result> {
    const isHeld = ({ evaluatorId }: { evaluatorId: string }) => ids.has(evaluatorId);
    const rows = [...this.#rows].filter(([id]) => ids.has(id));
    const versions = this.#versions.filter(isHeld).map((version) => ({ ...version }));
    const labels = this.#labels.filter(isHeld).map((label) => ({ ...label }));
    try {
      return await write();
    } catch (error) {
      for (const [id, row] of rows) this.#rows.set(id, row);
      this.#versions = [...this.#versions.filter((version) => !isHeld(version)), ...versions];
      this.#labels = [...this.#labels.filter((label) => !isHeld(label)), ...labels];
      throw error;
    }
  }

  async findById(input: { id: string; projectId: string }): Promise<Evaluator | undefined> {
    return this.#clone(
      this.#live().find((row) => row.id === input.id && row.projectId === input.projectId),
    );
  }

  async findByIdAcrossProjects(id: string): Promise<Evaluator | undefined> {
    return this.#clone(this.#live().find((row) => row.id === id));
  }

  async findBySlug(input: { slug: string; projectId: string }): Promise<Evaluator | undefined> {
    return this.#clone(
      this.#live().find((row) => row.slug === input.slug && row.projectId === input.projectId),
    );
  }

  async findByWorkflow(input: {
    workflowId: string;
    projectId: string;
  }): Promise<Evaluator | undefined> {
    return this.#clone(
      this.#live().find(
        (row) => row.workflowId === input.workflowId && row.projectId === input.projectId,
      ),
    );
  }

  async findByIdOrSlug(input: {
    idOrSlug: string;
    projectId: string;
  }): Promise<Evaluator | undefined> {
    return this.#clone(
      this.#live().find(
        (row) =>
          row.projectId === input.projectId &&
          (row.id === input.idOrSlug || row.slug === input.idOrSlug),
      ),
    );
  }

  async countActiveByProjects(input: {
    projectIds: string[];
    excludingSlugs?: readonly string[];
  }): Promise<number> {
    const projectIds = new Set(input.projectIds);
    const excluded = new Set(input.excludingSlugs ?? []);
    return this.#live().filter(
      (row) => projectIds.has(row.projectId) && !(row.slug != null && excluded.has(row.slug)),
    ).length;
  }

  async findAll(input: { projectId: string }): Promise<Evaluator[]> {
    return this.#live()
      .filter((row) => row.projectId === input.projectId)
      .toSorted(compareEvaluatorsForList)
      .map((row) => this.#withCopyCount(row));
  }

  async countByModel({ models }: { models: readonly string[] }): Promise<EvaluatorModelCount[]> {
    const rows = this.#live().flatMap((row) => [
      row,
      ...this.#labelledVersionsOf(row.id).map(({ type, config }) => ({ ...row, type, config })),
    ]);
    return countEvaluatorsByModel({ rows, models });
  }

  async findModelUses({ models }: { models: readonly string[] }): Promise<EvaluatorModelUse[]> {
    const rows = [...this.#rows.values()].flatMap((row) => [
      { ...row, label: null },
      ...this.#labels
        .filter((label) => label.evaluatorId === row.id && !row.archivedAt)
        .flatMap(({ label, versionId }) =>
          this.#versions
            .filter((version) => version.id === versionId)
            .map(({ type, config }) => ({ ...row, type, config, label })),
        ),
    ]);
    return findEvaluatorModelUses({ rows, models });
  }

  async findPromptConditions({
    afterEvaluatorId = "",
    limit,
  }: EvaluatorPromptConditionsQuery): Promise<EvaluatorPromptConditions[]> {
    const after = [...this.#rows.values()].filter(({ id }) => id > afterEvaluatorId);
    const sorted = after.toSorted((a, b) => (a.id < b.id ? -1 : 1));
    const rows = sorted.flatMap((row) => {
      const { id, projectId } = row;
      const saved = { id, projectId, isArchived: Boolean(row.archivedAt) };
      const versions = this.#versions.filter((version) => version.evaluatorId === id);
      const last = Math.max(...versions.map(({ version }) => version));
      return [
        { ...saved, isLatest: true, type: row.type, config: row.config, engine: row.engine },
        ...versions
          .filter(({ version }) => version < last)
          .map(({ type, config, engine }) => ({ ...saved, isLatest: false, type, config, engine })),
      ];
    });
    return findEvaluatorPromptConditions({ rows }).slice(0, limit);
  }

  async findPinnedWorkflowVersionIds(): Promise<string[]> {
    const pins = this.#live()
      .flatMap((row) => [row, ...this.#labelledVersionsOf(row.id)])
      .flatMap(({ workflowVersionId }) => workflowVersionId ?? []);
    return [...new Set(pins)];
  }

  #labelledVersionsOf(evaluatorId: string) {
    return this.#labels
      .filter((label) => label.evaluatorId === evaluatorId)
      .flatMap(({ versionId }) => this.#versions.filter((version) => version.id === versionId));
  }

  async findCopies(input: { evaluatorId: string }): Promise<EvaluatorCopy[]> {
    return this.#live()
      .filter((row) => row.copiedFromEvaluatorId === input.evaluatorId)
      .map((row) => ({
        id: row.id,
        name: row.name,
        projectId: row.projectId,
        fullPath: memoryFullPath(row.projectId),
      }));
  }

  async create(input: PersistEvaluatorInput): Promise<Evaluator> {
    if (this.#rows.has(input.id)) throw new EvaluatorIdTakenError(input.id);
    const now = toDate(nowInstant());
    const row = evaluatorSchema.parse({
      id: input.id,
      projectId: input.projectId,
      name: input.name,
      slug: this.#freeSlug(input),
      type: input.type,
      config: evaluatorConfigSchema.parse(input.config),
      engine: input.engine ?? null,
      workflowId: input.workflowId ?? null,
      workflowVersionId: input.workflowVersionId ?? null,
      copiedFromEvaluatorId: input.copiedFromEvaluatorId ?? null,
      templateId: input.template?.id ?? null,
      templateVersion: input.template?.version ?? null,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
      createdById: input.author?.authorId ?? null,
      updatedById: input.author?.authorId ?? null,
    });

    this.#rows.set(row.id, row);
    this.#appendVersion({ evaluator: row, author: input.author, commitMessage: void 0 });

    return structuredClone(row);
  }

  /** The row to write over, refused when it is not the one the caller read or named. */
  #writable(input: WriteTarget): Evaluator {
    const row = this.#require(input);
    const { onRead, onWorkflowId } = input;
    if (onWorkflowId !== void 0 && (row.type !== "workflow" || row.workflowId !== onWorkflowId)) {
      throw new EvaluatorWorkflowChangedError({ evaluatorId: row.id, workflowId: onWorkflowId });
    }
    if (onRead && readDiffers({ row, read: onRead })) throw new EvaluatorReadStaleError(row.id);
    return row;
  }

  /** Refuses to move an evaluator onto a workflow another one runs. */
  #assertWorkflowFree({ before, after }: { before: Evaluator; after: Evaluator }): void {
    const { id, projectId, workflowId } = after;
    if (!workflowId || workflowId === before.workflowId) return;
    const isTaken = this.#live().some(
      (row) => row.projectId === projectId && row.workflowId === workflowId && row.id !== id,
    );
    if (isTaken) throw new EvaluatorWorkflowAlreadyAssignedError(workflowId);
  }

  /** Writes what `changedFrom` makes of the row, read again after version 1 was recorded. */
  async #writeWithVersion({
    target,
    changedFrom,
    author,
    commitMessage,
  }: {
    target: WriteTarget;
    changedFrom: (row: Evaluator) => Evaluator;
    author: EvaluatorWriteAuthor | undefined;
    commitMessage: string | undefined;
  }): Promise<Evaluator> {
    const first = this.#writable(target);
    if (evaluatorVersionChanged({ before: first, after: changedFrom(first) })) {
      const createdById = first.createdById ?? null;
      await this.backfillFirstVersion({ evaluator: first, createdById });
    }
    // Another write may have landed while version 1 was recorded.
    const before = this.#writable(target);
    const after = changedFrom(before);
    const isChanged = evaluatorVersionChanged({ before, after });
    if (target.isRestore && !isChanged) return { ...structuredClone(before), version: null };
    if (target.isRestore) this.#assertWorkflowFree({ before, after });
    this.#rows.set(after.id, after);
    const version = isChanged
      ? this.#appendVersion({ evaluator: after, author, commitMessage })
      : null;
    return { ...structuredClone(after), version };
  }

  async update(input: UpdatePersistedEvaluatorInput): Promise<Evaluator> {
    return this.#writeWithVersion({
      target: input,
      author: input.author,
      commitMessage: input.commitMessage,
      changedFrom: (row) =>
        evaluatorSchema.parse({
          ...row,
          ...(input.data.name !== void 0 ? { name: input.data.name } : {}),
          ...(input.data.type !== void 0 ? { type: input.data.type } : {}),
          ...(input.data.workflowId !== void 0 ? { workflowId: input.data.workflowId } : {}),
          ...(input.workflowVersionId !== void 0
            ? { workflowVersionId: input.workflowVersionId }
            : {}),
          ...(input.data.config !== void 0
            ? { config: evaluatorConfigSchema.parse(input.data.config) }
            : {}),
          ...(input.engine !== void 0 ? { engine: input.engine } : {}),
          updatedAt: toDate(nowInstant()),
          ...(input.author ? { updatedById: input.author.authorId } : {}),
        }),
    });
  }

  async archive(input: { id: string; projectId: string }): Promise<Evaluator> {
    const existing = this.#require(input);
    const archived = evaluatorSchema.parse({
      ...existing,
      archivedAt: toDate(nowInstant()),
      updatedAt: toDate(nowInstant()),
    });

    this.#rows.set(archived.id, archived);

    return structuredClone(archived);
  }

  async updateNameAndConfig(input: {
    id: string;
    projectId: string;
    name: string;
    type: string;
    config: EvaluatorConfig;
    engine?: EvaluatorEngine | null;
    commitMessage?: string;
    onRead?: UpdatePersistedEvaluatorInput["onRead"];
  }): Promise<void> {
    await this.#writeWithVersion({
      target: input,
      author: void 0,
      commitMessage: input.commitMessage,
      changedFrom: (row) =>
        evaluatorSchema.parse({
          ...row,
          name: input.name,
          type: input.type,
          config: evaluatorConfigSchema.parse(input.config),
          ...(input.engine !== void 0 ? { engine: input.engine } : {}),
          updatedAt: toDate(nowInstant()),
        }),
    });
  }

  async findVersions(input: {
    projectId: string;
    evaluatorId: string;
  }): Promise<EvaluatorVersionRecord[]> {
    return this.#versions
      .filter((row) => row.projectId === input.projectId && row.evaluatorId === input.evaluatorId)
      .toSorted((left, right) => right.version - left.version)
      .map((row) => ({ ...row, config: structuredClone(row.config) }));
  }

  async findIdsHoldingTypes({
    projectId,
    ids,
    evaluatorTypes,
  }: EvaluatorIdsInput & { evaluatorTypes: readonly string[] }): Promise<string[]> {
    const holding = this.#versions.filter(
      (row) =>
        row.projectId === projectId &&
        ids.includes(row.evaluatorId) &&
        evaluatorTypes.includes(String(row.config["evaluatorType"])),
    );
    return [...new Set(holding.map(({ evaluatorId }) => evaluatorId))];
  }

  async findVersion(input: EvaluatorVersionLookup): Promise<EvaluatorVersionRecord | undefined> {
    const [found] = (await this.findVersions(input)).filter(
      (row) =>
        (input.version === void 0 || row.version === input.version) &&
        (input.versionId === void 0 || row.id === input.versionId),
    );
    return found;
  }

  async latestVersionNumbers(input: EvaluatorIdsInput): Promise<Map<string, number>> {
    const numbers = new Map<string, number>();
    for (const row of this.#versions) {
      if (row.projectId !== input.projectId || !input.ids.includes(row.evaluatorId)) continue;
      numbers.set(row.evaluatorId, Math.max(numbers.get(row.evaluatorId) ?? 0, row.version));
    }
    return numbers;
  }

  async findLabels(input: EvaluatorIdsInput): Promise<EvaluatorLabelRecord[]> {
    return this.#labels
      .filter((row) => row.projectId === input.projectId && input.ids.includes(row.evaluatorId))
      .toSorted((left, right) => left.label.localeCompare(right.label))
      .flatMap(({ projectId: _projectId, ...label }) => {
        const version = this.#versions.find((row) => row.id === label.versionId);
        return version ? [{ ...label, version: version.version }] : [];
      });
  }

  async assignLabel(input: {
    projectId: string;
    evaluatorId: string;
    label: string;
    versionId: string;
    actorId: string | null;
  }): Promise<EvaluatorLabelRecord> {
    const version = await this.findVersion({
      projectId: input.projectId,
      evaluatorId: input.evaluatorId,
      versionId: input.versionId,
    });
    if (!version) throw new EvaluatorVersionNotFoundError({ evaluatorId: input.evaluatorId });
    const row = {
      projectId: input.projectId,
      evaluatorId: input.evaluatorId,
      label: input.label,
      versionId: version.id,
      updatedAt: nowInstant(),
      updatedById: input.actorId,
    };
    this.#labels = [
      ...this.#labels.filter(
        (candidate) =>
          !(candidate.evaluatorId === input.evaluatorId && candidate.label === input.label),
      ),
      row,
    ];
    const { projectId: _projectId, ...label } = row;
    return { ...label, version: version.version };
  }

  async removeLabel(input: {
    projectId: string;
    evaluatorId: string;
    label: string;
  }): Promise<boolean> {
    const before = this.#labels.length;
    this.#labels = this.#labels.filter(
      (row) =>
        !(
          row.projectId === input.projectId &&
          row.evaluatorId === input.evaluatorId &&
          row.label === input.label
        ),
    );
    return this.#labels.length < before;
  }

  async appendEngineMove(input: AppendEngineMoveInput): Promise<EngineMoveWrite> {
    const existing = this.#rows.get(input.id);
    if (
      !existing ||
      existing.projectId !== input.projectId ||
      existing.archivedAt !== null ||
      existing.updatedAt.getTime() !== input.readUpdatedAt.epochMilliseconds
    ) {
      return { kind: "stale" };
    }
    const latest = await this.findVersion({ projectId: input.projectId, evaluatorId: input.id });
    // A move keeps updatedAt, so a pass that moved it first shows only as a newer version.
    if ((latest?.version ?? null) !== input.readLatestVersion) return { kind: "stale" };
    if (this.#rows.get(input.id) !== existing) return { kind: "stale" };
    if (readDiffers({ row: existing, read: input.read })) return { kind: "stale" };
    await this.backfillFirstVersion({
      evaluator: existing,
      createdById: existing.createdById ?? null,
    });
    const from = await this.findVersion({ projectId: input.projectId, evaluatorId: input.id });
    // A write that landed while this one awaited replaced the row: the read is stale.
    if (this.#rows.get(input.id) !== existing) return { kind: "stale" };
    const updated = evaluatorSchema.parse({
      ...existing,
      config: evaluatorConfigSchema.parse(input.config),
      engine: input.engine,
    });
    this.#rows.set(updated.id, updated);
    const version = this.#appendVersion({
      evaluator: updated,
      author: { authorId: null, authorKind: "system" },
      commitMessage: input.commitMessage,
    });
    const to = this.#versions.find(
      (row) => row.evaluatorId === input.id && row.version === version,
    );
    if (!from || !to) return { kind: "written", version, labelsMoved: [], labelsLeft: [] };
    const labelsMoved: string[] = [];
    this.#labels = this.#labels.map((label) => {
      if (label.evaluatorId !== input.id || label.versionId !== from.id) return label;
      labelsMoved.push(label.label);
      return { ...label, versionId: to.id, updatedAt: nowInstant(), updatedById: null };
    });
    const labels = await this.findLabels({ projectId: input.projectId, ids: [input.id] });
    const labelsLeft = labels
      .filter((label) => label.versionId !== to.id)
      .map(({ label, version: number }) => ({ label, version: number }));
    return { kind: "written", version, labelsMoved, labelsLeft };
  }

  async findUnversioned(input: { afterId: string | null; limit: number }): Promise<Evaluator[]> {
    return this.#live()
      .filter((row) => input.afterId === null || row.id > input.afterId)
      .toSorted((left, right) => (left.id < right.id ? -1 : 1))
      .slice(0, input.limit)
      .map((row) => structuredClone(row));
  }

  async backfillFirstVersion(input: {
    evaluator: Evaluator;
    createdById: string | null;
  }): Promise<boolean> {
    const { evaluator } = input;
    if (this.#versions.some((row) => row.evaluatorId === evaluator.id)) return false;
    this.#versions.push({
      id: generate("evaluatorversion").toString(),
      evaluatorId: evaluator.id,
      projectId: evaluator.projectId,
      version: 1,
      name: evaluator.name,
      type: evaluator.type,
      config: structuredClone(evaluatorConfigSchema.parse(evaluator.config ?? {})),
      engine: evaluator.engine ? structuredClone(evaluator.engine) : null,
      workflowId: evaluator.workflowId,
      workflowVersionId: evaluator.workflowVersionId ?? null,
      commitMessage: null,
      authorId: input.createdById,
      authorKind: input.createdById ? "user" : "system",
      createdAt: fromDate(evaluator.createdAt),
    });
    const stored = this.#rows.get(evaluator.id);
    if (stored && input.createdById && !stored.createdById) {
      this.#rows.set(evaluator.id, { ...stored, createdById: input.createdById });
    }
    return true;
  }

  async findVersionsRunning(input: {
    projectId: string;
    workflowId: string;
    version: number;
  }): Promise<EvaluatorVersionRecord[]> {
    return this.#versions
      .filter(
        (row) =>
          row.projectId === input.projectId &&
          row.workflowId === input.workflowId &&
          row.version === input.version,
      )
      .map((row) => structuredClone(row));
  }

  async findWithWorkflowPins(input: {
    afterId: string | null;
    limit: number;
  }): Promise<WorkflowPinPage> {
    const pinnedByVersion = new Set(
      this.#versions.flatMap((version) => (version.workflowVersionId ? [version.evaluatorId] : [])),
    );
    const scanned = [...this.#rows.values()]
      .filter((row) => input.afterId === null || row.id > input.afterId)
      .toSorted((left, right) => (left.id < right.id ? -1 : 1))
      .slice(0, input.limit);
    return {
      evaluators: scanned
        .filter((row) => !!row.workflowVersionId || pinnedByVersion.has(row.id))
        .map((row) => structuredClone(row)),
      lastId: scanned.at(-1)?.id ?? null,
    };
  }

  async clearWorkflowPins(input: {
    id: string;
    projectId: string;
    row: { workflowVersionId: string; updatedAt: Instant } | null;
    versions: { id: string; workflowVersionId: string }[];
  }): Promise<{ row: boolean; versions: number }> {
    let rowCleared = false;
    const stored = this.#rows.get(input.id);
    if (
      input.row &&
      stored?.projectId === input.projectId &&
      stored.workflowVersionId === input.row.workflowVersionId &&
      stored.updatedAt.getTime() === input.row.updatedAt.epochMilliseconds
    ) {
      this.#rows.set(stored.id, { ...stored, workflowVersionId: null });
      rowCleared = true;
    }
    let versions = 0;
    this.#versions = this.#versions.map((version) => {
      const clears = input.versions.some(
        (one) =>
          one.id === version.id &&
          version.projectId === input.projectId &&
          version.workflowVersionId === one.workflowVersionId,
      );
      if (clears) versions += 1;
      return clears ? { ...version, workflowVersionId: null } : version;
    });
    return { row: rowCleared, versions };
  }

  /** Pins the row and its unpinned versions in place, as the retired #10755 upgrade step did. */
  seedUpgradePin(input: { id: string; workflowVersionId: string }): void {
    const row = this.#rows.get(input.id);
    if (!row) return;
    if (!row.workflowVersionId) {
      this.#rows.set(row.id, { ...row, workflowVersionId: input.workflowVersionId });
    }
    this.#versions = this.#versions.map((version) =>
      version.evaluatorId === input.id &&
      version.workflowId === row.workflowId &&
      version.workflowVersionId === null
        ? { ...version, workflowVersionId: input.workflowVersionId }
        : version,
    );
  }

  /** Adds a row as an older release wrote it, with no versions and no creator. */
  seedUnversioned(evaluator: Evaluator): void {
    this.#rows.set(evaluator.id, structuredClone(evaluator));
  }

  #appendVersion(input: {
    evaluator: Evaluator;
    author: EvaluatorWriteAuthor | undefined;
    commitMessage: string | undefined;
  }): number {
    const { evaluator } = input;
    const latest = this.#versions
      .filter((row) => row.evaluatorId === evaluator.id)
      .reduce((max, row) => Math.max(max, row.version), 0);
    this.#versions.push({
      id: generate("evaluatorversion").toString(),
      evaluatorId: evaluator.id,
      projectId: evaluator.projectId,
      version: latest + 1,
      name: evaluator.name,
      type: evaluator.type,
      config: structuredClone(evaluatorConfigSchema.parse(evaluator.config ?? {})),
      engine: evaluator.engine ? structuredClone(evaluator.engine) : null,
      workflowId: evaluator.workflowId,
      workflowVersionId: evaluator.workflowVersionId ?? null,
      commitMessage: input.commitMessage ?? null,
      authorId: input.author?.authorId ?? null,
      authorKind: input.author?.authorKind ?? "system",
      createdAt: nowInstant(),
    });
    return latest + 1;
  }

  /** Archived rows are invisible to every read, as the Postgres filters make them. */
  #live(): Evaluator[] {
    return [...this.#rows.values()].filter((row) => row.archivedAt === null);
  }

  #clone(row: Evaluator | undefined): Evaluator | undefined {
    return row ? structuredClone(row) : void 0;
  }

  #withCopyCount(row: Evaluator): Evaluator {
    const copiedEvaluators = this.#live().filter(
      (candidate) => candidate.copiedFromEvaluatorId === row.id,
    ).length;

    return structuredClone({ ...row, copyCount: copiedEvaluators, _count: { copiedEvaluators } });
  }

  /** Postgres retries a slug collision inside the project; so does the twin. */
  #freeSlug(input: PersistEvaluatorInput): string {
    let slug = input.slug ?? generateEvaluatorSlug(input.name);

    while (this.#live().some((row) => row.projectId === input.projectId && row.slug === slug)) {
      slug = generateEvaluatorSlug(input.name);
    }

    return slug;
  }

  #require(input: { id: string; projectId: string }): Evaluator {
    const row = this.#rows.get(input.id);

    if (!row || row.projectId !== input.projectId) {
      throw new Error(`Evaluator ${input.id} is not in project ${input.projectId}`);
    }

    return row;
  }
}
