/** The dashboards catalogue: the question tree, every widget and every template. */

export { preloadedTemplatesFor } from "./model/catalogue-boards.ts";
export { GALLERY_TEMPLATES, GALLERY_VARIANTS, stackWidgets } from "./model/catalogue-gallery.ts";
export {
  CODING_PICKER_QUESTIONS,
  PICKER_QUESTIONS,
  PICKER_SECTIONS,
  type PickerBranch,
  pickerPool,
  type PickerQuestion,
  type PickerSection,
  pickerSections,
  pickerWidgets,
} from "./model/catalogue-picker.ts";
export {
  CODING_PICKER_RANKING,
  PICKER_RANKING,
  RETIRED_PICKER_WIDGETS,
} from "./model/picker-ranking.ts";
export { CATALOGUE_WIDGET_BUILDS, type CatalogueWidgetBuild } from "./widgets/index.ts";
export { LAST_CHANGE_SQL, VERSION_PASS_RATES_SQL } from "./widgets/agent-kind-queries.ts";
export {
  CHANGES_SQL,
  DOCUMENT_COST_HALVES_SQL,
  DOCUMENT_COST_TREND_SQL,
  OUTCOMES_SEEN_SQL,
  RESOLVED_TREND_SQL,
} from "./widgets/flight-deck-costs-queries.ts";
export { HEALTH_FIELDS } from "./widgets/trust-queries.ts";
export { HEALTH_REPORT, SHARE_PCT } from "./widgets/trust-widgets-code.ts";
export { CATALOGUE_WIDGET_ACTIONS } from "./model/catalogue-widget-actions.ts";
export {
  catalogueWidgetActions,
  IMPLEMENTED_WIDGET_IDS,
  implementedWidget,
} from "./model/widget-implementations.ts";
export {
  AGENT_KIND_CHIP_LABELS,
  AGENT_KIND_LABELS,
  AGENT_KINDS,
  PERSONA_LABELS,
  PERSONAS,
  QUESTION_TYPE_LABELS,
  QUESTION_TYPES,
  TRUNK_PITCHES,
  TRUNK_QUESTIONS,
  TRUNKS,
} from "./model/catalogue-labels.ts";
export type {
  AgentKind,
  CatalogueScope,
  Persona,
  QuestionType,
  Trunk,
} from "./model/catalogue-labels.ts";
export {
  CATALOGUE_TEMPLATES,
  type CatalogueTemplate,
  focusTemplateId,
  TEMPLATE_VARIANTS,
  type TemplateArea,
  templateArea,
  templateForKind,
  templateSetupNeeds,
  templatesInArea,
  templateWidgetGaps,
} from "./model/catalogue-templates.ts";
export {
  CATALOGUE_WIDGETS,
  type CatalogueBuild,
  type CatalogueWidget,
  isCodingWidget,
} from "./model/catalogue-widgets.ts";
export {
  DATA_REQUIREMENTS,
  type DataRequirement,
  type RequirementKind,
} from "./model/data-requirements.ts";
export {
  QUESTION_BRANCHES,
  type QuestionBranch,
  QUESTION_TREE,
  type TreeQuestion,
} from "./model/question-tree.ts";
