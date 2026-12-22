/**
 * The template gallery as the New online evaluation page reads it: the use cases and Security it
 * lists, the search across all of them and each card's words. Pure. ADR-265.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import {
  EVALUATOR_TEMPLATE_USE_CASES,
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

/** What the editor opens with when it starts from a template: unsaved, the template recorded. */
export type TemplateStart = Readonly<{
  ref: EvaluatorTemplateRef;
  templateName: string;
  name: string;
  statement: string;
  level: EvaluatorTemplate["level"];
  judge: JudgeDraft;
  /** Whether the template reads one tool span, so the editor offers the names to pick. */
  readsSpan: boolean;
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
    templateName: template.name,
    name: template.name,
    statement: filled.kind === "filled" ? filled.query : template.query,
    level: template.level,
    judge: judgeDraftOfTemplate({ judge: template.judge, decisionModel }),
    readsSpan: templateNeedsSpan(template),
  };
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
