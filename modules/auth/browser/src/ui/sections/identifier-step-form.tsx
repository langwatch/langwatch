import "../../model/ambient.d.ts";
import { zodResolver } from "@hookform/resolvers/zod";
import { HStack, Input, VStack } from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import "../elements/auth-front-door.css";
import { useFocusWhenSettled } from "../../behavior/use-focus-when-settled.ts";
import { SHAPE } from "../../model/front-door-theme.ts";
import { FIELD_FOCUS, FIELD_SURFACE, FrontDoorField } from "../elements/front-door-field.tsx";
import { FrontDoorPrimaryButton } from "../elements/front-door-primary-button.tsx";
import { MethodDivider } from "./sign-in-method-picker.tsx";

const identifierSchema = z.object({
  email: z
    .string()
    .min(1, { message: "Enter your email address" })
    .email({ message: "That does not look like an email address" }),
});

export type IdentifierStepValues = z.infer<typeof identifierSchema>;

/**
 * The address step: the whole of what the front door asks before it knows
 * anything (ADR-117 §2).
 */
export function IdentifierStepForm({
  submitLabel,
  isSubmitting,
  defaultEmail,
  footer,
  alternatives,
  challenge,
  onSubmit,
}: {
  submitLabel: string;
  isSubmitting: boolean;
  defaultEmail?: string;
  footer?: ReactNode;
  /** A human check between the address and the button; only sign-up's steps pass one. */
  challenge?: ReactNode;
  /** Methods that can be taken without an address, under a thin "or". */
  alternatives?: ReactNode;
  onSubmit: (values: IdentifierStepValues) => undefined | Promise<unknown>;
}) {
  const addressField = useFocusWhenSettled();

  const form = useForm<IdentifierStepValues>({
    resolver: zodResolver(identifierSchema),
    // Nothing validates automatically before submit; the handlers below
    // decide when a judgement is welcome.
    mode: "onSubmit",
    reValidateMode: "onSubmit",
    defaultValues: { email: defaultEmail ?? "" },
  });

  const emailRegistration = form.register("email", {
    onBlur: () => {
      const value = form.getValues("email");
      if (value) void form.trigger("email");
      else form.clearErrors("email");
    },
    onChange: () => {
      // Clearing only: typing can lift a rejection, never earn one.
      if (!form.formState.errors.email) return;
      const parsed = identifierSchema.safeParse({
        email: form.getValues("email"),
      });
      if (parsed.success) form.clearErrors("email");
    },
  });

  const showEmailError = form.formState.errors.email;

  return (
    <VStack width="full" align="stretch" gap="3.5">
      <form onSubmit={form.handleSubmit(onSubmit)} style={{ width: "100%" }}>
        <VStack width="full" align="stretch" gap="3.5">
          <FrontDoorField label="Email" error={showEmailError}>
            {(id) => (
              <Input
                id={id}
                type="email"
                placeholder="you@company.com"
                // 16px on a phone: anything smaller makes iOS zoom the page in
                // when the field takes focus, and it never zooms back out.
                fontSize={{ base: "md", md: "sm" }}
                minHeight="44px"
                borderRadius={SHAPE.field}
                autoComplete="username webauthn"
                // The address decides the next screen; editing it mid-flight answers a question
                // nobody is asking any more.
                disabled={isSubmitting}
                {...FIELD_SURFACE}
                _focusVisible={FIELD_FOCUS}
                {...emailRegistration}
                // "Required" is answered by coming back to the field, so it clears the moment
                // somebody does — before a keystroke. The rejection said "this is empty";
                // reaching for it is the whole of the correction, and leaving it red while they
                // type reads as the screen not noticing. Only the empty case.
                onFocus={() => {
                  if (!form.getValues("email")) form.clearErrors("email");
                }}
                ref={(node) => {
                  emailRegistration.ref(node);
                  addressField.current = node;
                }}
              />
            )}
          </FrontDoorField>
          {challenge}
          <VStack width="full" align="stretch" gap="3.5" paddingTop="0.5">
            <FrontDoorPrimaryButton type="submit" isBusy={isSubmitting}>
              {submitLabel}
            </FrontDoorPrimaryButton>
            {footer ? <HStack width="full">{footer}</HStack> : null}
          </VStack>
        </VStack>
      </form>
      {alternatives ? (
        <>
          <MethodDivider />
          {alternatives}
        </>
      ) : null}
    </VStack>
  );
}
