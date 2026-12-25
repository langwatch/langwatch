/**
 * The frame every evaluator page shares: where it is under Evaluators, its actions, its content
 * and, on an evaluator's own page, its history beside it.
 * @see modules/evaluator/specs/evaluator-pages.feature
 */
import { Link } from "@langwatch/browser-host/link";
import { PageLayout } from "@langwatch/design-system/page-layout";
import { Box, Grid, HStack, Text } from "@langwatch/design-system/primitives";
import { ChevronRight } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";

export type EvaluatorPageCrumb = Readonly<{
  label: string;
  href: string;
  /** Leaves the page in place of the link, so unsaved changes are asked about first. */
  onLeave?: () => void;
}>;

function Crumb({ label, href, onLeave }: EvaluatorPageCrumb) {
  const leave = (event: MouseEvent<HTMLAnchorElement>) => {
    const opensElsewhere = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
    if (!onLeave || opensElsewhere) return;
    event.preventDefault();
    onLeave();
  };
  return (
    <>
      <Text as="span" textStyle="sm" color="fg.muted" whiteSpace="nowrap">
        <Link href={href} onClick={leave}>
          {label}
        </Link>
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
  children,
}: {
  crumbs: readonly EvaluatorPageCrumb[];
  title: string;
  actions?: ReactNode;
  side?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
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
