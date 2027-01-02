import { Box, Button, HStack, Text } from "@chakra-ui/react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

import { SpotlightTour } from "./spotlight-tour.tsx";

const STEPS = [
  { target: "story-query", text: "Pick the traces this page reads." },
  { target: "story-result", text: "See what they answered here." },
];

const meta = {
  title: "Overlays/SpotlightTour",
  parameters: {
    usage: {
      use: "A page of several parts that a person opens for the first time. Once per person.",
      avoid: "One control: use Tooltip. News: use a banner. More than five steps.",
    },
  },
  component: SpotlightTour,
  tags: ["autodocs"],
  args: { label: "Page tour", steps: STEPS, onClose: () => undefined },
  render: function Render(args) {
    const [isOpen, setIsOpen] = useState(false);
    return (
      <>
        <Button size="sm" variant="outline" onClick={() => setIsOpen(true)}>
          Start the tour
        </Button>
        <HStack marginTop={4} gap={4} align="stretch">
          {STEPS.map(({ target }) => (
            <Box key={target} data-tour={target} borderWidth="1px" borderRadius="lg" padding={6}>
              <Text textStyle="sm">{target === "story-query" ? "Traces" : "Answers"}</Text>
            </Box>
          ))}
        </HStack>
        {isOpen && <SpotlightTour {...args} onClose={() => setIsOpen(false)} />}
      </>
    );
  },
} satisfies Meta<typeof SpotlightTour>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
