/**
 * The failure surfaces this package renders INTO a page.
 */

import { Alert, Box, Button, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { ErrorActions } from "@langwatch/error-views";
import { explainAnyError } from "@langwatch/handled-error/presentation";
import type { ReactNode } from "react";
import { type Control, type FieldValues, useFormState } from "react-hook-form";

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

/**
 * The two ways out a failed panel offers.
 */
export function ErrorRetryRow({
  onRetry,
  traceId,
  children,
}: {
  onRetry?: () => void;
  /** Shown so a customer can quote it to support, exactly as the registry's did. */
  traceId?: string;
  children?: ReactNode;
}) {
  if (!onRetry && !children && !traceId) return null;
  return (
    <HStack gap={2}>
      {traceId && <ErrorActions traceId={traceId} />}
      {onRetry && (
        <Button size="sm" variant="outline" onClick={onRetry}>
          Try again
        </Button>
      )}
      {children}
    </HStack>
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
        {explanation.isRegistered ? explanation.title : (fallbackTitle ?? explanation.title)}
      </Text>
      <Text color="fg.muted" textAlign="center" maxWidth="480px">
        {explanation.description}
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
    <Alert.Root status="error">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>
          {explanation.isRegistered ? explanation.title : (fallbackTitle ?? explanation.title)}
        </Alert.Title>
        <Alert.Description>{explanation.description}</Alert.Description>
      </Alert.Content>
      {onRetry && (
        <Button size="xs" variant="outline" onClick={onRetry}>
          Try again
        </Button>
      )}
    </Alert.Root>
  );
}
