import { Menu } from "@langwatch/design-system/menu";
import { Box, HStack, Text } from "@langwatch/design-system/primitives";
import { PropertySectionTitle } from "@langwatch/design-system/property-section-title";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { LuChevronDown } from "react-icons/lu";

/**
 * Editing mode for the prompt messages field.
 * - "prompt": Simple view showing only the system prompt
 * - "messages": Full view showing all messages with role labels
 */
export type PromptEditingMode = "prompt" | "messages";

/**
 * Determines the default editing mode based on the messages.
 * Returns "messages" if there are messages beyond just system + optional user with {{input}}.
 */
export const getDefaultEditingMode = (
  messages: { role: string; content?: string }[],
): PromptEditingMode => {
  // Find system and non-system messages
  const _systemMessages = messages.filter((m) => m.role === "system");
  const nonSystemMessages = messages.filter((m) => m.role !== "system");

  // If only system message(s), default to prompt mode
  if (nonSystemMessages.length === 0) {
    return "prompt";
  }

  // A single user message that is just {{input}} or empty defaults to prompt mode
  if (nonSystemMessages.length === 1) {
    const userMessage = nonSystemMessages[0];
    if (userMessage?.role === "user") {
      const content = userMessage.content?.trim() ?? "";
      if (content === "{{input}}" || content === "") {
        return "prompt";
      }
    }
  }

  // Otherwise, default to messages mode
  return "messages";
};

/**
 * Title with dropdown menu for switching between Prompt and Messages modes. The corner variant is
 * a small muted switch, for forms where most people write one prompt.
 */
export function EditingModeTitle({
  mode,
  onChange,
  variant = "title",
  disabledReason,
}: {
  mode: PromptEditingMode;
  onChange: (mode: PromptEditingMode) => void;
  variant?: "title" | "corner";
  /** Why the switch is off; it is then disabled and says so on hover. */
  disabledReason?: string | undefined;
}) {
  const label = mode === "prompt" ? "Prompt" : "Messages";
  const trigger =
    variant === "corner" ? (
      <HStack
        as="button"
        gap={0.5}
        cursor={disabledReason ? "not-allowed" : "pointer"}
        color="fg.subtle"
        _hover={disabledReason ? {} : { color: "fg.muted" }}
        aria-label={`Editing mode: ${label}`}
        aria-disabled={disabledReason ? true : undefined}
        data-testid="editing-mode-switch"
      >
        <Text textStyle="2xs">{label}</Text>
        <LuChevronDown size={10} />
      </HStack>
    ) : (
      <HStack as="button" gap={1} cursor="pointer" _hover={{ opacity: 0.8 }}>
        <PropertySectionTitle padding={0} paddingY={1}>
          {label}
        </PropertySectionTitle>
        <Box color="fg.muted" data-testid="editing-mode-chevron">
          <LuChevronDown size={14} />
        </Box>
      </HStack>
    );
  if (disabledReason) {
    return (
      <Tooltip content={disabledReason} showArrow>
        {trigger}
      </Tooltip>
    );
  }
  return (
    <Menu.Root>
      <Menu.Trigger asChild>{trigger}</Menu.Trigger>
      <Menu.Content portalled={false} backgroundColor="bg.panel">
        <Menu.Item
          value="prompt"
          onClick={() => onChange("prompt")}
          data-testid="editing-mode-prompt"
        >
          <Text fontWeight={mode === "prompt" ? "medium" : "normal"}>Prompt</Text>
        </Menu.Item>
        <Menu.Item
          value="messages"
          onClick={() => onChange("messages")}
          data-testid="editing-mode-messages"
        >
          <Text fontWeight={mode === "messages" ? "medium" : "normal"}>Messages</Text>
        </Menu.Item>
      </Menu.Content>
    </Menu.Root>
  );
}
