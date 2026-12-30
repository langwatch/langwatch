import { Lent } from "@langwatch/browser-host/lent";
import { Box, Button, Field, HStack, Input, VStack } from "@langwatch/design-system/primitives";
import { ManagedModelProviderAlertToken } from "@langwatch/enterprise-managed-provider-client";
import type { ModelProviderEditorValue as MaybeStoredModelProvider } from "@langwatch/model-provider-contract";
import type React from "react";
import { useEffect } from "react";

import { api } from "../../behavior/model-provider-api.ts";
import type {
  UseModelProviderFormActions,
  UseModelProviderFormState,
} from "../../behavior/use-model-provider-form.ts";
import { useRequiredCredentialKeys } from "../../behavior/use-required-credential-keys.ts";
import { fieldMetadataFor } from "../../model/model-provider-field-metadata.ts";
import { isSecretCredentialField, isTypedSecret } from "../../model/model-provider-helpers.ts";
import { storedSecretFields } from "../../model/provider-secret-write.ts";

/**
 * One credential input. Requiredness is derived from the provider's own schema
 * against the values entered so far, so a field that a base URL makes optional
 * loses its marker the moment that URL is typed.
 */
const CredentialField = ({
  apiKeyValidationError,
  credentialKey,
  description,
  fieldErrors,
  isOptional,
  onApiKeyValidationClear,
  onChange,
  secretAction,
  setFieldErrors,
  value,
}: {
  apiKeyValidationError?: string;
  credentialKey: string;
  description?: string;
  fieldErrors: Record<string, string>;
  isOptional: boolean;
  onApiKeyValidationClear?: () => void;
  onChange: (value: string) => void;
  /** For a stored secret: whether it is removed on save, and how to change that. */
  secretAction?: { removed: boolean; onRemove: () => void; onKeep: () => void };
  setFieldErrors: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  value: string;
}) => {
  const isPassword = isSecretCredentialField(credentialKey);
  const fieldError = fieldErrors[credentialKey];
  const storedNote = secretAction && storedSecretNote({ removed: secretAction.removed, value });

  const handleChange = (nextValue: string) => {
    onChange(nextValue);
    if (fieldError) {
      setFieldErrors((prev) => {
        const updated = { ...prev };
        delete updated[credentialKey];
        return updated;
      });
    }
    // Clear API key validation error when user modifies the field
    const shouldClearValidation = onApiKeyValidationClear && apiKeyValidationError;
    if (shouldClearValidation) onApiKeyValidationClear();
  };

  return (
    <Field.Root required={!isOptional} invalid={Boolean(fieldError)} width="full">
      <HStack width="full" justify="space-between">
        <Field.Label textStyle="monoSm">
          {credentialKey}
          {!isOptional && <Field.RequiredIndicator />}
        </Field.Label>
        {secretAction && !isTypedSecret(value) && (
          <Button
            size="xs"
            variant="ghost"
            data-testid={`model-provider-credential-${credentialKey}-${secretAction.removed ? "keep" : "remove"}`}
            onClick={secretAction.removed ? secretAction.onKeep : secretAction.onRemove}
          >
            {secretAction.removed ? "Keep stored value" : "Remove stored value"}
          </Button>
        )}
      </HStack>
      <Box width="full">
        <Input
          value={value}
          onChange={(e) => handleChange(e.target.value)}
          type={isPassword ? "password" : "text"}
          // The label above is a styled Text, not a real label element,
          // so the field carries its own accessible name.
          aria-label={credentialKey}
          data-testid={`model-provider-credential-${credentialKey}`}
          autoComplete="off"
          placeholder={placeholderFor({
            stored: secretAction !== undefined && !secretAction.removed,
            isOptional,
          })}
          width="full"
        />
      </Box>
      {storedNote && <Field.HelperText>{storedNote}</Field.HelperText>}
      {description && <Field.HelperText>{description}</Field.HelperText>}
      {fieldError && <Field.ErrorText>{fieldError}</Field.ErrorText>}
    </Field.Root>
  );
};

/** What happens to a stored secret on save, when the field alone does not show it. */
function placeholderFor({ stored, isOptional }: { stored: boolean; isOptional: boolean }) {
  if (stored) return "Stored. Type to replace";
  return isOptional ? "optional" : undefined;
}

function storedSecretNote({ removed, value }: { removed: boolean; value: string }): string | null {
  if (removed) return "The stored value is removed when you save.";
  if (value === "") return "Left empty, the stored value is kept.";
  return null;
}

/**
 * Renders credential input fields based on the provider's schema, or whatever the
 * composition put in the managed-provider slot when the credentials are not the
 * customer's to enter.
 */
export const CredentialsSection = ({
  state,
  actions,
  provider,
  fieldErrors,
  setFieldErrors,
  organizationId,
  apiKeyValidationError,
  onApiKeyValidationClear,
}: {
  state: UseModelProviderFormState;
  actions: UseModelProviderFormActions;
  provider: MaybeStoredModelProvider;
  fieldErrors: Record<string, string>;
  setFieldErrors: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  organizationId?: string;
  apiKeyValidationError?: string;
  onApiKeyValidationClear?: () => void;
}) => {
  const { data: managedProviderData } = api.modelProvider.isManagedProvider.useQuery(
    {
      organizationId: organizationId ?? "",
      provider: provider.provider,
    },
    { enabled: !!organizationId },
  );
  const isManaged = managedProviderData?.managed ?? false;

  const fieldMetadata = fieldMetadataFor(provider.provider);
  const storedSecrets = storedSecretFields(provider.customKeys as Record<string, unknown> | null);

  const requiredKeys = useRequiredCredentialKeys({
    providerKey: provider.provider,
    displayKeys: state.displayKeys,
    customKeys: state.customKeys,
  });

  useEffect(() => {
    if (isManaged) {
      actions.setManaged(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isManaged]);

  if (isManaged) {
    return (
      <Lent
        of={ManagedModelProviderAlertToken}
        props={{ provider, error: state.errors.customKeysRoot }}
      />
    );
  }

  return (
    <>
      <VStack align="stretch" gap={3} width="full">
        {Object.keys(state.displayKeys).map((key) => (
          <CredentialField
            key={key}
            apiKeyValidationError={apiKeyValidationError}
            credentialKey={key}
            description={fieldMetadata?.[key]?.description}
            fieldErrors={fieldErrors}
            isOptional={!requiredKeys.has(key)}
            onApiKeyValidationClear={onApiKeyValidationClear}
            onChange={(value) => actions.setCustomKey(key, value)}
            secretAction={
              storedSecrets.includes(key)
                ? {
                    removed: state.removedSecrets.includes(key),
                    onRemove: () => actions.removeSecret(key),
                    onKeep: () => actions.keepSecret(key),
                  }
                : undefined
            }
            setFieldErrors={setFieldErrors}
            value={state.customKeys[key] ?? ""}
          />
        ))}
      </VStack>
      {apiKeyValidationError && (
        <Field.Root invalid>
          <Field.ErrorText>{apiKeyValidationError}</Field.ErrorText>
        </Field.Root>
      )}
      {state.errors.customKeysRoot && (
        <Field.Root invalid>
          <Field.ErrorText>{state.errors.customKeysRoot}</Field.ErrorText>
        </Field.Root>
      )}
    </>
  );
};
