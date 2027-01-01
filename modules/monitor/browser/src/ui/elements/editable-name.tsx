import { PageLayout } from "@langwatch/design-system/page-layout";
import { Box, Field, HStack, IconButton, Input } from "@langwatch/design-system/primitives";
import { Pencil } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

/**
 * A name as the page title, the breadcrumb's size at rest and as a field, with an Edit button
 * that turns it into one. A new item with no name opens as the field.
 */
export function EditableName({
  name,
  onChange,
  nameError,
  placeholder,
  children,
}: {
  name: string;
  onChange: (name: string) => void;
  nameError: string | undefined;
  placeholder: string;
  /** What follows the name at rest, such as its version. */
  children?: ReactNode;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const edit = useRef<HTMLButtonElement>(null);
  // Set by a key alone: leaving with Tab or a click has already moved the focus.
  const isLeftByKey = useRef(false);
  useEffect(() => {
    if (isEditing) field.current?.focus();
    else if (isLeftByKey.current) edit.current?.focus();
    isLeftByKey.current = false;
  }, [isEditing]);
  const isField = isEditing || name.trim() === "" || !!nameError;
  if (!isField) {
    return (
      <HStack gap={1} minWidth={0}>
        <Box minWidth={0} flex="0 1 auto" data-testid="evaluation-title">
          <PageLayout.Heading textStyle="sm" fontWeight="medium">
            {name}
          </PageLayout.Heading>
        </Box>
        <IconButton
          ref={edit}
          size="xs"
          variant="ghost"
          color="fg.muted"
          aria-label="Edit name"
          onClick={() => setIsEditing(true)}
          data-testid="edit-evaluation-name"
        >
          <Pencil size={14} />
        </IconButton>
        {children}
      </HStack>
    );
  }
  return (
    <Field.Root invalid={!!nameError} width="auto" flex={1} minWidth={0} maxWidth="420px">
      <HStack gap={2} width="full">
        <Input
          ref={field}
          size="xs"
          aria-label="Name"
          placeholder={placeholder}
          borderColor={nameError ? undefined : "transparent"}
          bg="transparent"
          paddingX={2}
          textStyle="sm"
          _hover={{ borderColor: "border" }}
          _placeholder={{ color: "fg.subtle" }}
          value={name}
          onChange={(event) => onChange(event.target.value)}
          onFocus={() => setIsEditing(true)}
          onBlur={() => setIsEditing(false)}
          onKeyDown={(event) => {
            const isLeaving = event.key === "Enter" || event.key === "Escape";
            // These keys also pick or drop a character while one is being composed.
            if (!isLeaving || event.nativeEvent.isComposing) return;
            // The same Enter would press the Edit button that takes the focus next.
            event.preventDefault();
            isLeftByKey.current = true;
            setIsEditing(false);
          }}
          data-testid="evaluation-name"
        />
        {nameError && (
          <Field.ErrorText whiteSpace="nowrap" marginTop={0}>
            {nameError}
          </Field.ErrorText>
        )}
      </HStack>
    </Field.Root>
  );
}
