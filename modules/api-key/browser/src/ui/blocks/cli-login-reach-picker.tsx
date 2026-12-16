// "What this login reaches": all organizations, some organizations, or some projects across
// them. The draft is local until Done; Cancel leaves the approval as it was.

import { Checkbox } from "@langwatch/design-system/checkbox";
import {
  Badge,
  Box,
  Button,
  HStack,
  Stack,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Radio, RadioGroup } from "@langwatch/design-system/radio";
import { type ReactNode, useState } from "react";

import type { CliLoginReach } from "../../model/api-key-host.ts";
import {
  isReachComplete,
  joinNames,
  organizationCheckState,
  roleLabel,
  toggleId,
  toggleOrganizationProjects,
  type ReachOrganization,
} from "../../model/cli-login-reach.ts";

type ReachKind = CliLoginReach["kind"];

function draftReach({
  kind,
  organizationIds,
  projectIds,
}: {
  kind: ReachKind;
  organizationIds: string[];
  projectIds: string[];
}): CliLoginReach {
  if (kind === "organizations") return { kind, organizationIds };
  if (kind === "projects") return { kind, projectIds };
  return { kind: "all" };
}

export function CliLoginReachPicker({
  organizations,
  reach,
  management,
  onCancel,
  onDone,
}: {
  organizations: ReachOrganization[];
  reach: CliLoginReach;
  /** `langwatch login --management` can't be narrowed to projects. */
  management: boolean;
  onCancel: () => void;
  onDone: (reach: CliLoginReach) => void;
}) {
  const [kind, setKind] = useState<ReachKind>(reach.kind);
  const [organizationIds, setOrganizationIds] = useState<string[]>(
    reach.kind === "organizations" ? reach.organizationIds : [],
  );
  const [projectIds, setProjectIds] = useState<string[]>(
    reach.kind === "projects" ? reach.projectIds : [],
  );
  const draft = draftReach({ kind, organizationIds, projectIds });

  return (
    <VStack align="stretch" gap={4} data-testid="cli-login-reach-picker">
      <VStack align="stretch" gap={1}>
        <Text textStyle="md" fontWeight="semibold" color="fg">
          What this login reaches
        </Text>
        <Text textStyle="sm" color="fg.muted">
          Pick less if this machine is shared, or runs an agent that should see one project.
        </Text>
      </VStack>

      <RadioGroup
        value={kind}
        onValueChange={(details) => setKind(details.value as ReachKind)}
        colorPalette="orange"
      >
        <VStack align="stretch" gap={2}>
          <ReachOption
            value="all"
            title="All your organizations"
            detail={`${joinNames(organizations.map((o) => o.name))}, and any you join later.`}
            isSelected={kind === "all"}
          />
          <ReachOption
            value="organizations"
            title="Only some organizations"
            detail="Every project you can open in the ones you tick."
            isSelected={kind === "organizations"}
          >
            <OrganizationList
              organizations={organizations}
              organizationIds={organizationIds}
              onToggle={(id) => setOrganizationIds(toggleId({ ids: organizationIds, id }))}
            />
          </ReachOption>
          <ReachOption
            value="projects"
            title="Only some projects"
            detail={
              management
                ? "Not available with langwatch login --management, which needs whole organizations."
                : "Just the projects you tick. It can't create projects or change anything at organization level."
            }
            isSelected={kind === "projects"}
            isDisabled={management}
          >
            <ProjectTree
              organizations={organizations}
              projectIds={projectIds}
              onChange={setProjectIds}
            />
          </ReachOption>
        </VStack>
      </RadioGroup>

      <Stack direction={{ base: "column-reverse", sm: "row" }} gap={3} justify="end">
        <Button
          variant="outline"
          color="fg.muted"
          borderColor="border.emphasized"
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          colorPalette="orange"
          disabled={!isReachComplete(draft)}
          onClick={() => onDone(draft)}
        >
          Done
        </Button>
      </Stack>
    </VStack>
  );
}

function ReachOption({
  value,
  title,
  detail,
  isSelected,
  isDisabled = false,
  children,
}: {
  value: ReachKind;
  title: string;
  detail: string;
  isSelected: boolean;
  isDisabled?: boolean;
  children?: ReactNode;
}) {
  return (
    <Box
      borderWidth="1px"
      borderColor={isSelected ? "orange.emphasized" : "border.muted"}
      bg={isSelected ? "orange.subtle" : void 0}
      borderRadius="lg"
      paddingX={4}
      paddingY={3}
    >
      <Radio value={value} disabled={isDisabled}>
        <Text textStyle="sm" fontWeight="medium" color="fg">
          {title}
        </Text>
      </Radio>
      <Text textStyle="xs" color="fg.muted" paddingStart={7} marginTop={0.5}>
        {detail}
      </Text>
      {isSelected && children ? (
        <VStack align="stretch" gap={1.5} paddingStart={7} marginTop={3}>
          {children}
        </VStack>
      ) : null}
    </Box>
  );
}

const ROLE_PALETTES: Record<string, string> = { ADMIN: "orange", MEMBER: "green" };

function RoleBadge({ role }: { role: string | null }) {
  const label = roleLabel(role);
  if (!label || !role) return null;
  return (
    <Badge
      variant="surface"
      size="sm"
      colorPalette={ROLE_PALETTES[role] ?? "gray"}
      marginStart="auto"
    >
      {label}
    </Badge>
  );
}

function OrganizationList({
  organizations,
  organizationIds,
  onToggle,
}: {
  organizations: ReachOrganization[];
  organizationIds: string[];
  onToggle: (organizationId: string) => void;
}) {
  return (
    <>
      {organizations.map((organization) => (
        <HStack key={organization.id} gap={2}>
          <Checkbox
            size="sm"
            colorPalette="orange"
            checked={organizationIds.includes(organization.id)}
            onCheckedChange={() => onToggle(organization.id)}
          >
            {organization.name}
          </Checkbox>
          <RoleBadge role={organization.role} />
        </HStack>
      ))}
    </>
  );
}

function ProjectTree({
  organizations,
  projectIds,
  onChange,
}: {
  organizations: ReachOrganization[];
  projectIds: string[];
  onChange: (projectIds: string[]) => void;
}) {
  return (
    <>
      {organizations.map((organization) => {
        const state = organizationCheckState({ organization, projectIds });
        return (
          <VStack key={organization.id} align="stretch" gap={1}>
            <HStack gap={2}>
              <Checkbox
                size="sm"
                colorPalette="orange"
                disabled={organization.projects.length === 0}
                checked={state === "partial" ? "indeterminate" : state === "on"}
                onCheckedChange={() =>
                  onChange(toggleOrganizationProjects({ organization, projectIds }))
                }
              >
                <Text as="span" fontWeight="semibold">
                  {organization.name}
                </Text>
              </Checkbox>
              <RoleBadge role={organization.role} />
            </HStack>
            {organization.projects.map((project) => (
              <HStack key={project.id} gap={2} paddingStart={6}>
                <Checkbox
                  size="sm"
                  colorPalette="orange"
                  checked={projectIds.includes(project.id)}
                  onCheckedChange={() => onChange(toggleId({ ids: projectIds, id: project.id }))}
                >
                  {project.name}
                </Checkbox>
                <Text textStyle="xs" color="fg.subtle">
                  {project.slug}
                </Text>
              </HStack>
            ))}
          </VStack>
        );
      })}
    </>
  );
}
