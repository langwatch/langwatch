/**
 * The template gallery as the New online evaluation page reads it: the use cases and Security it
 * lists, the search across all of them and each card's words. Pure. ADR-265.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import {
  EVALUATOR_TEMPLATE_USE_CASES,
  type EvaluatorProposal,
  fillTemplateQuery,
  templateNeedsSpan,
  type EvaluatorTemplate,
  type EvaluatorTemplateJudge,
  type EvaluatorTemplateRef,
  type EvaluatorTemplateUseCase,
} from "@langwatch/evaluator-contract";
import {
  ENGINE_CHOICES,
  DEFAULT_JUDGE,
  engineTileOf,
  isExactCheck,
  type JudgeBase,
  type JudgeDraft,
  judgeDraftOfTemplate,
  judgeOfEvaluator,
} from "@langwatch/monitor-contract/draft";

import { type DecisionModelOption, HOSTED_DECISION_MODEL } from "./decision-models.ts";
import { engineBadgeOfKind, type EngineBadge } from "./online-evaluation-results-words.ts";

/** The use cases as the gallery names them. */
export const USE_CASE_LABELS: Readonly<Record<EvaluatorTemplateUseCase, string>> = {
  support: "Customer support agent",
  voice: "Inbound voice agent",
  knowledge: "Knowledge assistant",
  copilot: "Analytics copilot",
  financial: "Regulated financial assistant",
  workflow: "Workflow automation agent",
  coding: "Internal coding agents",
  sales: "Sales and lead qualification",
};

/** A group of templates in the left rail: every one, one use case or Security. */
export type TemplateSection = "all" | "security" | EvaluatorTemplateUseCase;

/** What the gallery's left rail picks: a group of templates, or the project's own evaluators. */
export type GallerySection = TemplateSection | "evaluators";

export type GallerySectionEntry = Readonly<{
  section: GallerySection;
  label: string;
  /** How many it lists; undefined until they are read. */
  count: number | undefined;
}>;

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

/** The rail's entries: All templates, each use case with a template, Security, Your evaluators. */
export function gallerySectionsOf({
  templates,
  evaluatorCount,
}: {
  templates: readonly EvaluatorTemplate[];
  evaluatorCount: number | undefined;
}): readonly GallerySectionEntry[] {
  const count = (section: TemplateSection) =>
    templates.filter((template) => isInSection({ template, section })).length;
  const useCases = EVALUATOR_TEMPLATE_USE_CASES.map((useCase) => ({
    section: useCase,
    label: USE_CASE_LABELS[useCase],
    count: count(useCase),
  })).filter((entry) => entry.count > 0);
  return [
    { section: "all", label: "All templates", count: templates.length },
    ...useCases,
    { section: "security", label: "Security", count: count("security") },
    { section: "evaluators", label: "Your evaluators", count: evaluatorCount },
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

/** Where a template is listed: its use cases, then Security. */
export function sectionNamesOf(template: EvaluatorTemplate): readonly string[] {
  const names = template.useCases.map((useCase) => USE_CASE_LABELS[useCase]);
  return [...names, ...(template.security ? ["Security"] : [])];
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

/** How a new online evaluation starts, as the page's tabs name it. */
export type GalleryTab = "templates" | "describe";

/** The tab the address names; templates when it names none. */
export function galleryTabOf(value: string | undefined): GalleryTab {
  return value === "describe" ? value : "templates";
}

/** A saved evaluator's engine chip; some specialised ones read as their own kind. */
export function savedEngineChipOf(judge: JudgeDraft): EngineBadge {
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

export function levelLabelOf(template: EvaluatorTemplate): string {
  return template.level === "conversation" ? "Conversation" : "Trace";
}

/** What one run answers. */
export function resultLabelOf(judge: EvaluatorTemplateJudge): string {
  if (judge.engine === "code") return "Pass or fail";
  if (judge.engine === "query") {
    return judge.resultType === "score" ? "Score" : "Matched or no match";
  }
  if (judge.resultType === "score") return "Score";
  if (judge.resultType === "category") return "Category";
  return "Pass or fail";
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
  /** Where it came from, as the editor's badge says it. */
  origin: string;
  name: string;
  statement: string | undefined;
  level: EvaluatorTemplate["level"] | "batch" | undefined;
  judge: JudgeDraft;
  /** Whether the template reads one tool span, so the editor offers the names to pick. */
  readsSpan: boolean;
  reuse?: Readonly<{ evaluatorId: string; base: JudgeBase }>;
}>;

/** The address that opens the topic clustering start; other pages link to it. */
export const TOPIC_CLUSTERING_TEMPLATE_ID = "topic-clustering";

/** Topic clustering, ready to save: a batch of traces, grouped by the project's topic models. */
export const TOPIC_CLUSTERING_START: TemplateStart = {
  ref: void 0,
  origin: "From template: Topic clustering",
  name: "Topics",
  statement: [
    "SELECT TraceId,",
    "  CapturedInput AS input",
    "FROM traces",
    "WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)}",
    "  AND OccurredAt < {dashboard_context_period_end:DateTime64(3)}",
  ].join("\n"),
  level: "batch",
  judge: { ...DEFAULT_JUDGE, engine: "topics" },
  readsSpan: false,
};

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
    origin: `From template: ${template.name}`,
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
    origin: "Proposed by Langy",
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
  base: JudgeBase;
  /** The online evaluations that run it, by name. */
  usedBy: readonly string[];
  /** The first of those with a query, whose statement and level a new one starts from. */
  statement: string | undefined;
  level: EvaluatorTemplate["level"] | undefined;
}>;

type EvaluatorRow = Readonly<{
  id: string;
  name: string;
  type: string;
  config: unknown;
  engine?: unknown;
  workflowId?: string | null;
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

/** The project's evaluators the editor can write, most used first, then by name. */
export function savedEvaluatorEntriesOf({
  evaluators,
  monitors,
}: {
  evaluators: readonly EvaluatorRow[];
  monitors: readonly MonitorRow[];
}): SavedEvaluatorEntry[] {
  const entries: SavedEvaluatorEntry[] = [];
  for (const evaluator of evaluators) {
    const reading = judgeOfEvaluator(evaluator);
    if (reading.kind !== "editable") continue;
    const runs = monitors.filter((monitor) => monitor.evaluatorId === evaluator.id);
    const withQuery = runs.find((monitor) => monitor.query && templateLevelOf(monitor.level));
    entries.push({
      id: evaluator.id,
      name: evaluator.name,
      judge: reading.judge,
      base: reading.base,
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

/** The editor's start for a saved evaluator: its judge, reused on save while it is unchanged. */
export function savedEvaluatorStartOf(entry: SavedEvaluatorEntry): TemplateStart {
  return {
    ref: void 0,
    origin: `Reuses evaluator: ${entry.name}`,
    name: entry.name,
    statement: entry.statement,
    level: entry.level,
    judge: entry.judge,
    readsSpan: false,
    reuse: { evaluatorId: entry.id, base: entry.base },
  };
}

/** The address of Describe it, naming the draft this tab holds the description under. */
export function describeHrefOf({
  listHref,
  draftId,
}: {
  listHref: string;
  draftId: string;
}): string {
  return `${listHref}/templates?${new URLSearchParams({ tab: "describe", draft: draftId }).toString()}`;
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
