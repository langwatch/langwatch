/** Server rejections placed where the reader is looking; field errors not toasts. */

import { Banner } from "@langwatch/design-system/banner";
import { Alert, List } from "@langwatch/design-system/primitives";
import { SupportEmailText } from "@langwatch/design-system/support-email-text";
import { ErrorActions } from "@langwatch/error-views";
import { explainAnyError, supplementalTips } from "@langwatch/handled-error/presentation";
import {
  readEnvelopeTraceId,
  readHandledError as readHandledEnvelope,
} from "@langwatch/handled-error/read-handled-error";
import { AlertCircle } from "lucide-react";
import { type Control, type FieldValues, useFormState } from "react-hook-form";

/**
 * The generic line, shared by both slots below so the two never disagree —
 * word for word the application registry's unknown-error description, since
 * a failure reading differently in a drawer than on the page is two products.
 */
export const UNKNOWN_ERROR_DESCRIPTION = "We've been notified. Try again in a moment.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type HandledErrorShape = {
  code: string;
  httpStatus: number;
  /** Whatever the code documented. Read by key, never spread into the UI. */
  meta: Record<string, unknown>;
};

/** The tRPC envelope's payload, or `null` when the failure was not a handled one. */
export function readHandledError(error: unknown): HandledErrorShape | null {
  const candidate = (error as { data?: { error?: unknown } } | null)?.data?.error;
  if (!isRecord(candidate)) return null;
  const code = typeof candidate.code === "string" ? candidate.code : null;
  if (code === null) return null;
  if (typeof candidate.httpStatus !== "number") return null;
  return {
    code,
    httpStatus: candidate.httpStatus,
    meta: isRecord(candidate.meta) ? candidate.meta : {},
  };
}

/** The key `applyHandledErrorToForm` writes a whole-form refusal under. */
export const FORM_SERVER_ERROR = "root.serverError";

/**
 * As much of a react-hook-form as these two helpers touch. `setError` is a
 * method so a form typed by its own field paths still fits without a cast.
 */
type MinimalForm = {
  setError(name: string, error: { type: string; message: string }): void;
  formState: { errors: Record<string, unknown> };
};

/**
 * Places a server's field-level rejection on the fields it named. Answers
 * `true` when it placed something; a caller with no whole-form slot gets
 * `false` for a field-less refusal, free to render it another way.
 */
export function applyHandledErrorToForm({
  error,
  form,
  hasFormErrorSlot,
}: {
  error: unknown;
  form: MinimalForm;
  hasFormErrorSlot?: boolean;
}): boolean {
  const handled = readHandledError(error);
  if (!handled) return false;

  const fieldErrors = handled.meta.fieldErrors;
  let placed = false;
  if (isRecord(fieldErrors)) {
    for (const [field, message] of Object.entries(fieldErrors)) {
      const first: unknown = Array.isArray(message) ? message[0] : message;
      const text = typeof first === "string" ? first : "";
      if (!text) continue;
      form.setError(field, { type: "server", message: text });
      placed = true;
    }
  }
  if (placed) return true;
  if (!hasFormErrorSlot) return false;
  form.setError(FORM_SERVER_ERROR, { type: "server", message: UNKNOWN_ERROR_DESCRIPTION });
  return true;
}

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

  return <Banner status="error">{message}</Banner>;
}

export interface HandledErrorAlertProps {
  /** Any error, handled or not. Renders nothing when there is none. */
  error: unknown;
  /** Headline for a failure we have no specific copy for. */
  fallbackTitle?: string;
  /** Hard override of the title. Rare. */
  title?: string;
}

/**
 * A failure that is still true, said in place: registered copy beats the
 * caller's fallback title, the description never repeats a server message,
 * and the error ID is always offered (ported from main's HandledErrorAlert).
 */
export function HandledErrorAlert({ error, title, fallbackTitle }: HandledErrorAlertProps) {
  if (error === null || error === void 0) return null;

  const handled = readHandledEnvelope(error);
  const explanation = explainAnyError(error);
  const headline =
    title ?? (explanation.isRegistered ? explanation.title : (fallbackTitle ?? explanation.title));
  const tips = supplementalTips({
    tips: handled?.tips ?? [],
    description: explanation.description,
  });

  return (
    <Alert.Root status="error" role="alert">
      <Alert.Indicator>
        <AlertCircle aria-hidden />
      </Alert.Indicator>
      <Alert.Content>
        <Alert.Title>{headline}</Alert.Title>
        {explanation.description && (
          <Alert.Description>
            <SupportEmailText>{explanation.description}</SupportEmailText>
          </Alert.Description>
        )}
        {tips.length > 0 && (
          <List.Root gap={0.5} marginTop={1.5} paddingLeft={4}>
            {tips.map((tip, index) => (
              <List.Item key={index}>{tip}</List.Item>
            ))}
          </List.Root>
        )}
        <ErrorActions
          docsUrl={handled?.docsUrl}
          traceId={handled?.traceId || readEnvelopeTraceId(error)}
        />
      </Alert.Content>
    </Alert.Root>
  );
}
