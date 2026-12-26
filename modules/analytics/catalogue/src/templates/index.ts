/** Board templates: ready boards of stored widgets a member starts a dashboard from. */

import { GALLERY_TEMPLATES } from "../catalogue/index.ts";
import type { BoardTemplate } from "./model/board-template.ts";

export type {
  BoardTemplate,
  BoardTemplateId,
  BoardTemplateWidget,
  TemplateProgress,
} from "./model/board-template.ts";
export {
  BUCKETS,
  COMPLETENESS,
  DATES,
  GAP_BRIDGE,
  MARK_HOVER,
  NUMBERS,
  RIGHT_AXIS_WIDTH,
  SERIES_CHART,
  SPENT_HINT,
} from "./model/widget-code-parts.ts";

/** Every template the gallery offers: the catalogue's, the ones that can be made first. */
export const BOARD_TEMPLATES: readonly BoardTemplate[] = GALLERY_TEMPLATES;
