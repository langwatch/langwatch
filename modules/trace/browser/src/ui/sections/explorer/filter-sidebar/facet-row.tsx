import { CheckboxCard, Box, chakra, HStack, Icon, Text } from "@langwatch/design-system/primitives";
import { type FacetDisplayState, isGroupedState } from "@langwatch/trace-contract";
import { Ban, Minus } from "lucide-react";
import { memo, useCallback } from "react";

import { type FacetItem } from "../../../../behavior/explorer/filter-sidebar/types.ts";
import { useFacetHoverStore } from "../../../../features/facet/behavior/facet-hover.store.ts";
import {
  InGroupLabel,
  inGroupStateLabel,
  inGroupTitle,
} from "../../../elements/explorer/filter-sidebar/in-group-label.tsx";
import { formatCount, paletteFromColor } from "./utils.ts";

const MIN_VISIBLE_FILL_PCT = 4;

function facetCheckedState(state: FacetDisplayState): boolean | "indeterminate" {
  if (state === "include") return true;
  if (state === "exclude") return "indeterminate";
  return false;
}

function facetStateLabel(state: FacetDisplayState): string {
  if (state === "include") return "included";
  if (state === "exclude") return "excluded";
  if (isGroupedState(state)) return inGroupStateLabel(state);
  return "click to include";
}

function orbOpacityFor({ dimmed, isActive }: { dimmed?: boolean; isActive: boolean }): number {
  if (!dimmed) return 1;
  return isActive ? 0.9 : 0.6;
}

export const FacetRow = memo(function FacetRow({
  item,
  state,
  maxCount,
  onToggle,
  onExclude,
  field,
}: {
  item: FacetItem;
  state: FacetDisplayState;
  maxCount: number;
  /** Row-body click: include a neutral value, or clear an active one. */
  onToggle: (value: string) => void;
  /** Trailing `−` click: exclude (`NOT field:value`), or clear if already
   * excluded. Lets users exclude in one deliberate click instead of
   * cycling include → exclude. */
  onExclude: (value: string) => void;
  /** Field name (e.g. "status", "model") — used to broadcast hover so
   * the matching search-bar chip can highlight. */
  field?: string;
}) {
  // Synthetic rows have no real count yet — render with zero fill so they
  // don't look like "0 matches" while we're still waiting on the real
  // descriptors. Once real data lands the row gets a count + bar.
  const fillPct =
    !item.synthetic && item.countState !== "pending" && maxCount > 0
      ? Math.max((item.count / maxCount) * 100, item.count > 0 ? MIN_VISIBLE_FILL_PCT : 0)
      : 0;

  const isInclude = state === "include";
  const isExclude = state === "exclude";
  const isGrouped = isGroupedState(state);
  const isActive = isInclude || isExclude;

  const palette = isExclude ? "red" : paletteFromColor(item.dotColor);
  const orbOpacity = orbOpacityFor({ dimmed: item.dimmed, isActive });

  const checkedState = facetCheckedState(state);
  const ariaLabel = `${item.label} — ${facetStateLabel(state)}`;

  const subtleBg = `${palette}.subtle`;
  const solidBar = `${palette}.solid`;

  const setHoveredFacet = useFacetHoverStore((s) => s.setHoveredFacet);
  const clearHover = useFacetHoverStore((s) => s.clearHover);
  // Hovering a row highlights the matching search-bar chip (and vice
  // versa) for this single (field, value) pair. Bound to the wrapper so
  // hovering the trailing `−` keeps the highlight lit too.
  const handleMouseEnter = useCallback(() => {
    if (!field) return;
    // Pass the facet's own palette so the cross-highlight paints in its
    // identity colour, not a blanket blue. Use the dot's palette (not the
    // exclude-red) so the highlight matches the value's dot.
    setHoveredFacet({
      field,
      value: item.value,
      palette: paletteFromColor(item.dotColor),
    });
  }, [field, item.value, item.dotColor, setHoveredFacet]);
  const handleMouseLeave = useCallback(() => clearHover(), [clearHover]);

  return (
    // `fieldset` + `data-group` lets the trailing exclude reveal itself on
    // hover of the whole row. The exclude is its own flex element AFTER the
    // count (a separate-but-joined slot), not an overlay on the count.
    <Box
      as="fieldset"
      data-group
      position="relative"
      width="full"
      minWidth={0}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      // Brighten the exclude on row hover. A descendant selector on the
      // parent's `_hover` (the pattern the orb uses) — `_groupHover` here would
      // need `className="group"`, which this row doesn't set, so it never fired.
      // Its slot is reserved (fixed width) so hovering never shifts the row.
      _hover={{
        "& [data-facet-exclude]": { opacity: 0.65 },
      }}
    >
      <HStack gap={0.5} align="center" width="full">
        <CheckboxCard.Root
          unstyled
          checked={checkedState}
          onCheckedChange={() => onToggle(item.value)}
          display="block"
          position="relative"
          flex={1}
          minWidth={0}
          paddingY={1}
          // Internal x-padding so the dot + label + count breathe inside the
          // row's hover / selected background instead of jamming its edges.
          paddingLeft={1.5}
          paddingRight={1.5}
          cursor="pointer"
          textAlign="left"
          borderRadius="md"
          overflow="hidden"
          background={isActive ? subtleBg : "transparent"}
          borderWidth={0}
          title={isGrouped ? inGroupTitle(state) : undefined}
          data-state={state}
          data-facet-field={field}
          data-facet-value={item.value}
          transition="background 120ms ease"
          _hover={{
            background: isActive ? subtleBg : "bg.muted",
            "& [data-facet-orb]": { opacity: 1 },
          }}
          _focusVisible={{
            outline: "2px solid",
            outlineColor: "blue.focusRing",
            outlineOffset: "-2px",
          }}
        >
          <CheckboxCard.HiddenInput aria-label={ariaLabel} />
          {/* Count bar — a thin underline whose width encodes relative volume.
              Sits flush at the bottom so it never competes with the label. */}
          <Box
            position="absolute"
            bottom={0}
            left={0}
            width={`${fillPct}%`}
            height="2px"
            bg={solidBar}
            opacity={item.dimmed ? 0.3 : 0.5}
            pointerEvents="none"
            transition="width 120ms ease"
          />
          <HStack gap={1.5} position="relative" minWidth={0} zIndex={1}>
            <Box
              data-facet-orb
              width="7px"
              height="7px"
              borderRadius="full"
              bg={solidBar}
              opacity={orbOpacity}
              flexShrink={0}
              transition="opacity 120ms ease"
            />
            <Text
              textStyle="xs"
              fontWeight={isActive ? "600" : "500"}
              truncate
              flex={1}
              minWidth={0}
              color={isActive ? "fg" : "fg.muted"}
              textDecoration={isExclude ? "line-through" : undefined}
            >
              {item.label}
            </Text>
            {isGrouped && <InGroupLabel />}
            {!item.synthetic && item.countState !== "pending" && (
              <Text
                data-facet-count
                textStyle="xs"
                color="fg.subtle"
                fontWeight={isActive ? "600" : "400"}
                flexShrink={0}
                fontVariantNumeric="tabular-nums"
                opacity={item.countState === "stale" ? 0.4 : 1}
                transition="opacity 120ms ease"
              >
                {formatCount(item.count)}
              </Text>
            )}
          </HStack>
        </CheckboxCard.Root>
        {/* Exclude affordance — its own element at the END of the line, after
            the count (a separate but joined slot, never overlaying the count).
            Its width is always reserved so the layout is stable; the glyph is
            hidden at rest, fades in on row hover, and stays solid (as a `Ban`
            ∅, in red) while the value is excluded. Sibling of the checkbox card, not a
            child — you can't nest a <button> inside the row's <button>. */}
        <ExcludeButton label={item.label} state={state} onClick={() => onExclude(item.value)} />
      </HStack>
    </Box>
  );
});

/** The exclude button's words: what a click does, read from the same state the click reads. */
function excludeButtonWords({ label, state }: { label: string; state: FacetDisplayState }): {
  ariaLabel: string;
  title: string;
  pressed: boolean | undefined;
} {
  if (state === "exclude") {
    return { ariaLabel: `Stop excluding ${label}`, title: "Stop excluding", pressed: true };
  }
  // A click removes a negated term from its group, which can widen or narrow what it hides.
  if (state === "grouped-exclude") {
    return {
      ariaLabel: `Remove ${label} from the group`,
      title: "Remove from the group",
      pressed: undefined,
    };
  }
  return { ariaLabel: `Exclude ${label}`, title: "Exclude (NOT)", pressed: false };
}

/** The trailing exclude button: it says what a click does. */
function ExcludeButton({
  label,
  state,
  onClick,
}: {
  label: string;
  state: FacetDisplayState;
  onClick: () => void;
}) {
  const excluded = state === "exclude";
  const words = excludeButtonWords({ label, state });
  return (
    <chakra.button
      type="button"
      aria-label={words.ariaLabel}
      title={words.title}
      aria-pressed={words.pressed}
      data-facet-exclude
      flexShrink={0}
      // Reserved fixed slot at the end of the line, after the count — a
      // distinct, always-present element (faint at rest, brighter on row
      // hover, solid red `Ban` while excluded). Reserved so it never shifts
      // the row; the label flex-grows so the count + this sit at the right.
      width="20px"
      height="22px"
      display="flex"
      alignItems="center"
      justifyContent="center"
      borderRadius="sm"
      background="transparent"
      border="none"
      cursor="pointer"
      color={excluded ? "red.fg" : "fg.subtle"}
      opacity={excluded ? 1 : 0.3}
      transition="opacity 120ms ease, color 120ms ease, background 120ms ease"
      _hover={{ color: "red.fg", opacity: 1, background: "red.subtle" }}
      _focusVisible={{
        opacity: 1,
        color: "red.fg",
        outline: "2px solid",
        outlineColor: "red.focusRing",
        outlineOffset: "1px",
      }}
      onClick={onClick}
    >
      <Icon boxSize="13px">{excluded ? <Ban /> : <Minus />}</Icon>
    </chakra.button>
  );
}
