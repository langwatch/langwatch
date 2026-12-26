/**
 * The failure surfaces a browser renders INTO a page, written from the
 * code-keyed presentation registry next door: the whole-page dead end, the
 * inline alert, and the whole-form slot a rejected submit fills.
 */

import { Alert, Box, Button, Text, VStack } from "@langwatch/design-system/primitives";
import { SupportEmailText } from "@langwatch/design-system/support-email-text";
import { explainAnyError, explainHandledError } from "@langwatch/handled-error/presentation";
import type { ReactNode } from "react";
import { type Control, type FieldValues, useFormState } from "react-hook-form";

export { ErrorActions } from "./error-actions.tsx";
export { resolveErrorCopy, type ResolvedErrorCopy } from "./resolve-error-copy.ts";

/** Renders whatever `applyHandledErrorToForm` put in the whole-form slot. */
export function FormServerError<TFieldValues extends FieldValues>({
  form,
}: {
  form: { control: Control<TFieldValues> };
}) {
  // Subscribed, not read off `form`: the form object is stable, so under the React Compiler a
  // slot reading `form.formState` is never re-rendered and a refusal shows nothing.
  const { errors } = useFormState({ control: form.control });
  const root = errors.root as { serverError?: { message?: string } } | undefined;
  const message = root?.serverError?.message;
  if (!message) return null;
  return (
    <Alert.Root status="error" role="alert">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Description>{message}</Alert.Description>
      </Alert.Content>
    </Alert.Root>
  );
}

export type HandledErrorStateProps = {
  error: unknown;
  fallbackTitle?: string;
  icon?: ReactNode;
  fullHeight?: boolean;
  children?: ReactNode;
};

/** A whole-page dead end that still says what failed and offers a way out. */
export function HandledErrorState({
  error,
  fallbackTitle,
  icon,
  fullHeight = true,
  children,
}: HandledErrorStateProps) {
  const explanation = explainAnyError(error);
  return (
    <VStack
      role="alert"
      width="full"
      height={fullHeight ? "100vh" : "full"}
      justify="center"
      align="center"
      gap={4}
      padding={8}
    >
      {icon && <Box color="fg.muted">{icon}</Box>}
      <Text fontSize="lg" fontWeight="semibold">
        {fallbackTitle ?? explanation.title}
      </Text>
      <Text color="fg.muted" textAlign="center" maxWidth="480px">
        <SupportEmailText>{explanation.description}</SupportEmailText>
      </Text>
      {children}
    </VStack>
  );
}

/** The inline variant, for a region of a page rather than the whole of it. */
export function HandledErrorAlert({
  error,
  fallbackTitle,
  onRetry,
}: {
  error: unknown;
  fallbackTitle?: string;
  onRetry?: () => void;
}) {
  const explanation = explainAnyError(error);
  return (
    <Alert.Root status="error" role="alert">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{fallbackTitle ?? explanation.title}</Alert.Title>
        <Alert.Description>
          <SupportEmailText>{explanation.description}</SupportEmailText>
        </Alert.Description>
      </Alert.Content>
      {onRetry && (
        <Button size="xs" variant="outline" onClick={onRetry}>
          Try again
        </Button>
      )}
    </Alert.Root>
  );
}

/** The aggregate refusal's words, from the registry, so notice and server agree (ADR-177). */
const AGGREGATE_READ_ONLY_COPY = explainHandledError({
  code: "aggregate_project_is_read_only",
  meta: {},
  httpStatus: 403,
  fault: "customer",
  retryable: false,
  tips: [],
  docsUrl: undefined,
  traceId: undefined,
  reasons: [],
});

/** Shown in place of anything that would add data to an aggregate project. */
export function AggregateReadOnlyNotice() {
  return (
    <Alert.Root status="info" size="sm" variant="subtle" width="full">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{AGGREGATE_READ_ONLY_COPY.title}</Alert.Title>
        {AGGREGATE_READ_ONLY_COPY.description && (
          <Alert.Description fontSize="sm">
            {AGGREGATE_READ_ONLY_COPY.description}
          </Alert.Description>
        )}
      </Alert.Content>
    </Alert.Root>
  );
}

/** The read-only notice in place of `children` on an aggregate, `children` everywhere else. */
export function AggregateReadOnlyGate({
  isAggregate,
  children,
}: {
  isAggregate: boolean;
  children: ReactNode;
}) {
  return isAggregate ? <AggregateReadOnlyNotice /> : <>{children}</>;
}
