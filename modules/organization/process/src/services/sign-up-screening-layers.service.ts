/**
 * The layers a new screening runs (ADR-223): the let-in list and the hard rules, the company-name
 * series, then the score's bands or the decision model. Spec: specs/auth/sign-up-screening.feature
 */
import type {
  SignUpDoor,
  SignUpProviderFacts,
  SignUpScreeningDecider,
  SignUpScreeningDecision,
  SignUpScreeningMode,
  SignUpSignalId,
} from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

import type { SignUpAttemptRepository } from "../repositories/sign-up-attempt.repository.ts";
import { screenByRules, type SignUpScreeningFacts } from "../rules/sign-up-screening.rules.ts";
import type {
  SignUpDecisionModelService,
  SignUpModelAnswer,
} from "./sign-up-decision-model.service.ts";

/** Asked past the hard rules when its switch is on; it never throws, and a failure is no answer. */
export type SignUpDecisionModel = Pick<SignUpDecisionModelService, "decide">;

/**
 * What the score or the model answered, and the model's own answer when it was asked.
 * `runnerDecision` is present exactly when an enforcing model gave no answer: the score's verdict,
 * which the runner gate reads, so a model outage does not refuse everyone there (ADR-223).
 */
type Decided = Readonly<{
  decision: SignUpScreeningDecision;
  decidedBy: SignUpScreeningDecider;
  model: SignUpModelAnswer | null;
  runnerDecision?: SignUpScreeningDecision;
}>;

/** What the layers answered, with the signals that led there. */
export type SignUpScreeningAnswer = Decided & Readonly<{ signalIds: SignUpSignalId[] }>;

type SignUpScreeningLayersDependencies = Readonly<{
  /** `SIGN_UP_SCREENING_MODEL`: `watch` asks and records, `enforce` lets the answer decide. */
  modelMode: SignUpScreeningMode;
  attempts: Pick<SignUpAttemptRepository, "findCompanySeriesNames">;
  model: SignUpDecisionModel;
  /** `SIGN_UP_COMPANY_SERIES_*`: the window company names are counted over, and how many. */
  companySeries: Readonly<{ windowHours: number; minMatches: number }>;
}>;

export class SignUpScreeningLayersService {
  static create(dependencies: SignUpScreeningLayersDependencies): SignUpScreeningLayersService {
    return new SignUpScreeningLayersService(dependencies);
  }

  private constructor(private readonly dependencies: SignUpScreeningLayersDependencies) {}

  /** One sign-up or company, past the reuse window, answered by the first layer that decides. */
  async answer({
    door,
    email,
    name,
    companyName,
    series,
    providerFacts,
    userId,
    facts,
    now,
    exempt,
  }: {
    door: SignUpDoor;
    email: string;
    name: string | null;
    companyName: string | null;
    /** The company name's series key and whole folded name; null when it can be in no series. */
    series: Readonly<{ key: string; folded: string }> | null;
    providerFacts: SignUpProviderFacts | undefined;
    /** The founder, whose own earlier company names are never a series. */
    userId: string | null;
    facts: SignUpScreeningFacts;
    now: Instant;
    /** A paying organization's member or an accepted account: never sent to the model. */
    exempt: boolean;
  }): Promise<SignUpScreeningAnswer> {
    const ruled = screenByRules({ email, facts, providerFacts, now: now.epochMilliseconds });
    if (ruled.kind === "decided") return { ...ruled, model: null };
    if (series && (await this.#seriesOf({ series, userId, now }))) {
      const signalIds: SignUpSignalId[] = [...ruled.signalIds, "company_name_series"];
      return { decision: "unsure", decidedBy: "series", signalIds, model: null };
    }
    const decided = await this.#decide({
      scored: ruled.decision,
      question: { door, email, name, companyName },
      exempt,
    });
    return { ...decided, signalIds: ruled.signalIds };
  }

  /** Whether enough other founders' company names in the window differ only by their number. */
  async #seriesOf({
    series,
    userId,
    now,
  }: {
    series: Readonly<{ key: string; folded: string }>;
    userId: string | null;
    now: Instant;
  }): Promise<boolean> {
    const { windowHours, minMatches } = this.dependencies.companySeries;
    const lookAlikes = await this.dependencies.attempts.findCompanySeriesNames({
      seriesKey: series.key,
      since: now.subtract({ hours: windowHours }),
      before: now,
      excludingUserId: userId,
      excludingName: series.folded,
      limit: minMatches,
    });
    return lookAlikes.length >= minMatches;
  }

  /**
   * Past the hard rules: off (or exempt), the score's bands decide; watch asks the model and
   * records its answer while the bands decide; enforce lets the answer decide, no answer is
   * unsure, and its allow over a score refusal is unsure: the model only makes a verdict stricter.
   */
  async #decide({
    scored,
    question,
    exempt,
  }: {
    scored: SignUpScreeningDecision;
    question: Parameters<SignUpDecisionModel["decide"]>[0];
    exempt: boolean;
  }): Promise<Decided> {
    const { modelMode } = this.dependencies;
    if (modelMode === "off" || exempt) return { decision: scored, decidedBy: "score", model: null };
    const model = await this.dependencies.model.decide(question);
    if (modelMode === "watch") return { decision: scored, decidedBy: "score", model };
    if (model.outcome !== "answered") {
      return { decision: "unsure", decidedBy: "model", model, runnerDecision: scored };
    }
    const decision = model.answer === "allow" && scored === "refuse" ? "unsure" : model.answer;
    return { decision, decidedBy: "model", model };
  }
}
