import {
  type DataPrivacyApi,
  isBeforePiiChecksPayer,
  PiiChecksPriceAdminOnlyError,
} from "@langwatch/data-privacy-contract";
import {
  evaluatorTypeAliasOfVersion,
  PII_DETECTION_EVALUATOR,
} from "@langwatch/evaluator-contract";
import { nowInstant } from "@langwatch/time";

import type { EvaluatorChannels } from "../channels/evaluator.channels.ts";
import type { EvaluatorRepository } from "../repositories/evaluator.repository.ts";
import type { EvaluatorVersionService } from "./evaluator-version.service.ts";

type VersionFields = Omit<Parameters<typeof evaluatorTypeAliasOfVersion>[0], "evaluatorId">;

type Deps = Readonly<{
  repository: Pick<EvaluatorRepository, "findById" | "findVersion" | "findVersions" | "findLabels">;
  versions: Pick<EvaluatorVersionService, "atLabelOrLatest">;
  privacy: Pick<DataPrivacyApi, "getPiiEvaluationAccess" | "getPiiCheckTerms">;
  channels: EvaluatorChannels;
}>;

/** Each refused check asks its evaluator's age, which the versions answer once a minute. */
const AGE_TTL_MS = 60_000;

type KeptAge = Readonly<{ isOlder: Promise<boolean>; expiresAt: number }>;

/** Whether a check follows the version that changes, by the label it names. */
type Follows = (label: string | null) => boolean;

/**
 * A new version or a moved label can turn running checks into PII detection, which is paid: that
 * needs the price an organization admin accepted.
 * @see modules/evaluator/specs/evaluator-versioning.feature
 */
export class EvaluatorPiiStartService {
  static create(deps: Deps): EvaluatorPiiStartService {
    return new EvaluatorPiiStartService(deps);
  }

  readonly #ages = new Map<string, KeptAge>();

  private constructor(private readonly deps: Deps) {}

  /** Kept for a minute, shared by the calls that wait for it; a failed read is not kept. */
  detectedPiiBeforePayer(evaluator: { evaluatorId: string; projectId: string }): Promise<boolean> {
    const key = `${evaluator.projectId}/${evaluator.evaluatorId}`;
    const now = nowInstant().epochMilliseconds;
    const kept = this.#ages.get(key);
    if (kept && kept.expiresAt > now) return kept.isOlder;
    const isOlder = this.#readPiiBeforePayer(evaluator).catch((error: unknown) => {
      if (this.#ages.get(key)?.isOlder === isOlder) this.#ages.delete(key);
      throw error;
    });
    this.#ages.set(key, { isOlder, expiresAt: now + AGE_TTL_MS });
    return isOlder;
  }

  /** An evaluator with no version stored is judged by its row; an unknown one is no older check. */
  async #readPiiBeforePayer({
    evaluatorId,
    projectId,
  }: {
    evaluatorId: string;
    projectId: string;
  }): Promise<boolean> {
    const versions = await this.deps.repository.findVersions({ projectId, evaluatorId });
    if (versions.length > 0) {
      return versions.some(
        (version) =>
          isBeforePiiChecksPayer({ at: version.createdAt.epochMilliseconds }) &&
          detectsPii(version),
      );
    }
    const evaluator = await this.deps.repository.findById({ id: evaluatorId, projectId });
    if (!evaluator || !detectsPii(evaluator)) return false;
    return isBeforePiiChecksPayer({ at: evaluator.createdAt.getTime() });
  }

  /** Asked before a new latest version is written, of the checks that run the latest one. */
  async assertNewVersion({
    evaluatorId,
    projectId,
    next,
  }: {
    evaluatorId: string;
    projectId: string;
    /** What the new version holds; a field left out stays as it is. */
    next: Partial<VersionFields>;
  }): Promise<void> {
    const latest = await this.deps.repository.findById({ id: evaluatorId, projectId });
    if (!latest || latest.archivedAt || detectsPii(latest)) return;
    // The stored engine belongs to the config it was saved with.
    const engine = next.config === undefined ? latest.engine : next.engine;
    if (!detectsPii({ ...latest, ...next, engine })) return;
    const labels = await this.deps.repository.findLabels({ projectId, ids: [evaluatorId] });
    const placed = new Set(labels.map(({ label }) => label));
    // A label that points nowhere runs the latest version too.
    const follows: Follows = (label) => label === null || !placed.has(label);
    await this.assertPriced({ evaluatorId, projectId, follows });
  }

  /** Asked before an older version is saved as the latest; a missing one asks nothing. */
  async assertRestore({
    evaluatorId,
    projectId,
    version,
  }: {
    evaluatorId: string;
    projectId: string;
    version: number;
  }): Promise<void> {
    const old = await this.deps.repository.findVersion({ projectId, evaluatorId, version });
    if (!old) return;
    const { type, config, engine, workflowId } = old;
    await this.assertNewVersion({
      evaluatorId,
      projectId,
      next: { type, config, engine, workflowId },
    });
  }

  /** Asked before a label is moved, or taken off, which leaves its checks on the latest version. */
  async assertLabelMove({
    evaluatorId,
    projectId,
    label,
    version,
  }: {
    evaluatorId: string;
    projectId: string;
    label: string;
    /** Null takes the label off. */
    version: number | null;
  }): Promise<void> {
    const evaluator = await this.deps.repository.findById({ id: evaluatorId, projectId });
    if (!evaluator || evaluator.archivedAt) return;
    const target =
      version === null
        ? await this.deps.versions.atLabelOrLatest({ evaluator, label: null })
        : await this.deps.repository.findVersion({ projectId, evaluatorId, version });
    if (!target || !detectsPii(target)) return;
    if (detectsPii(await this.deps.versions.atLabelOrLatest({ evaluator, label }))) return;
    await this.assertPriced({ evaluatorId, projectId, follows: (name) => name === label });
  }

  /** Without the plan or a PII model the checks run nothing, so there is no price to accept. */
  private async assertPriced({
    evaluatorId,
    projectId,
    follows,
  }: {
    evaluatorId: string;
    projectId: string;
    follows: Follows;
  }): Promise<void> {
    const access = await this.deps.privacy.getPiiEvaluationAccess({ projectId });
    const isPaidFor = access.kind === "available";
    if (!isPaidFor && !(access.kind === "not_paid" && access.reason !== "plan_required")) return;
    const { terms } = await this.deps.privacy.getPiiCheckTerms({ projectId });
    if (terms.kind !== "not_accepted") return;
    if (await this.hasFollower({ evaluatorId, projectId, follows })) {
      throw new PiiChecksPriceAdminOnlyError();
    }
  }

  /** Checks that cannot be read count as followers, so none starts to cost money unasked. */
  private async hasFollower({
    evaluatorId,
    projectId,
    follows,
  }: {
    evaluatorId: string;
    projectId: string;
    follows: Follows;
  }): Promise<boolean> {
    const [monitors, guardrails] = await Promise.allSettled([
      this.deps.channels.monitors.list({ projectId }),
      this.deps.channels.guardrails.listGuardrails(projectId),
    ]);
    if (monitors.status === "rejected" || guardrails.status === "rejected") return true;
    const running = [
      ...monitors.value.filter(({ enabled }) => enabled),
      // One made on an online evaluation is counted by that evaluation.
      ...guardrails.value.filter(({ usesMonitor }) => !usesMonitor),
    ];
    return running.some(
      (check) => check.evaluatorId === evaluatorId && follows(check.evaluatorLabel ?? null),
    );
  }
}

function detectsPii({ type, config, engine, workflowId }: VersionFields): boolean {
  const alias = evaluatorTypeAliasOfVersion({ type, config, engine, workflowId });
  return alias.kind === "alias" && alias.evaluatorType === PII_DETECTION_EVALUATOR;
}
