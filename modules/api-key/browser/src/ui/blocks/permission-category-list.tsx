// Per-category read/write picker. Shows LOCKED rows (not hidden) so unavailable permissions
// don't confuse users to ask support.

import {
  type AccessLevel,
  PERMISSION_CATEGORIES,
  type PermissionCategory,
} from "@langwatch/api-key-contract";
import { Menu } from "@langwatch/design-system/menu";
import { Box, HStack, Text } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { ChevronsUpDown, Lock } from "lucide-react";

import { categoryAccessAvailability } from "../../model/api-key-permissions.ts";

export type PermissionSelection = "none" | AccessLevel;

export function PermissionCounter({ count }: { count: number }) {
  return (
    <HStack gap={1.5}>
      <Lock size={13} color="var(--chakra-colors-fg-muted)" />
      <Text textStyle="caption" color="fg.muted">
        {count} selected permission{count !== 1 ? "s" : ""}
      </Text>
    </HStack>
  );
}

const LABELS: Record<PermissionSelection, string> = {
  none: "None",
  read: "Read",
  write: "Write",
};

/** A category that grants only calls, such as LangWatch models: its one level reads "Can call". */
function levelLabelsOf(category: PermissionCategory): Record<PermissionSelection, string> {
  const callsOnly =
    category.writePermissions.length > 0 &&
    category.writePermissions.every((permission) => permission.endsWith(":call"));
  return callsOnly ? { ...LABELS, write: "Can call" } : LABELS;
}

function PermissionRow({
  category,
  value,
  userPermissions,
  onChange,
}: {
  category: PermissionCategory;
  value: PermissionSelection;
  userPermissions: string[];
  onChange: (next: PermissionSelection) => void;
}) {
  const { canRead, canWrite } = categoryAccessAvailability({
    category,
    userPermissions,
  });
  const isDisabled = !canRead && !canWrite;
  const isActive = value !== "none";
  const labels = levelLabelsOf(category);

  const options: { value: PermissionSelection; label: string }[] = [];
  if (canRead) options.push({ value: "read", label: "Read" });
  if (canWrite) options.push({ value: "write", label: labels.write });
  options.push({ value: "none", label: "None" });

  const trigger = (
    <HStack
      gap={0.5}
      cursor={isDisabled ? "not-allowed" : "pointer"}
      opacity={isDisabled ? 0.4 : 1}
      _hover={isDisabled ? undefined : { opacity: 0.7 }}
    >
      <Text
        fontSize="sm"
        color={isActive ? "fg" : "fg.muted"}
        fontWeight={isActive ? "500" : "400"}
      >
        {labels[value]}
      </Text>
      <ChevronsUpDown size={12} color="var(--chakra-colors-fg-subtle)" />
    </HStack>
  );

  if (isDisabled) {
    return (
      <HStack justify="space-between" paddingY={3}>
        <HStack gap={1.5}>
          <Text textStyle="body" color="fg.muted">
            {category.label}
          </Text>
          <Tooltip content={`Your role does not include access to ${category.label.toLowerCase()}`}>
            <Box color="fg.subtle" cursor="help">
              <Lock size={12} />
            </Box>
          </Tooltip>
        </HStack>
        {trigger}
      </HStack>
    );
  }

  return (
    <HStack justify="space-between" paddingY={3}>
      <Text fontSize="sm">{category.label}</Text>
      <Menu.Root>
        <Menu.Trigger asChild>
          <Box>{trigger}</Box>
        </Menu.Trigger>
        <Menu.Content minWidth="120px">
          {options.map((opt) => (
            <Menu.Item key={opt.value} value={opt.value} onClick={() => onChange(opt.value)}>
              {opt.label}
            </Menu.Item>
          ))}
        </Menu.Content>
      </Menu.Root>
    </HStack>
  );
}

export function PermissionCategoryList({
  selections,
  userPermissions,
  onChange,
  categories = PERMISSION_CATEGORIES,
}: {
  selections: Record<string, PermissionSelection>;
  userPermissions: string[];
  onChange: (next: Record<string, PermissionSelection>) => void;
  /** The rows and what each level grants; the CLI approval passes `cliPermissionCategories()`. */
  categories?: readonly PermissionCategory[];
}) {
  return (
    <Box width="full" borderWidth="1px" borderColor="border" borderRadius="lg" paddingX={4}>
      {categories.map((category, i) => (
        <Box
          key={category.key}
          borderBottomWidth={i < categories.length - 1 ? "1px" : 0}
          borderColor="border.muted"
        >
          <PermissionRow
            category={category}
            value={selections[category.key] ?? "none"}
            userPermissions={userPermissions}
            onChange={(next) => {
              onChange({ ...selections, [category.key]: next });
            }}
          />
        </Box>
      ))}
    </Box>
  );
}
