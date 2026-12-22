/**
 * The template gallery as the New online evaluation page reads it: the use cases and Security it
 * lists, the search across all of them and each card's words. Pure. ADR-265.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import {
  EVALUATOR_TEMPLATE_USE_CASES,
  evaluatorProposalSchema,
  type EvaluatorProposal,
  fillTemplateQuery,
  templateNeedsSpan,
  type EvaluatorTemplate,
  type EvaluatorTemplateJudge,
  type EvaluatorTemplateRef,
  type EvaluatorTemplateUseCase,
} from "@langwatch/evaluator-contract";

import { HOSTED_DECISION_MODEL } from "./decision-models.ts";
import {
  ENGINE_CHOICES,
  judgeDraftOfTemplate,
  judgeOfEvaluator,
  type JudgeBase,
  type JudgeDraft,
} from "./online-evaluation-judge.ts";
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

/** What the gallery's left rail picks: every template, one use case or Security. */
export type GallerySection = "all" | "security" | EvaluatorTemplateUseCase;

export type GallerySectionEntry = Readonly<{
  section: GallerySection;
  label: string;
  count: number;
}>;

/** Whether a template is listed under the section. */
export function isInSection({
  template,
  section,
}: {
  template: EvaluatorTemplate;
  section: GallerySection;
}): boolean {
  if (section === "all") return true;
  if (section === "security") return template.security;
  return template.useCases.includes(section);
}

/** The rail's entries: All templates, then each use case with a template and Security last. */
export function gallerySectionsOf(
  templates: readonly EvaluatorTemplate[],
): readonly GallerySectionEntry[] {
  const count = (section: GallerySection) =>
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
  ];
}

/** A section name read from the address; anything else is All templates. */
export function gallerySectionOf(value: string | undefined): GallerySection {
  if (value === "security") return "security";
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
  section: GallerySection;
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
  const label = ENGINE_CHOICES.find((choice) => choice.kind === judge.engine)?.label;
  const badge = engineBadgeOfKind(judge.engine);
  return { name: label ?? badge.name, palette: badge.palette };
}

/** How a new online evaluation starts, as the page's tabs name it. */
export type GalleryTab = "templates" | "evaluators" | "describe";

/** The tab the address names; templates when it names none. */
export function galleryTabOf(value: string | undefined): GalleryTab {
  return value === "evaluators" || value === "describe" ? value : "templates";
}

/** What the catalogue starts: an online evaluation, or a guardrail (opens on Security). */
export type GalleryMode = "online" | "guardrail";

/** The mode the address names; an online evaluation when it names none. */
export function galleryModeOf(value: string | undefined): GalleryMode {
  return value === "guardrail" ? "guardrail" : "online";
}

/** Where the catalogue opens in a mode; a guardrail opens on the Security section. */
export function catalogueHrefOf({ listHref, mode }: { listHref: string; mode: GalleryMode }) {
  const base = `${listHref}/templates`;
  return mode === "guardrail" ? `${base}?mode=guardrail&use=security` : base;
}

/** The header's name for what the catalogue starts. */
export function galleryTitleOf(mode: GalleryMode): string {
  return mode === "guardrail" ? "New guardrail" : "New online evaluation";
}

/** A saved evaluator's engine chip; PII detection and topic clustering read as their own kind. */
export function savedEngineChipOf(judge: JudgeDraft): EngineBadge {
  const kind = judge.engine ?? "llm_judge";
  const label = ENGINE_CHOICES.find((choice) => choice.kind === kind)?.label ?? "Evaluator";
  if (kind === "pii") return { name: label, palette: "pink" };
  if (kind === "topics") return { name: label, palette: "cyan" };
  return { name: label, palette: engineBadgeOfKind(kind).palette };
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

/** The `proposal` address value: the proposal as base64url JSON, so a reload keeps it. */
export function proposalParamOf(proposal: EvaluatorProposal): string {
  const bytes = new TextEncoder().encode(JSON.stringify(proposal));
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** The proposal an address carries; undefined when it is not one. */
export function proposalFromParam(param: string): EvaluatorProposal | undefined {
  try {
    const binary = atob(param.replaceAll("-", "+").replaceAll("_", "/"));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const parsed = evaluatorProposalSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    return parsed.success ? parsed.data : void 0;
  } catch {
    return void 0;
  }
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

/** The editor address for what Langy proposed. */
export function proposalEditorHrefOf({
  listHref,
  proposal,
}: {
  listHref: string;
  proposal: EvaluatorProposal;
}): string {
  const params = new URLSearchParams({ proposal: proposalParamOf(proposal) });
  return `${listHref}/new?${params.toString()}`;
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

/** The decision model a template's judge starts on: LangWatch's hosted one, else the first. */
export function templateDecisionModelOf(models: readonly Readonly<{ value: string }>[]): string {
  const hosted = models.find((model) => model.value === HOSTED_DECISION_MODEL.value);
  return (hosted ?? models[0])?.value ?? HOSTED_DECISION_MODEL.value;
}
