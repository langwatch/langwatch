/**
 * The seat people from the identity provider land on: a SCIM create or a first single sign-on.
 * Lite keeps the full seats for the people an admin promotes.
 * Spec: specs/licensing/seat-limit-at-provisioning.feature
 */
import { Button, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { RawRadioGroup as RadioGroup } from "@langwatch/design-system/radio";
import type { DirectorySeat } from "@langwatch/organization-contract";
import { useState } from "react";

import { PolicySection } from "../elements/policy-section.tsx";

const OPTIONS: { value: DirectorySeat; label: string; help: string }[] = [
  {
    value: "FULL",
    label: "Full seat",
    help: "They get a full seat while one is free, then a Lite Member seat.",
  },
  {
    value: "LITE",
    label: "Lite Member seat",
    help: "They can read projects, dashboards and costs. Promote whoever needs to build.",
  },
];

export function DirectorySeatCard({
  directorySeat,
  saving,
  onSave,
}: {
  directorySeat: DirectorySeat;
  saving: boolean;
  onSave: (directorySeat: DirectorySeat) => void;
}) {
  const [selected, setSelected] = useState<DirectorySeat>(directorySeat);

  return (
    <PolicySection
      title="Seat for new directory members"
      hint="People your identity provider adds through SCIM or a first single sign-on."
      actions={
        <HStack
          width="full"
          justify="flex-end"
          borderTopWidth="1px"
          borderColor="border.muted"
          paddingTop={1.5}
        >
          <Button
            size="xs"
            variant="outline"
            loading={saving}
            disabled={selected === directorySeat}
            onClick={() => onSave(selected)}
            data-testid="directory-seat-save"
          >
            Save
          </Button>
        </HStack>
      }
      data-testid="directory-seat-card"
    >
      <RadioGroup.Root
        value={selected}
        aria-label="Seat for new directory members"
        size="sm"
        colorPalette="gray"
        onValueChange={(event) => setSelected(event.value === "LITE" ? "LITE" : "FULL")}
      >
        <VStack align="stretch" gap={0}>
          {OPTIONS.map((option) => (
            <RadioGroup.Item
              key={option.value}
              value={option.value}
              disabled={saving}
              paddingY={0.5}
              alignItems="start"
            >
              <RadioGroup.ItemHiddenInput data-testid={`directory-seat-${option.value}`} />
              <RadioGroup.ItemIndicator marginTop={0.5} />
              <RadioGroup.ItemText>
                <VStack align="start" gap={0}>
                  <Text fontSize="xs" fontWeight="medium" lineHeight="short">
                    {option.label}
                  </Text>
                  <Text color="fg.muted" fontSize="xs" lineHeight="short">
                    {option.help}
                  </Text>
                </VStack>
              </RadioGroup.ItemText>
            </RadioGroup.Item>
          ))}
        </VStack>
      </RadioGroup.Root>
      <Text color="fg.subtle" fontSize="xs">
        A directory group that holds the admin role still takes a full seat while one is free.
      </Text>
    </PolicySection>
  );
}
