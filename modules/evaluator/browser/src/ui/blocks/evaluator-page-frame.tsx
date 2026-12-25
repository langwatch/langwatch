/**
 * The frame every evaluator page shares: where it is under Evaluators, its actions, its content
 * and, on an evaluator's own page, its history beside it.
 * @see modules/evaluator/specs/evaluator-pages.feature
 */
import { Link } from "@langwatch/browser-host/link";
import { UnsavedChangesGuard } from "@langwatch/browser-host/unsaved-changes-guard";
import { PageLayout } from "@langwatch/design-system/page-layout";
import { Box, Grid, HStack, Text } from "@langwatch/design-system/primitives";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import { NEW_EVALUATOR_STEP_PARAMS } from "../../model/evaluator-page-address.ts";

export type EvaluatorPageCrumb = Readonly<{ label: string; href: string }>;

function Crumb({ label, href }: EvaluatorPageCrumb) {
  return (
    <>
      <Text as="span" textStyle="sm" color="fg.muted" whiteSpace="nowrap">
        <Link href={href}>{label}</Link>
      </Text>
      <Box color="fg.subtle" flexShrink={0}>
        <ChevronRight size={14} aria-hidden />
      </Box>
    </>
  );
}

export function EvaluatorPageFrame({
  crumbs,
  title,
  actions,
  side,
  hasUnsavedChanges,
  children,
}: {
  crumbs: readonly EvaluatorPageCrumb[];
  title: string;
  actions?: ReactNode;
  side?: ReactNode;
  /** On a page that edits: read when it is about to be left, which then asks first. */
  hasUnsavedChanges?: () => boolean;
  children: ReactNode;
}) {
  return (
    <>
      {hasUnsavedChanges && (
        <UnsavedChangesGuard
          hasUnsavedChanges={hasUnsavedChanges}
          stepParams={NEW_EVALUATOR_STEP_PARAMS}
        />
      )}
      <PageLayout.Header>
        <HStack gap={1.5} minWidth={0} flex={1}>
          {crumbs.map((crumb) => (
            <Crumb key={crumb.href} {...crumb} />
          ))}
          <PageLayout.Heading textStyle="sm" fontWeight="medium">
            {title}
          </PageLayout.Heading>
        </HStack>
        {actions && <HStack gap={1}>{actions}</HStack>}
      </PageLayout.Header>
      <Grid
        flex={1}
        minHeight={0}
        width="full"
        templateColumns={{
          base: "minmax(0, 1fr)",
          lg: side ? "minmax(0, 60fr) minmax(0, 40fr)" : "minmax(0, 1fr)",
        }}
      >
        <Box
          overflowY="auto"
          minHeight={0}
          borderRightWidth={{ base: 0, lg: side ? "1px" : 0 }}
          borderBottomWidth={{ base: side ? "1px" : 0, lg: 0 }}
          borderColor="border"
          paddingBottom={24}
        >
          <Box maxWidth="760px">{children}</Box>
        </Box>
        {side && (
          <Box overflowY="auto" minHeight={0} bg="bg.subtle" paddingX={5} paddingY={4}>
            {side}
          </Box>
        )}
      </Grid>
    </>
  );
}

/** The page's Cancel and its save, in the header like the online evaluation pages. */
export function EvaluatorPageActions({
  saveLabel,
  onSave,
  onCancel,
  isSaving,
  isLoading = false,
  testId,
}: {
  saveLabel: string;
  onSave: () => void;
  onCancel: () => void;
  isSaving: boolean;
  isLoading?: boolean;
  testId: string;
}) {
  return (
    <>
      <PageLayout.HeaderButton onClick={onCancel} data-testid="evaluator-page-cancel">
        Cancel
      </PageLayout.HeaderButton>
      <PageLayout.HeaderButton
        primary
        variant="solid"
        colorPalette="orange"
        onClick={onSave}
        loading={isSaving}
        disabled={isLoading}
        data-testid={testId}
      >
        {saveLabel}
      </PageLayout.HeaderButton>
    </>
  );
}
