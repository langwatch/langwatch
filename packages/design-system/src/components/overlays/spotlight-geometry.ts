/**
 * Where a tour lights the page and where its words stand, in viewport pixels.
 * @see packages/design-system/specs/spotlight-tour.feature
 */
export type SpotlightPoint = Readonly<{ x: number; y: number }>;
export type SpotlightRect = SpotlightPoint & Readonly<{ w: number; h: number }>;

type View = Readonly<{ innerWidth: number; innerHeight: number }>;

const PADDING = 8;
const EDGE = 8;
const GAP = 14;
/** Room for two lines of words and the buttons. */
const CAPTION_HEIGHT = 150;

/** The part with a little air around it, cut to what the window shows. */
export function litRectOf({
  box,
  view,
}: {
  box: Readonly<{ left: number; top: number; right: number; bottom: number }>;
  view: View;
}): SpotlightRect {
  const x = Math.max(EDGE, box.left - PADDING);
  const y = Math.max(EDGE, box.top - PADDING);
  return {
    x,
    y,
    w: Math.max(0, Math.min(view.innerWidth - EDGE, box.right + PADDING) - x),
    h: Math.max(0, Math.min(view.innerHeight - EDGE, box.bottom + PADDING) - y),
  };
}

/** Beside the part where there is room, else below, above, or in its lower corner. */
export function captionPointOf({
  spot,
  view,
  width,
}: {
  spot: SpotlightRect;
  view: View;
  width: number;
}): SpotlightPoint {
  const maxX = Math.max(EDGE, view.innerWidth - width - EDGE);
  const maxY = Math.max(EDGE, view.innerHeight - CAPTION_HEIGHT - EDGE);
  const right = spot.x + spot.w + GAP;
  const left = spot.x - GAP - width;
  const top = Math.min(spot.y, maxY);
  if (right <= maxX) return { x: right, y: top };
  if (left >= EDGE) return { x: left, y: top };

  const x = Math.min(spot.x, maxX);
  const below = spot.y + spot.h + GAP;
  const above = spot.y - GAP - CAPTION_HEIGHT;
  if (below <= maxY) return { x, y: below };
  if (above >= EDGE) return { x, y: above };
  return { x: Math.min(spot.x + spot.w - width - GAP, maxX), y: maxY - GAP };
}
