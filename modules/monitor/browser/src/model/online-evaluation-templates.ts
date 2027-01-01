/**
 * The template gallery as the New online evaluation page reads it: the use cases and Security it
 * lists, the search across all of them and each card's words. Pure. ADR-265.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import {
  EVALUATOR_TEMPLATE_RESULTS,
  EVALUATOR_TEMPLATE_USE_CASES,
  type EvaluatorProposal,
  fillTemplateQuery,
  findEvaluatorDefinitions,
  templateNeedsSpan,
  type EvaluatorTemplate,
  type EvaluatorTemplateJudge,
  type EvaluatorTemplateRef,
  type EvaluatorTemplateResult,
  type EvaluatorTemplateUseCase,
} from "@langwatch/evaluator-contract";
import {
  configuredTypeOf,
  DEFAULT_JUDGE,
  ENGINE_CHOICES,
  engineTileOf,
  isExactCheck,
  type JudgeBase,
  type JudgeDraft,
  judgeDraftOfTemplate,
  judgeOfEvaluator,
} from "@langwatch/monitor-contract/draft";

import { type DecisionModelOption, HOSTED_DECISION_MODEL } from "./decision-models.ts";
import {
  canRunOnTraces,
  type SavedEvaluatorRow,
  savedEvaluatorOf,
  savedTileOf,
  savedTileShownOf,
} from "./online-evaluation-evaluator-picker.ts";
import {
  engineBadgeOf,
  engineBadgeOfKind,
  type EngineBadge,
} from "./online-evaluation-results-words.ts";

/** The use cases as the rail names them and a card says whom it is for. */
export const USE_CASE_LABELS: Readonly<Record<EvaluatorTemplateUseCase, string>> = {
  support: "Customer support agents",
  voice: "Inbound voice agents",
  knowledge: "Knowledge assistants",
  copilot: "Analytics copilots",
  financial: "Regulated financial assistants",
  workflow: "Workflow automation agents",
  coding: "Internal coding agents",
  sales: "Sales and lead qualification agents",
};

/** The question over the start page's box. */
export const START_QUESTION = "What do you want to evaluate?";

/** What the box reads while it is empty. */
export const START_PLACEHOLDER =
  "Something to measure, something your agent should never do, or something that matters to your business";

/** A group of templates in the left rail: every one, one use case or Security. */
export type TemplateSection = "all" | "security" | EvaluatorTemplateUseCase;

/** What the gallery's left rail picks: a group of templates, or the project's own evaluators. */
export type GallerySection = TemplateSection | "evaluators";

export type GallerySectionEntry = Readonly<{
  section: GallerySection;
  label: string;
  /** How many it lists; "unread" where the read failed. */
  count: number | "loading" | "unread";
}>;

/** What a section counts, as its query answers: a failed refresh keeps the last answer. */
type Counted<Item> = Readonly<{ items: readonly Item[] | undefined; isError: boolean }>;

function countOf<Item>({
  items,
  isError,
  isCounted = () => true,
}: Counted<Item> & {
  isCounted?: (item: Item) => boolean;
}): GallerySectionEntry["count"] {
  if (items) return items.filter(isCounted).length;
  return isError ? "unread" : "loading";
}

/** Whether a template is listed under the section. */
export function isInSection({
  template,
  section,
}: {
  template: EvaluatorTemplate;
  section: TemplateSection;
}): boolean {
  if (section === "all") return true;
  if (section === "security") return template.security;
  return template.useCases.includes(section);
}

/**
 * The rail's entries: Your evaluators when the project has any, All templates, each use case but
 * an empty one, Security. Evaluators that cannot be read stay listed, so Retry can be reached.
 */
export function gallerySectionsOf({
  templates,
  evaluators,
}: {
  templates: Counted<EvaluatorTemplate>;
  evaluators: Counted<unknown>;
}): readonly GallerySectionEntry[] {
  const count = (section: TemplateSection) =>
    countOf({ ...templates, isCounted: (template) => isInSection({ template, section }) });
  const useCases = EVALUATOR_TEMPLATE_USE_CASES.map((useCase) => ({
    section: useCase,
    label: USE_CASE_LABELS[useCase],
    count: count(useCase),
  })).filter((entry) => entry.count !== 0);
  const own = countOf(evaluators);
  return [
    ...(own === "loading" || own === 0
      ? []
      : [{ section: "evaluators", label: "Your evaluators", count: own } as const]),
    { section: "all", label: "All templates", count: count("all") },
    ...useCases,
    { section: "security", label: "Security", count: count("security") },
  ];
}

/** A section name read from the address; anything else is All templates. */
export function gallerySectionOf(value: string | undefined): GallerySection {
  if (value === "security" || value === "evaluators") return value;
  const useCase = EVALUATOR_TEMPLATE_USE_CASES.find((name) => name === value);
  return useCase ?? "all";
}

/** Everything a search reads on a template: what the card shows, then its hidden search words. */
function searchTextOf(template: EvaluatorTemplate): string {
  const sections = sectionNamesOf(template);
  return [template.name, template.question, ...sections, ...template.searchWords]
    .join(" ")
    .toLowerCase();
}

/**
 * The templates the gallery shows: a search looks across every section and matches when each
 * word typed is part of the template's name, question, use cases or search words.
 */
export function templatesShownOf({
  templates,
  section,
  search,
}: {
  templates: readonly EvaluatorTemplate[];
  section: TemplateSection;
  search: string;
}): readonly EvaluatorTemplate[] {
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return templates.filter((template) => isInSection({ template, section }));
  return templates.filter((template) => {
    const text = searchTextOf(template);
    return words.every((word) => text.includes(word));
  });
}

/** The hidden search word a hit was found by, when its name and question do not say the search. */
export function hiddenMatchOf({
  template,
  search,
}: {
  template: EvaluatorTemplate;
  search: string;
}): string | undefined {
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return undefined;
  const shown = `${template.name} ${template.question}`.toLowerCase();
  const unshown = words.filter((word) => !shown.includes(word));
  if (unshown.length === 0) return undefined;
  return template.searchWords.find((searchWord) =>
    unshown.some((word) => searchWord.toLowerCase().includes(word)),
  );
}

/** What our test of the template came to; undefined when none ran on the version that ships. */
export function templateResultOf(template: EvaluatorTemplate): EvaluatorTemplateResult | undefined {
  const result = EVALUATOR_TEMPLATE_RESULTS[template.id];
  if (result?.templateVersion !== template.version) return undefined;
  // A judge the project gives its own model needs the tested one named, or the number misleads.
  return template.judge.engine === "llm_judge" && result.model === null ? undefined : result;
}

/**
 * The model a test holds for, where the project chooses the judge's model: "gpt-6-luna" of
 * "openai/gpt-6-luna". Undefined where the template always runs on the judge it was tested on.
 */
export function testedModelOf({
  template,
  result,
}: {
  template: EvaluatorTemplate;
  result: EvaluatorTemplateResult;
}): string | undefined {
  if (template.judge.engine !== "llm_judge") return undefined;
  return result.model?.split("/").at(-1);
}

/** The share of cases a test answered right, in whole percent, rounded down. */
export function accuracyPercentOf({ right, total }: EvaluatorTemplateResult): number {
  return Math.floor((right * 100) / total);
}

/** Whom a template is for: the use cases it is listed under. */
export function audienceOf(template: EvaluatorTemplate): readonly string[] {
  return template.useCases.map((useCase) => USE_CASE_LABELS[useCase]);
}

/** Where a template is listed: its use cases, then Security. */
function sectionNamesOf(template: EvaluatorTemplate): readonly string[] {
  return [...audienceOf(template), ...(template.security ? ["Security"] : [])];
}

/** A piece of a card's text, marked when it is what the search typed. */
export type MarkedPart = Readonly<{ text: string; marked: boolean }>;

/** The text cut where the search's words appear in it, so the card can mark them. */
export function markedPartsOf({ text, search }: { text: string; search: string }): MarkedPart[] {
  const words = search.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [{ text, marked: false }];
  const escaped = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(`(${escaped.join("|")})`, "gi");
  return text
    .split(pattern)
    .filter((part) => part.length > 0)
    .map((part) => ({
      text: part,
      marked: words.some((w) => w.toLowerCase() === part.toLowerCase()),
    }));
}

/** The engine chip, named as the editor's engine picker names it, in the engine's colour. */
export function engineChipOf(judge: EvaluatorTemplateJudge): EngineBadge {
  const label = ENGINE_CHOICES.find(({ kind }) => kind === engineTileOf(judge.engine))?.label;
  const badge = engineBadgeOfKind(judge.engine);
  return { ...badge, name: label ?? badge.name };
}

/** The chip of an evaluator the editor runs as it is, named as How to judge names it. */
function keptEngineChipOf({
  judge,
  saved,
}: {
  judge: JudgeDraft;
  saved: NonNullable<JudgeDraft["saved"]>;
}): EngineBadge {
  const tile = savedTileOf(saved);
  const badge = engineBadgeOf({ checkType: configuredTypeOf(saved.config), evaluator: saved });
  const name =
    savedTileShownOf({ judge, hasWorkflows: false })?.label ??
    ENGINE_CHOICES.find((choice) => choice.kind === tile)?.label ??
    "Evaluator";
  return { ...(badge ?? engineBadgeOfKind("specialised")), name };
}

/** A saved evaluator's engine chip; some specialised ones read as their own kind. */
export function savedEngineChipOf(judge: JudgeDraft): EngineBadge {
  if (judge.saved) return keptEngineChipOf({ judge, saved: judge.saved });
  const kind = judge.engine ?? "llm_judge";
  const tile = engineTileOf(kind);
  const label = ENGINE_CHOICES.find((choice) => choice.kind === tile)?.label ?? "Evaluator";
  if (isExactCheck(kind)) return { ...engineBadgeOfKind("query"), name: label };
  if (kind === "pii") return { kind, name: label, palette: "pink" };
  if (kind === "topics") return { kind, name: label, palette: "cyan" };
  return { ...engineBadgeOfKind(kind), name: label };
}

/** What a saved evaluator card says about where it runs. */
export function usedByLineOf(entry: SavedEvaluatorEntry): string {
  if (entry.usedBy.length === 0) return "Not in an online evaluation yet";
  const [first, ...rest] = entry.usedBy;
  return rest.length === 0 ? `Runs in ${first}` : `Runs in ${first} and ${rest.length} more`;
}

/** The editor address a template opens at, unsaved. */
export function templateEditorHrefOf({
  listHref,
  templateId,
  span,
}: {
  listHref: string;
  templateId: string;
  span?: string | undefined;
}): string {
  const params = new URLSearchParams({ template: templateId, ...(span ? { span } : {}) });
  return `${listHref}/new?${params.toString()}`;
}

/**
 * What a new evaluation opens with, unsaved: a template (recorded on save), what Langy proposed,
 * or a saved evaluator, which the save reuses while its judge is unchanged.
 */
export type TemplateStart = Readonly<{
  ref: EvaluatorTemplateRef | undefined;
  name: string;
  statement: string | undefined;
  level: EvaluatorTemplate["level"] | undefined;
  judge: JudgeDraft;
  /** Whether the template reads one tool span, so the editor offers the names to pick. */
  readsSpan: boolean;
  reuse?: Readonly<{ evaluatorId: string; base: JudgeBase }>;
}>;

export function templateStartOf({
  template,
  span,
  decisionModel,
}: {
  template: EvaluatorTemplate;
  span: string | undefined;
  decisionModel: string;
}): TemplateStart {
  const filled = fillTemplateQuery({ template, span });
  return {
    ref: { id: template.id, version: template.version },
    name: template.name,
    statement: filled.kind === "filled" ? filled.query : template.query,
    level: template.level,
    judge: judgeDraftOfTemplate({ judge: template.judge, decisionModel }),
    readsSpan: templateNeedsSpan(template),
  };
}

/** The editor's start for what Langy proposed: no template recorded, judged on a decision model. */
export function proposalStartOf({
  proposal,
  decisionModel,
}: {
  proposal: EvaluatorProposal;
  decisionModel: string;
}): TemplateStart {
  return {
    ref: void 0,
    name: proposal.name,
    statement: proposal.query,
    level: proposal.level,
    judge: judgeDraftOfTemplate({ judge: proposal.judge, decisionModel }),
    readsSpan: false,
  };
}

/** A saved evaluator as the gallery lists it, with the online evaluations that run it. */
export type SavedEvaluatorEntry = Readonly<{
  id: string;
  name: string;
  judge: JudgeDraft;
  /** What it was saved as; absent for one the editor runs as it is and cannot write. */
  base: JudgeBase | undefined;
  /** The online evaluations that run it, by name. */
  usedBy: readonly string[];
  /** The first of those with a query, whose statement and level a new one starts from. */
  statement: string | undefined;
  level: EvaluatorTemplate["level"] | undefined;
}>;

type MonitorRow = Readonly<{
  name: string;
  evaluatorId?: string | null | undefined;
  query?: string | null | undefined;
  level?: string | null | undefined;
}>;

function templateLevelOf(level: string | null | undefined): EvaluatorTemplate["level"] | undefined {
  return level === "trace" || level === "conversation" ? level : void 0;
}

/** How a new evaluation runs an evaluator: a judge to write, one kept as it is, or none. */
function startJudgesOf({
  evaluator,
  notSetUp,
}: {
  evaluator: SavedEvaluatorRow;
  notSetUp: readonly string[];
}): readonly Pick<SavedEvaluatorEntry, "judge" | "base">[] {
  const reading = judgeOfEvaluator(evaluator);
  if (reading.kind === "editable") return [{ judge: reading.judge, base: reading.base }];
  const type = configuredTypeOf(evaluator.config);
  const canRun =
    evaluator.type === "evaluator" &&
    findEvaluatorDefinitions(type).length > 0 &&
    canRunOnTraces(evaluator) &&
    !notSetUp.includes(type);
  if (!canRun) return [];
  const saved = savedEvaluatorOf(evaluator);
  return [{ judge: { ...DEFAULT_JUDGE, engine: "specialised", saved }, base: undefined }];
}

/**
 * The project's evaluators a new evaluation can run, most used first, then by name: the ones the
 * editor writes, and saved ready-made checks as they are. Workflows are picked in How to judge.
 */
export function savedEvaluatorEntriesOf({
  evaluators,
  monitors,
  notSetUp,
}: {
  evaluators: readonly SavedEvaluatorRow[];
  monitors: readonly MonitorRow[];
  /** The checks that judge nothing here, by type. */
  notSetUp: readonly string[];
}): SavedEvaluatorEntry[] {
  const entries: SavedEvaluatorEntry[] = [];
  for (const evaluator of evaluators) {
    const [start] = startJudgesOf({ evaluator, notSetUp });
    if (!start) continue;
    const runs = monitors.filter((monitor) => monitor.evaluatorId === evaluator.id);
    const withQuery = runs.find((monitor) => monitor.query && templateLevelOf(monitor.level));
    entries.push({
      id: evaluator.id,
      name: evaluator.name,
      ...start,
      usedBy: runs.map((monitor) => monitor.name),
      statement: withQuery?.query ?? void 0,
      level: templateLevelOf(withQuery?.level),
    });
  }
  return entries.toSorted(
    (a, b) => b.usedBy.length - a.usedBy.length || a.name.localeCompare(b.name),
  );
}

/** The saved evaluators whose name, or an online evaluation running them, holds every word. */
export function savedEvaluatorsShownOf({
  entries,
  search,
}: {
  entries: readonly SavedEvaluatorEntry[];
  search: string;
}): SavedEvaluatorEntry[] {
  const words = search
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  if (words.length === 0) return [...entries];
  return entries.filter((entry) => {
    const text = [entry.name, ...entry.usedBy].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/**
 * The editor's start for a saved evaluator: its judge, reused on save while it is unchanged. One
 * the editor cannot write is the judge itself, so Save runs it as it is.
 */
export function savedEvaluatorStartOf(entry: SavedEvaluatorEntry): TemplateStart {
  return {
    ref: void 0,
    name: entry.name,
    statement: entry.statement,
    level: entry.level,
    judge: entry.judge,
    readsSpan: false,
    ...(entry.base ? { reuse: { evaluatorId: entry.id, base: entry.base } } : {}),
  };
}

/** The gallery's address naming the draft this tab holds the description under, for Back. */
export function describedHrefOf({
  listHref,
  draftId,
}: {
  listHref: string;
  draftId: string;
}): string {
  return `${listHref}/templates?${new URLSearchParams({ draft: draftId }).toString()}`;
}

/** The editor address for a saved evaluator. */
export function savedEvaluatorEditorHrefOf({
  listHref,
  evaluatorId,
}: {
  listHref: string;
  evaluatorId: string;
}): string {
  return `${listHref}/new?${new URLSearchParams({ evaluator: evaluatorId }).toString()}`;
}

/** The editor address for what Langy proposed, named by the id this tab holds it under. */
export function proposalEditorHrefOf({
  listHref,
  proposalId,
}: {
  listHref: string;
  proposalId: string;
}): string {
  return `${listHref}/new?${new URLSearchParams({ proposal: proposalId }).toString()}`;
}

/** Whether a statement still holds the span slot a template left to fill. */
export function hasSpanSlot(statement: string): boolean {
  return templateNeedsSpan({ query: statement });
}

/** The statement with its span slot filled by the name picked. */
export function withSpanFilled({ statement, span }: { statement: string; span: string }): string {
  const filled = fillTemplateQuery({ template: { query: statement }, span });
  return filled.kind === "filled" ? filled.query : statement;
}

/**
 * The decision model a template's judge starts on: LangWatch's hosted one, else the first that
 * may be chosen for a person. Empty when every model is only for a pick, so Save asks for one.
 */
export function templateDecisionModelOf(
  models: readonly Pick<DecisionModelOption, "value" | "onlyIfPicked">[],
): string {
  if (models.length === 0) return HOSTED_DECISION_MODEL.value;
  const hosted = models.find((model) => model.value === HOSTED_DECISION_MODEL.value);
  return (hosted ?? models.find((model) => !model.onlyIfPicked))?.value ?? "";
}
