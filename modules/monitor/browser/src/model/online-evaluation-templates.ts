/**
 * The template gallery as the New online evaluation page reads it: the use cases and Security it
 * lists, the search across all of them, each card's words and what Turn on sends. Pure. ADR-265.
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
import { templateSpanPickOf } from "@langwatch/monitor-contract";

import { HOSTED_DECISION_MODEL } from "./decision-models.ts";
import {
  ENGINE_CHOICES,
  judgeDraftOfTemplate,
  type JudgeDraft,
} from "./online-evaluation-judge.ts";

/** The use cases as the gallery names them. */
export const USE_CASE_LABELS: Readonly<Record<EvaluatorTemplateUseCase, string>> = {
  support: "Customer support agent",
  voice: "Inbound voice agent",
  knowledge: "Knowledge assistant",
  copilot: "Analytics copilot",
  financial: "Regulated financial assistant",
  back_office: "Back-office workflow agent",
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

/** The rail's entries: All templates, each use case with a template, then Security. */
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

/** The templates the gallery shows: a search looks across every section, else the section's. */
export function templatesShownOf({
  templates,
  section,
  search,
}: {
  templates: readonly EvaluatorTemplate[];
  section: GallerySection;
  search: string;
}): readonly EvaluatorTemplate[] {
  const words = search.trim().toLowerCase();
  if (words.length === 0) return templates.filter((template) => isInSection({ template, section }));
  return templates.filter((template) =>
    `${template.name} ${template.question}`.toLowerCase().includes(words),
  );
}

/** Where a search hit is listed: its use cases, then Security. */
export function sectionsLineOf(template: EvaluatorTemplate): string {
  const names = template.useCases.map((useCase) => USE_CASE_LABELS[useCase]);
  return [...names, ...(template.security ? ["Security"] : [])].join(", ");
}

/** The engine chip, named as the editor's engine picker names it. */
export function engineLabelOf(judge: EvaluatorTemplateJudge): string {
  return ENGINE_CHOICES.find((choice) => choice.kind === judge.engine)?.label ?? judge.engine;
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

/** One template as Turn on sends it. */
export type TemplatePick = Readonly<{ templateId: string; span?: string }>;

/**
 * What Turn on does with the ticked templates: the picks it sends, and the templates whose span
 * is not one name the project sent, which open in the editor to pick it.
 */
export type TurnOnPlan = Readonly<{
  picks: readonly TemplatePick[];
  needsSpan: readonly EvaluatorTemplate[];
}>;

export function turnOnPlanOf({
  ticked,
  spanNames,
}: {
  ticked: readonly EvaluatorTemplate[];
  /** The tool span names of the last 7 days; read only when a ticked template needs a span. */
  spanNames: readonly Readonly<{ name: string }>[];
}): TurnOnPlan {
  const picks: TemplatePick[] = [];
  const needsSpan: EvaluatorTemplate[] = [];
  for (const template of ticked) {
    if (!templateNeedsSpan(template)) {
      picks.push({ templateId: template.id });
      continue;
    }
    const pick = templateSpanPickOf(spanNames);
    if (pick.kind === "fill") picks.push({ templateId: template.id, span: pick.span });
    else needsSpan.push(template);
  }
  return { picks, needsSpan };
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

/** The notice Turn on ends on, naming how many went live. */
export function turnedOnTitleOf(count: number): string {
  return count === 1 ? "1 online evaluation turned on" : `${count} online evaluations turned on`;
}

/** The line under that notice for the templates left out because they need a span. */
export function needsSpanLineOf(templates: readonly EvaluatorTemplate[]): string | undefined {
  if (templates.length === 0) return undefined;
  const names = templates.map((template) => template.name).join(", ");
  const verb = templates.length === 1 ? "needs" : "need";
  return `${names} ${verb} a span to read. Open it from Templates to pick one.`;
}
