import { Box, SimpleGrid, Stack, Text } from "@chakra-ui/react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import {
  Azure,
  DSPy,
  Python,
  TypeScript,
  AnthropicIcon,
  AWSIcon,
  CustomIcon,
  DatabricksIcon,
  DiscordOutlineIcon,
  EqualsIcon,
  GitHubIcon,
  GitHubOutlineIcon,
  GoogleCloud,
  IconGlyph,
  LLMIcon,
  MicrosoftIcon,
  MoreVerticalIcon,
  OpenAIIcon,
  OpenTelemetryIcon,
  WeaviateIcon,
  WorkatoIcon,
} from "./index.ts";

/**
 * The vendor marks, all drawn through `IconGlyph` so they sit at one size and
 * the monochrome ones stay readable on a dark surface.
 */
const MARKS = [
  { name: "Azure", icon: <Azure />, monochrome: false },
  { name: "DSPy", icon: <DSPy />, monochrome: false },
  { name: "Python", icon: <Python />, monochrome: false },
  { name: "TypeScript", icon: <TypeScript />, monochrome: false },
  { name: "Anthropic", icon: <AnthropicIcon />, monochrome: true },
  { name: "Amazon Web Services", icon: <AWSIcon />, monochrome: false },
  { name: "Custom", icon: <CustomIcon />, monochrome: true },
  { name: "Databricks", icon: <DatabricksIcon />, monochrome: false },
  { name: "Discord, outline", icon: <DiscordOutlineIcon />, monochrome: true },
  { name: "Equals", icon: <EqualsIcon />, monochrome: true },
  { name: "GitHub", icon: <GitHubIcon />, monochrome: true },
  { name: "GitHub, outline", icon: <GitHubOutlineIcon />, monochrome: true },
  { name: "Google Cloud", icon: <GoogleCloud />, monochrome: false },
  { name: "Large language model", icon: <LLMIcon />, monochrome: false },
  { name: "Microsoft", icon: <MicrosoftIcon />, monochrome: false },
  { name: "More, vertical ellipsis", icon: <MoreVerticalIcon />, monochrome: false },
  { name: "OpenAI", icon: <OpenAIIcon />, monochrome: true },
  { name: "OpenTelemetry", icon: <OpenTelemetryIcon />, monochrome: false },
  { name: "Weaviate", icon: <WeaviateIcon />, monochrome: false },
  { name: "Workato", icon: <WorkatoIcon />, monochrome: false },
];

const meta = {
  title: "Foundations/Icons",
  parameters: {
    usage: {
      use: "Product glyphs come from lucide-react; this family holds the marks and loaders the product draws itself.",
      avoid: "A model provider's mark: use Provider icons.",
    },
  },
  component: IconGlyph,
  tags: ["autodocs"],
  args: { icon: <OpenAIIcon />, monochrome: true, size: "16px" },
  argTypes: { icon: { control: false } },
} satisfies Meta<typeof IconGlyph>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const AllMarks: Story = {
  render: (args) => (
    <SimpleGrid columns={{ base: 2, md: 4 }} gap="4">
      {MARKS.map((mark) => (
        <Stack key={mark.name} gap="1" align="center">
          <IconGlyph icon={mark.icon} monochrome={mark.monochrome} size={args.size} />
          <Text textStyle="xs" color="fg.muted" textAlign="center">
            {mark.name}
          </Text>
        </Stack>
      ))}
    </SimpleGrid>
  ),
};

export const Sizes: Story = {
  render: (args) => (
    <Stack direction="row" gap="4" align="center">
      <IconGlyph {...args} size="12px" />
      <IconGlyph {...args} size="16px" />
      <IconGlyph {...args} size="24px" />
      <IconGlyph {...args} size="40px" />
    </Stack>
  ),
};

/**
 * The row-menu glyph is a Lucide icon that draws in the surrounding text colour, so it needs no
 * inversion on dark. It is decorative: the button that holds it carries the name.
 */
export const RowMenuTrigger: Story = {
  render: () => (
    <Stack direction="row" gap="6">
      <Box color="fg">
        <MoreVerticalIcon size={16} />
      </Box>
      <Box color="fg.muted">
        <MoreVerticalIcon size={16} />
      </Box>
    </Stack>
  ),
};

/**
 * A monochrome mark is inverted on the dark theme; a brand-coloured mark is
 * left alone. Switch the colour mode in the toolbar to see the difference.
 */
export const MonochromeVersusBrandColoured: Story = {
  render: (args) => (
    <Stack direction="row" gap="6">
      <Box>
        <IconGlyph icon={<OpenAIIcon />} monochrome size={args.size} />
        <Text textStyle="xs" color="fg.muted">
          monochrome
        </Text>
      </Box>
      <Box>
        <IconGlyph icon={<DatabricksIcon />} size={args.size} />
        <Text textStyle="xs" color="fg.muted">
          brand coloured
        </Text>
      </Box>
    </Stack>
  ),
};
