import { Kbd } from "@langwatch/design-system/kbd";
import {
  Box,
  chakra,
  Flex,
  HStack,
  Icon,
  IconButton,
  Spinner,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { useFeatureFlag } from "@langwatch/feature-flag-client";
import { FrontendFlags, NOT_TARGETED } from "@langwatch/feature-flag-contract";
import type { AiActionError } from "@langwatch/trace-contract";
import { SEARCH_FIELDS } from "@langwatch/trace-contract";
import { AlertCircle, ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { editorStyles } from "../../../../behavior/editor-styles.ts";
import { useFilterStore } from "../../../../behavior/explorer.store.ts";
import { usePreviewTracesActive } from "../../../../behavior/explorer/onboarding/use-preview-traces-active.ts";
import { setFilterChipLabels } from "../../../../behavior/explorer/search-bar/filter-highlight.ts";
import { registerInstantEvalRoute } from "../../../../behavior/langy/instant-eval-route.bridge.ts";
import { useLangyStore } from "../../../../behavior/langy/langy.store.ts";
import { getTraceDrawer } from "../../../../behavior/trace-drawer.ts";
import { useOptionalTraceHost } from "../../../../behavior/trace-host.ts";
import { useFloatRect } from "../../../../behavior/use-float-rect.ts";
import { useGlobalAiShortcut } from "../../../../behavior/use-global-ai-shortcut.ts";
import { useOrganizationTeamProject } from "../../../../behavior/use-organization-team-project.ts";
import { useSearchSubmitRequestStore } from "../../../../features/explorer/behavior/search-submit-request.store.ts";
import { useFacetHoverStore } from "../../../../features/facet/behavior/facet-hover.store.ts";
import { useTraceFacets } from "../../../../features/facet/behavior/use-trace-facets.ts";
import { useInstantEvalRunStore } from "../../../../features/instant-eval/behavior/instant-eval-run.store.ts";
import { useInstantEvalAccess } from "../../../../features/instant-eval/behavior/use-instant-eval-access.ts";
import { useInstantEvalRuns } from "../../../../features/instant-eval/behavior/use-instant-eval-runs.ts";
import {
  instantEvalChipMarks,
  isInstantEvalBusy,
} from "../../../../model/instant-eval-chip-marks.ts";
import { explainAnyError } from "../../errors/index.ts";
import { IsolatedErrorBoundary } from "../../isolated-error-boundary.tsx";
import { useModelProvidersSettings } from "../../use-model-providers-settings.ts";
import { AskAiButton } from "../ai/ask-ai-button.tsx";
import { InstantEvalConfirmDialog } from "../instant-eval-confirm-dialog.tsx";
import { InstantEvalRefusalPopover } from "../instant-eval-refusal-popover.tsx";
import { ActiveSearchEditor } from "./active-search-editor.tsx";
import { AiErrorDetails, hasAiErrorDetails } from "./error-banner-detail.tsx";
import { FloatingAiBar } from "./floating-ai-bar.tsx";
import { FloatingLangyBar } from "./floating-langy-bar.tsx";
import { InstantEvalPaymentNotice } from "./instant-eval-payment-notice.tsx";
import { PlaceholderEditor } from "./placeholder-editor.tsx";
import {
  ClearButton,
  type SearchBarStatus,
  StatusBadge,
  statusBackgroundColor,
  statusBorderColor,
} from "./search-bar-indicators.tsx";
import { SearchFallbackNotice } from "./search-fallback-notice.tsx";
import { SearchedAsNotice } from "./searched-as-notice.tsx";
import { SyntaxHelpDrawerHost } from "./syntax-help-drawer.tsx";
import { TokenValuePicker, type TokenValuePickerAnchor } from "./token-value-picker.tsx";
import { useAskLangyFromSearch } from "./use-ask-langy-from-search.ts";
import type { ValueResolver } from "./use-filter-editor.ts";
import { useInstantEvalRoute } from "./use-instant-eval-route.ts";
import { useOwnDecisionModels } from "./use-own-decision-models.ts";
import { useSubmitSearch } from "./use-submit-search.ts";

/**
 * What the bar says between Enter and the result: routing, then an Instant
 * Eval's estimate and start, so Enter is never followed by a still page.
 */
export function searchSubmitProgress({
  isRouting,
  isEstimating,
  isStarting,
}: {
  isRouting: boolean;
  isEstimating: boolean;
  isStarting: boolean;
}): string | null {
  if (isRouting) return "Searching";
  if (isEstimating) return "Estimating the Instant Eval";
  if (isStarting) return "Starting the Instant Eval";
  return null;
}

const MAX_DYNAMIC_ITEMS = 10;

type RankedValue = { value: string; count: number; label?: string };

function rankAndSlice({ values, query }: { values: readonly RankedValue[]; query: string }): {
  items: string[];
  counts: Record<string, number>;
  labels?: Record<string, string>;
} | null {
  if (values.length === 0) return null;
  const q = query.toLowerCase();
  const prefix: RankedValue[] = [];
  const contains: RankedValue[] = [];
  for (const v of values) {
    if (!q) {
      prefix.push(v);
      continue;
    }
    const lower = v.value.toLowerCase();
    // Match against the id only — never the label.
    if (lower.startsWith(q)) prefix.push(v);
    else if (lower.includes(q)) contains.push(v);
  }
  const top = [...prefix, ...contains].slice(0, MAX_DYNAMIC_ITEMS);
  if (top.length === 0) return null;
  const items = top.map((v) => v.value);
  const counts: Record<string, number> = {};
  const labels: Record<string, string> = {};
  let hasLabel = false;
  for (const v of top) {
    counts[v.value] = v.count;
    if (v.label && v.label !== v.value) {
      labels[v.value] = v.label;
      hasLabel = true;
    }
  }
  return hasLabel ? { items, counts, labels } : { items, counts };
}

export const SearchBar: React.FC = () => {
  const queryText = useFilterStore((s) => s.queryText);
  const parseError = useFilterStore((s) => s.parseError);
  const aiError = useFilterStore((s) => s.aiError);
  const setAiError = useFilterStore((s) => s.setAiError);
  const dismissParseError = useFilterStore((s) => s.dismissParseError);
  const applyQueryText = useFilterStore((s) => s.applyQueryText);
  const clearAll = useFilterStore((s) => s.clearAll);
  const lastAiTranslation = useFilterStore((s) => s.lastAiTranslation);

  // Cross-facet OR is built and edited entirely in the filter bar (the
  // QueryBreakdownChips render the full AND/OR/paren grouping), so it
  // doesn't need a warning chip. Parse errors still win.
  const status: SearchBarStatus = parseError
    ? { kind: "error", message: parseError }
    : { kind: "ok" };

  // For a user who has Langy, the ask affordance IS Langy: the button,
  // ⌘I and ⌘+⏎ hand the question and the applied search to the panel
  // instead of the inline AI composer. Everyone else keeps the composer.
  // Spec: specs/traces-v2/search.feature ("The search bar's ask
  // affordance belongs to Langy when Langy is available").
  const { langyRoutesAsk, askLangyFromSearch } = useAskLangyFromSearch();
  // Which Langy surface takes the question. With the panel already open, it does — the
  // search rides over as attached context, no second composer.
  const langyPanelOpen = useLangyStore((s) => s.isOpen);
  const [langyAskMode, setLangyAskMode] = useState(false);
  const openLangyAsk = useCallback(() => {
    // Over an open trace drawer the floating ask bar would sit under it, so the panel
    // opens instead and the drawer narrows beside it.
    if (!useLangyStore.getState().isOpen && !getTraceDrawer().isOpen) {
      return setLangyAskMode(true);
    }
    askLangyFromSearch();
  }, [askLangyFromSearch]);
  // The floating ask bar exists because the panel is closed; if the panel
  // opens some other way (its own toggle, a home banner) the bar has lost
  // its reason and two composers would be on screen.
  useEffect(() => {
    if (langyPanelOpen) setLangyAskMode(false);
  }, [langyPanelOpen]);

  // Gate the inline Ask AI composer on having at least one model provider configured.
  // The AI mode submits requests against the user's own keys; with none enabled the
  // request would 4xx.
  const { organization, project } = useOrganizationTeamProject();
  const { hasEnabledProviders, isLoading: isLoadingProviders } = useModelProvidersSettings({
    projectId: project?.id,
  });
  // Both routes work on the user's real traces.
  const isSamplePreview = usePreviewTracesActive();
  const { askAiNeedsProviderPrimer, askAiSampleDisabledReason, askLabel } = askAffordance({
    hasEnabledProviders,
    isLoadingProviders,
    isSamplePreview,
    langyRoutesAsk,
  });

  // Defer TipTap mount until the user actually focuses the search bar — the
  // ProseMirror init reflow used to dominate LCP.
  const [editorMounted, setEditorMounted] = useState(false);
  const [editorHasContent, setEditorHasContent] = useState(false);
  const [aiMode, setAiMode] = useState(false);
  const [suggestionOpen, setSuggestionOpen] = useState(false);
  const [cursorAnchorX, setCursorAnchorX] = useState(0);
  const [editorFocused, setEditorFocused] = useState(false);
  const [hasUnsubmittedText, setHasUnsubmittedText] = useState(false);
  // When the user fires ⌘+⏎ on a typed query, we punt the text into AI
  // mode AND ask the composer to submit immediately. Tracked separately
  // from `aiMode` because the same flag would otherwise re-fire on every
  // subsequent AI-mode entry (e.g. clicking the Ask AI button to start
  // fresh would auto-submit the now-applied filter as a prompt).
  const [aiAutoSubmitSeed, setAiAutoSubmitSeed] = useState<string | null>(null);
  // Re-show the last natural-language prompt when it belongs to this project
  // and produced exactly the query on screen; otherwise start from the query.
  const composerSeedPrompt = seedPromptFor({
    lastAiTranslation,
    projectId: project?.id,
    queryText,
  });
  // Anchor info for the click-a-chip-to-edit-value popover. Lifted to
  // SearchBar so the popover can portal into document.body and share
  // the same instance whether the click came from PlaceholderEditor or
  // the live ProseMirror editor.
  const [tokenAnchor, setTokenAnchor] = useState<TokenValuePickerAnchor | null>(null);

  const requestEditor = useCallback(() => setEditorMounted(true), []);

  const hasContent = editorMounted ? editorHasContent : queryText.length > 0;

  // Clear runs on mousedown and preventDefaults it, so the caret stays in the
  // bar. The editor owns its own document and text that was never submitted is
  // not in the store, so emptying the store alone would leave the words on
  // screen: the bump is the instruction.
  const [clearNonce, setClearNonce] = useState(0);
  const handleClear = useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault();
      clearAll();
      setClearNonce((n) => n + 1);
    },
    [clearAll],
  );

  const placeholderRef = useRef<HTMLDivElement>(null);
  const floatRect = useFloatRect(placeholderRef, aiMode || langyAskMode);

  // Delegate chip hover events on the search bar so both the cold-load
  // PlaceholderEditor and the live ProseMirror editor's
  // decoration-injected chips broadcast hover into the global
  // `facetHoverStore`. The sidebar listens to that store and
  // cross-highlights the matching row.
  useEffect(
    () => broadcastChipHover(aiMode || langyAskMode ? null : placeholderRef.current),
    [aiMode, langyAskMode],
  );

  // ⌘I / Ctrl+I fires the ask affordance, gated through the same provider-primer popover as the
  // button, so the shortcut can't dump the user into a composer they can't submit from.
  const handleAiShortcut = useCallback(
    () =>
      askViaShortcut({
        askAiNeedsProviderPrimer,
        isSamplePreview,
        langyRoutesAsk,
        openLangyAsk,
        setAiMode,
      }),
    [askAiNeedsProviderPrimer, isSamplePreview, langyRoutesAsk, openLangyAsk],
  );
  useGlobalAiShortcut(handleAiShortcut, { enabled: !langyRoutesAsk });

  // ⌘+⏎ / Ctrl+⏎ from inside the editor: punt the typed text to the ask
  // affordance — asked to Langy outright, or auto-submitted into AI
  // mode. Lets the operator triage "is this filter syntax or free text
  // I want interpreted?" without taking their hands off the keyboard.
  const handleEditorAiShortcut = useCallback(
    (currentText: string) =>
      askFromEditor({
        askLangyFromSearch,
        askAiNeedsProviderPrimer,
        currentText,
        isSamplePreview,
        langyRoutesAsk,
        openLangyAsk,
        setAiAutoSubmitSeed,
        setAiMode,
      }),
    [askAiNeedsProviderPrimer, isSamplePreview, langyRoutesAsk, askLangyFromSearch, openLangyAsk],
  );

  const handleAiBarClose = useCallback(() => {
    setAiMode(false);
    setAiAutoSubmitSeed(null);
  }, []);

  // Enter on a sentence: the router answers what it is, a `langy` answer takes the button's door,
  // and a judgement goes to the cost rule (specs/traces-v2/instant-eval-search.feature). While the
  // access read is in flight the submit counts as available: a server refusal then says why, so a
  // slow read never hides a feature the project actually has. The server's read also names a
  // refused reader's offer.
  const instantEvalAccess = useInstantEvalAccess({ projectId: project?.id });
  const traceHost = useOptionalTraceHost();
  const canActivateLicense = traceHost?.hasPermission("organization:manage") ?? false;
  // The in-place pick writes the project's default models, so only a project admin gets it.
  const canPickDecisionModel = traceHost?.hasPermission("project:manage") ?? false;
  // Plan & billing acts only for an admin or a Billing member, as the page itself checks.
  const canManageBilling = traceHost?.hasPermission("subscription:manage") ?? false;
  // Asked of the organization only, as Default models asks it (ADR-182 decision 4).
  const { enabled: offersOwnModel } = useFeatureFlag(
    FrontendFlags.release_instant_evals_own_decision_model,
    { projectId: NOT_TARGETED, organizationId: organization?.id, enabled: !!organization?.id },
  );
  const isInstantEvalAvailable = instantEvalAccess.isAvailable;
  const instantEval = useInstantEvalRoute({
    isInstantEvalAvailable,
    optInOffer: instantEvalAccess.optInOffer,
  });
  // The in-place picker lists what the project would run on; asked only while it shows.
  const decisionModels = useOwnDecisionModels({
    projectId: project?.id,
    enabled: offersOwnModel && canPickDecisionModel && instantEval.refusal?.kind === "unreleased",
  });
  // Langy's explorer.runInstantEval reaches the same route, and so the same cost rule.
  const { onInstantEvalRoute } = instantEval;
  useEffect(() => registerInstantEvalRoute(onInstantEvalRoute), [onInstantEvalRoute]);
  const { submitSearch, submitWithoutInstantEval, isRouting } = useSubmitSearch({
    isLangyAvailable: langyRoutesAsk,
    isInstantEvalAvailable,
    isInstantEvalPaymentRequired: instantEvalAccess.optInOffer === "payment_required",
    isSamplePreview,
    onLangy: askLangyFromSearch,
    onInstantEval: instantEval.onInstantEvalRoute,
    onSupersede: instantEval.abandonPendingRun,
  });
  // A text handed over by another part of the page is submitted the way a
  // typed one is.
  const submitRequest = useSearchSubmitRequestStore((s) => s.request);
  const clearSubmitRequest = useSearchSubmitRequestStore((s) => s.clear);
  useEffect(() => {
    if (!submitRequest) return;
    clearSubmitRequest();
    submitSearch(submitRequest.text);
  }, [submitRequest, clearSubmitRequest, submitSearch]);
  const submitProgress = searchSubmitProgress({
    isRouting,
    isEstimating: instantEval.isEstimating,
    isStarting: instantEval.isStarting,
  });

  // Reuse the discover payload that already powers the facets sidebar — its
  // `topValues` is exactly the autocomplete pool for `model:`, `service:`,
  // etc. No extra fetch, and the resolver is called inline by the editor's
  // refreshSuggestion so each keystroke produces one render, not two.
  const { data: facets } = useTraceFacets();
  const valueSourceByField = useMemo(() => categoricalTopValues(facets), [facets]);

  // An `eval` chip wears its run's state on the same overlay the facet labels
  // use, and the bar sweeps while a run is under way.
  const { chips: evalChips } = useInstantEvalRuns();
  const evalRuns = useInstantEvalRunStore((s) => s.runs);
  const settledEvalRuns = useInstantEvalRunStore((s) => s.settled);
  const evalChipMarks = useMemo(
    () => instantEvalChipMarks({ chips: evalChips, runs: evalRuns, settled: settledEvalRuns }),
    [evalChips, evalRuns, settledEvalRuns],
  );
  const instantEvalBusy = isInstantEvalBusy({
    isEstimating: instantEval.isEstimating,
    isStarting: instantEval.isStarting,
    chips: evalChips,
    runs: evalRuns,
  });

  // Publish the (field → value → label) lookup the chip overlay reads from.
  useEffect(() => {
    const labels = chipLabelsByField(facets);
    for (const [field, values] of Object.entries(evalChipMarks)) {
      labels[field] = { ...labels[field], ...values };
    }
    setFilterChipLabels(labels);
  }, [facets, evalChipMarks]);
  const valueResolver = useCallback<ValueResolver>(
    (field, query) => resolveFacetValues({ field, query, valueSourceByField }),
    [valueSourceByField],
  );

  return (
    <Box
      ref={placeholderRef}
      position="relative"
      width="full"
      flexShrink={0}
      zIndex={20}
      minHeight="38px"
      data-spotlight="search-bar"
    >
      <SyntaxHelpDrawerHost />
      {/* Anchored to a point at the bar's bottom-left: an anchor around the editor would remount
          the popover on every keystroke. */}
      <InstantEvalRefusalPopover
        refusal={instantEval.refusal}
        onClose={instantEval.dismissRefusal}
        onSkip={() => {
          const refused = instantEval.skipRefusal();
          if (refused) submitWithoutInstantEval(refused);
        }}
        viaConnect={instantEvalAccess.viaConnect}
        canActivateLicense={canActivateLicense}
        offersOwnModel={offersOwnModel}
        canPickDecisionModel={canPickDecisionModel}
        canManageBilling={canManageBilling}
        decisionModels={decisionModels}
        onPickDecisionModel={instantEval.pickDecisionModel}
        pickingDecisionModel={instantEval.pickingDecisionModel}
      >
        <Box position="absolute" left={3} bottom={0} width="1px" height="1px" aria-hidden="true" />
      </InstantEvalRefusalPopover>
      <InstantEvalConfirmDialog
        confirmation={instantEval.confirmation}
        isStarting={instantEval.isStarting}
        onRun={instantEval.confirmRun}
        onSearchWords={instantEval.searchWordsInstead}
        onClose={instantEval.searchWordsInstead}
      />
      <AnimatePresence>
        {langyAskMode && (
          // A crash inside the Langy ask surface must never cost the user
          // their search bar. On error the surface folds away (the boundary
          // logs it) and the structured bar comes straight back; the next
          // click mounts a fresh boundary, so nothing stays stuck.
          <IsolatedErrorBoundary
            key="langy-ask-bar"
            scope="Langy couldn't open here"
            onError={() => setLangyAskMode(false)}
          >
            <FloatingLangyBar
              rect={floatRect}
              onClose={() => setLangyAskMode(false)}
              onAsk={askLangyFromSearch}
            />
          </IsolatedErrorBoundary>
        )}
        {aiMode && (
          <FloatingAiBar
            key="ai-bar"
            rect={floatRect}
            onClose={handleAiBarClose}
            // If the ⌘+⏎ shortcut seeded a specific prompt, that wins
            // outright (and the composer auto-submits below). Otherwise
            // fall through to the same "re-show last natural-language
            // prompt vs current query" logic the Ask AI button uses.
            initialPrompt={aiAutoSubmitSeed ?? composerSeedPrompt}
            autoSubmit={aiAutoSubmitSeed !== null}
          />
        )}
      </AnimatePresence>
      {!aiMode && !langyAskMode && (
        <StructuredSearchBar
          applyQueryText={applyQueryText}
          submitQueryText={submitSearch}
          clearNonce={clearNonce}
          submitProgress={submitProgress}
          aiError={aiError}
          askAiNeedsProviderPrimer={askAiNeedsProviderPrimer}
          askAiSampleDisabledReason={askAiSampleDisabledReason}
          askLabel={askLabel}
          cursorAnchorX={cursorAnchorX}
          dismissParseError={dismissParseError}
          editorFocused={editorFocused}
          editorMounted={editorMounted}
          handleClear={handleClear}
          handleEditorAiShortcut={handleEditorAiShortcut}
          hasContent={hasContent}
          hasUnsubmittedText={editorMounted && hasUnsubmittedText}
          setHasUnsubmittedText={setHasUnsubmittedText}
          instantEvalBusy={instantEvalBusy}
          langyRoutesAsk={langyRoutesAsk}
          onOpenLangyAsk={openLangyAsk}
          onStartAiMode={() => setAiMode(true)}
          parseError={parseError}
          queryText={queryText}
          requestEditor={requestEditor}
          setAiError={setAiError}
          setCursorAnchorX={setCursorAnchorX}
          setEditorFocused={setEditorFocused}
          setEditorHasContent={setEditorHasContent}
          setSuggestionOpen={setSuggestionOpen}
          setTokenAnchor={setTokenAnchor}
          status={status}
          suggestionOpen={suggestionOpen}
          tokenAnchor={tokenAnchor}
          valueResolver={valueResolver}
        />
      )}
    </Box>
  );
};

/**
 * Unified error banner rendered flush below the search bar. Shows AI errors (with
 * expand/collapse for structured details) or parse errors (plain message only). AI
 * error takes priority when both are set. Each error type has its own dismiss button.
 */
function aiErrorMessage(error: AiActionError): string {
  const { title, description } = explainAnyError(error.cause);
  return description ? `${title}. ${description}` : title;
}

const UnifiedErrorBanner: React.FC<{
  parseError: string | null;
  aiError: AiActionError | null;
  onDismissAiError: () => void;
  onDismissParseError: () => void;
}> = ({ parseError, aiError, onDismissAiError, onDismissParseError }) => {
  const [expanded, setExpanded] = useState(false);

  // When the active error changes, collapse so stale expand state doesn't
  // show a mismatched detail section.
  useEffect(() => {
    setExpanded(false);
  }, [aiError, parseError]);

  // AI error wins when both are present.
  const activeAiError = aiError;
  const activeParseError = !aiError ? parseError : null;

  const showBanner = Boolean(activeAiError ?? activeParseError);
  const canExpand = Boolean(activeAiError && hasAiErrorDetails(activeAiError));
  // An AI failure's words come from the code-keyed registry via
  // `explainAnyError`, never from a sentence the server or the provider wrote.
  // A parse error is our own local copy and is rendered as-is.
  const message = activeAiError ? aiErrorMessage(activeAiError) : activeParseError;
  const handleDismiss = activeAiError ? onDismissAiError : onDismissParseError;

  return (
    <AnimatePresence>
      {showBanner && message && (
        <motion.div
          key="error-banner"
          initial={{ opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
        >
          <VStack
            gap={0}
            // Solid red.subtle so the banner stays clearly visible in light
            // mode; the input row above uses the same fill on error (see
            // statusBackgroundColor) so the two read as one continuous
            // error surface with no brightness-step "top border" seam.
            bg="red.subtle"
            borderBottomWidth="1px"
            borderColor="red.muted"
            align="stretch"
          >
            <HStack gap={2} paddingX={3} paddingY={1.5} align="center">
              <Icon color="red.fg" boxSize="13px" flexShrink={0}>
                <AlertCircle />
              </Icon>
              <Text textStyle="xs" color="red.fg" fontWeight="medium" flex={1}>
                {message}
              </Text>
              {canExpand && (
                <IconButton
                  aria-label={expanded ? "Collapse error details" : "Expand error details"}
                  size="2xs"
                  variant="ghost"
                  color="red.fg"
                  onClick={() => setExpanded((e) => !e)}
                >
                  {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                </IconButton>
              )}
              <IconButton
                aria-label="Dismiss error"
                size="2xs"
                variant="ghost"
                color="red.fg"
                onClick={handleDismiss}
              >
                <X size={12} />
              </IconButton>
            </HStack>
            {expanded && activeAiError && canExpand && (
              <Box paddingX={3} paddingBottom={2}>
                <AiErrorDetails error={activeAiError} />
              </Box>
            )}
          </VStack>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

/** What the inline hint says: Enter is the one way to search. */
const SEARCH_SUBMIT_HINT = "⏎ Enter to search";

/**
 * Plain one-liner hint that floats just after the typed content. Pure UTF-8 text — no
 * Kbd chips, no clickable fragments. The whole thing reads as a single faint hint and
 * never competes with the input for attention.
 */
const SearchSubmitHint: React.FC<{ anchorX: number }> = ({ anchorX }) => (
  <chakra.span
    position="absolute"
    // Bigger gap (24px) so the hint doesn't crowd the last typed glyph.
    left={`${anchorX + 24}px`}
    // Pixel-nudge up (~1px from geometric center) — the hint text and
    // the editor text use different font stacks, and Chakra's exact
    // 50% transform leaves the hint baseline sitting visibly below
    // the editor's typing line on light mode.
    top="calc(50% - 1px)"
    transform="translateY(-50%)"
    color="fg.subtle"
    fontSize="xs"
    fontWeight="normal"
    whiteSpace="nowrap"
    overflow="hidden"
    textOverflow="ellipsis"
    pointerEvents="none"
    userSelect="none"
  >
    {SEARCH_SUBMIT_HINT}
  </chakra.span>
);

/**
 * Chip hover is delegated on the search bar so both the cold-load
 * PlaceholderEditor and the live editor's chips broadcast into
 * `facetHoverStore`; the sidebar listens there and cross-highlights the row.
 */
function broadcastChipHover(root: HTMLDivElement | null): (() => void) | undefined {
  // When the chip layer disappears (an AI/Langy ask-mode swap, an unmount) no
  // DOM mouseout fires for the removed chip nodes, so the hover is cleared up
  // front: a mid-hover transition must not leave the sidebar latched onto a
  // chip that no longer exists.
  if (!root) {
    useFacetHoverStore.getState().clearHover();
    return undefined;
  }
  const enter = (e: Event) => {
    const target = (e.target as HTMLElement | null)?.closest(
      "[data-filter-chip-field][data-filter-chip-value]",
    ) as HTMLElement | null;
    if (!target) return;
    const field = target.dataset.filterChipField ?? "";
    const value = target.dataset.filterChipValue ?? "";
    if (!field || !value) return;
    useFacetHoverStore.getState().setHoveredFacet({ field, value });
  };
  const leave = (e: Event) => {
    const related = (e as MouseEvent).relatedTarget as HTMLElement | null;
    // Moving between two chips doesn't clear: the next chip's mouseenter
    // overwrites it, and clearing here would flicker the highlight off then on.
    if (related?.closest("[data-filter-chip-field]")) return;
    useFacetHoverStore.getState().clearHover();
  };
  root.addEventListener("mouseover", enter, true);
  root.addEventListener("mouseout", leave, true);
  return () => {
    root.removeEventListener("mouseover", enter, true);
    root.removeEventListener("mouseout", leave, true);
    useFacetHoverStore.getState().clearHover();
  };
}

/**
 * ⌘+⏎ from inside the editor: the typed text goes to the ask affordance —
 * asked of Langy outright, or auto-submitted into AI mode. Empty input still
 * opens the composer, matching the button; it just submits no blank prompt.
 */
function askFromEditor({
  askAiNeedsProviderPrimer,
  askLangyFromSearch,
  currentText,
  isSamplePreview,
  langyRoutesAsk,
  openLangyAsk,
  setAiAutoSubmitSeed,
  setAiMode,
}: {
  askAiNeedsProviderPrimer: boolean;
  askLangyFromSearch: (text?: string) => void;
  currentText: string;
  isSamplePreview: boolean;
  langyRoutesAsk: boolean;
  openLangyAsk: () => void;
  setAiAutoSubmitSeed: (seed: string | null) => void;
  setAiMode: (on: boolean) => void;
}): void {
  if (isSamplePreview) return;
  const trimmed = currentText.trim();
  if (langyRoutesAsk) {
    // Typed text is already the question, so it is handed straight off and the
    // applied search rides along as attached context. Nothing typed yet falls
    // back to a place to type: the floating ask bar, or the panel if it is open.
    if (trimmed) askLangyFromSearch(currentText);
    else openLangyAsk();
    return;
  }
  if (askAiNeedsProviderPrimer) return;
  setAiAutoSubmitSeed(trimmed.length > 0 ? trimmed : null);
  setAiMode(true);
}

/**
 * The discover payload that already powers the facets sidebar is exactly the
 * autocomplete pool for `model:`, `service:` and the rest — no extra fetch.
 */
function categoricalTopValues(
  facets: ReturnType<typeof useTraceFacets>["data"],
): Map<string, readonly { value: string; count: number; label?: string }[]> {
  const map = new Map<string, readonly { value: string; count: number; label?: string }[]>();
  for (const facet of facets) {
    if (facet.kind === "categorical") map.set(facet.key, facet.topValues);
  }
  return map;
}

/** The (field → value → label) lookup the chip overlay reads from. */
function chipLabelsByField(
  facets: ReturnType<typeof useTraceFacets>["data"],
): Record<string, Record<string, string>> {
  const map: Record<string, Record<string, string>> = {};
  for (const facet of facets) {
    if (facet.kind !== "categorical") continue;
    const fieldMap: Record<string, string> = {};
    for (const v of facet.topValues) {
      if (v.label && v.label !== v.value) fieldMap[v.value] = v.label;
    }
    if (Object.keys(fieldMap).length > 0) map[facet.key] = fieldMap;
  }
  return map;
}

/** The autocomplete rows one field offers for what has been typed so far. */
function resolveFacetValues({
  field,
  query,
  valueSourceByField,
}: {
  field: string;
  query: string;
  valueSourceByField: ReturnType<typeof categoricalTopValues>;
}) {
  const facetField = SEARCH_FIELDS[field]?.facetField;
  if (!facetField) return null;
  const source = valueSourceByField.get(facetField);
  if (!source) return null;
  return rankAndSlice({ values: source, query: query.replace(/\*+$/, "") });
}

/** The search bar proper: the ask button, the editor, its status and its errors. */
function StructuredSearchBar({
  aiError,
  applyQueryText,
  submitQueryText,
  clearNonce,
  submitProgress,
  askAiNeedsProviderPrimer,
  askAiSampleDisabledReason,
  askLabel,
  cursorAnchorX,
  dismissParseError,
  editorFocused,
  editorMounted,
  handleClear,
  handleEditorAiShortcut,
  hasContent,
  hasUnsubmittedText,
  setHasUnsubmittedText,
  instantEvalBusy,
  langyRoutesAsk,
  onOpenLangyAsk,
  onStartAiMode,
  parseError,
  queryText,
  requestEditor,
  setAiError,
  setCursorAnchorX,
  setEditorFocused,
  setEditorHasContent,
  setSuggestionOpen,
  setTokenAnchor,
  status,
  suggestionOpen,
  tokenAnchor,
  valueResolver,
}: {
  aiError: AiActionError | null;
  applyQueryText: (text: string) => void;
  submitQueryText: (text: string) => void;
  clearNonce: number;
  /** What the bar says between Enter and the result, or null. */
  submitProgress: string | null;
  askAiNeedsProviderPrimer: boolean;
  askAiSampleDisabledReason: string | undefined;
  askLabel: string;
  cursorAnchorX: number;
  dismissParseError: () => void;
  editorFocused: boolean;
  editorMounted: boolean;
  handleClear: (event: React.MouseEvent) => void;
  handleEditorAiShortcut: (currentText: string) => void;
  hasContent: boolean;
  /** Typed text Enter has not searched: the submit hint shows only then. */
  hasUnsubmittedText: boolean;
  setHasUnsubmittedText: (hasUnsubmittedText: boolean) => void;
  /** An `eval` chip's run is being estimated, started or judged: the chip sweeps. */
  instantEvalBusy: boolean;
  langyRoutesAsk: boolean;
  onOpenLangyAsk: () => void;
  onStartAiMode: () => void;
  parseError: string | null;
  queryText: string;
  requestEditor: () => void;
  setAiError: (error: AiActionError | null) => void;
  setCursorAnchorX: (x: number) => void;
  setEditorFocused: (focused: boolean) => void;
  setEditorHasContent: (hasContent: boolean) => void;
  setSuggestionOpen: (open: boolean) => void;
  setTokenAnchor: (anchor: TokenValuePickerAnchor | null) => void;
  status: SearchBarStatus;
  suggestionOpen: boolean;
  tokenAnchor: TokenValuePickerAnchor | null;
  valueResolver: ValueResolver;
}) {
  return (
    <>
      <Flex
        align="center"
        width="full"
        gap={2}
        paddingX={3}
        paddingY={1.5}
        borderBottomWidth={status.kind === "error" ? "0" : "1px"}
        borderColor={statusBorderColor(status)}
        minHeight="38px"
        bg={statusBackgroundColor(status)}
        transition="background 120ms ease, border-color 120ms ease"
        position="relative"
        zIndex={1}
      >
        <AskAiButton
          label={askLabel}
          ariaLabel={langyRoutesAsk ? "Ask Langy" : undefined}
          tooltip={langyRoutesAsk ? "Ask Langy about these traces" : undefined}
          onClick={langyRoutesAsk ? onOpenLangyAsk : onStartAiMode}
          needsProviderPrimer={askAiNeedsProviderPrimer}
          disabledReason={askAiSampleDisabledReason}
        />
        {/* The standalone search glyph is only an at-rest hint — the
            placeholder already
            says what the field is. Once focused or non-empty it reads as
            clutter wedged between the ask button and the text, so it drops
            out and the editor sits directly beside the ask button. */}
        {!editorFocused && !hasContent && (
          <Icon color="fg.subtle" flexShrink={0} boxSize="14px">
            <Search />
          </Icon>
        )}

        <Box
          flex={1}
          minWidth={0}
          position="relative"
          css={editorStyles}
          data-testid="trace-search-input"
          data-instant-eval-busy={instantEvalBusy ? "" : undefined}
        >
          {editorMounted ? (
            <ActiveSearchEditor
              queryText={queryText}
              applyQueryText={applyQueryText}
              submitQueryText={submitQueryText}
              clearNonce={clearNonce}

              onHasContentChange={setEditorHasContent}
              valueResolver={valueResolver}
              onTokenClick={setTokenAnchor}
              onAiShortcut={handleEditorAiShortcut}
              onSuggestionOpenChange={setSuggestionOpen}
              onCursorAnchorChange={setCursorAnchorX}
              onFocusChange={setEditorFocused}
              onUnsubmittedTextChange={setHasUnsubmittedText}
            />
          ) : (
            <PlaceholderEditor
              queryText={queryText}
              onActivate={requestEditor}
              onApplyQueryText={applyQueryText}
              onTokenClick={setTokenAnchor}
            />
          )}
          {hasUnsubmittedText && editorFocused && !suggestionOpen && !askAiNeedsProviderPrimer && (
            <SearchSubmitHint anchorX={cursorAnchorX} />
          )}
        </Box>

        {/* Only render the badge for non-error statuses — parse errors
            get the full inline banner below, which is far more visible
            and positioned right under the input where the user is
            looking. Showing the badge *and* the banner would be
            redundant and noisy. */}
        {status.kind !== "error" && <StatusBadge status={status} />}
        {submitProgress && (
          <HStack gap={1.5} flexShrink={0} color="fg.subtle" as="output">
            <Spinner size="xs" />
            <Text textStyle="xs">{submitProgress}</Text>
          </HStack>
        )}
        {hasContent ? <ClearButton onClear={handleClear} /> : <Kbd>{"/"}</Kbd>}
        <TokenValuePicker anchor={tokenAnchor} onClose={() => setTokenAnchor(null)} />
      </Flex>
      <SearchedAsNotice />
      <SearchFallbackNotice />
      {/* About the submitted query, so it steps aside while the member types a new one. */}
      {!hasUnsubmittedText && <InstantEvalPaymentNotice />}
      {/* Unified error banner — handles both parse errors and AI errors.
          AI error takes priority when both are present (AI mode is the
          active flow). Rendered outside the Flex row so it spans the
          full bar width without fighting the row's gap/padding. */}
      <UnifiedErrorBanner
        parseError={parseError}
        aiError={aiError}
        onDismissAiError={() => setAiError(null)}
        onDismissParseError={dismissParseError}
      />
    </>
  );
}

/**
 * The last natural-language prompt is shown again when it belongs to this
 * project and produced exactly the query on screen; otherwise the query itself
 * is the starting point.
 */
function seedPromptFor({
  lastAiTranslation,
  projectId,
  queryText,
}: {
  lastAiTranslation: ReturnType<typeof useFilterStore.getState>["lastAiTranslation"];
  projectId: string | undefined;
  queryText: string;
}): string {
  if (!lastAiTranslation) return queryText;
  if (lastAiTranslation.projectId !== projectId) return queryText;
  return lastAiTranslation.query === queryText ? lastAiTranslation.prompt : queryText;
}

/**
 * ⌘I fires the ask affordance through the same provider primer the button uses,
 * so the shortcut cannot drop the reader into a composer they can't submit from.
 */
function askViaShortcut({
  askAiNeedsProviderPrimer,
  isSamplePreview,
  langyRoutesAsk,
  openLangyAsk,
  setAiMode,
}: {
  askAiNeedsProviderPrimer: boolean;
  isSamplePreview: boolean;
  langyRoutesAsk: boolean;
  openLangyAsk: () => void;
  setAiMode: (on: boolean) => void;
}): void {
  if (isSamplePreview) return;
  if (langyRoutesAsk) return openLangyAsk();
  if (askAiNeedsProviderPrimer) return;
  setAiMode(true);
}

/**
 * What the ask affordance is called, and what stops it. The inline Ask AI
 * composer needs at least one model provider configured, since it submits
 * against the reader's own keys; with none enabled the request would 4xx.
 */
function askAffordance({
  hasEnabledProviders,
  isLoadingProviders,
  isSamplePreview,
  langyRoutesAsk,
}: {
  hasEnabledProviders: boolean;
  isLoadingProviders: boolean;
  isSamplePreview: boolean;
  langyRoutesAsk: boolean;
}): {
  askAiNeedsProviderPrimer: boolean;
  askAiSampleDisabledReason: string | undefined;
  askLabel: string;
} {
  const askLabel = langyRoutesAsk ? "Ask Langy" : "Ask AI";
  return {
    askAiNeedsProviderPrimer: !langyRoutesAsk && !isLoadingProviders && !hasEnabledProviders,
    askAiSampleDisabledReason: isSamplePreview
      ? `${askLabel} works on your real traces, not on the sample data.`
      : undefined,
    askLabel,
  };
}
