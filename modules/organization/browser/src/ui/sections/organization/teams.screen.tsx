/**
 * The teams in an organization, the Directory's Teams tab. A TEAM IS PROJECTS PLUS PEOPLE, and the
 * list shows both: every project the team owns, and everybody bound to the team DIRECTLY.
 */

import { Link } from "@langwatch/browser-host/link";
import { Card } from "@langwatch/design-system/card";
import { Dialog } from "@langwatch/design-system/dialog";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { PageLayout } from "@langwatch/design-system/page-layout";
import {
  Badge,
  Box,
  Button,
  createListCollection,
  Field,
  Heading,
  HStack,
  Spacer,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Select } from "@langwatch/design-system/select";
import { SkeletonRows } from "@langwatch/design-system/skeletons";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import {
  CreateProjectDrawerToken,
  CreateTeamDrawerToken,
  EditProjectDrawerToken,
} from "@langwatch/organization-client";
import {
  ChevronDown,
  ChevronRight,
  Pencil,
  Plus,
  RotateCcw,
  UserRound,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import type { RouterOutputs } from "../../../behavior/organization-api.ts";
import { api } from "../../../behavior/organization-api.ts";
import {
  useOrganizationToaster,
  useShowErrorToast,
} from "../../../behavior/organization-feedback.ts";
import {
  type DepartmentOption,
  useDepartmentColumn,
} from "../../../behavior/use-department-column.ts";
import { useDrawer } from "../../../behavior/use-drawer.ts";
import { useOrganizationTeamProject } from "../../../behavior/use-organization-team-project.ts";
import { grantRoleId } from "../../../model/grant-role-id.ts";
import {
  isGrantRoleAllowedForOrganizationRole,
  type TeamRoleValue,
} from "../../../model/member-role-constraints.ts";
import { useOrganizationHost } from "../../../model/organization-host.ts";
import { OrganizationUserRole } from "../../../model/prisma-types.ts";
import { personalWorkspacesLine } from "../../../model/shared-teams.ts";
import { DepartmentPicker } from "../../../ui/sections/department-picker.tsx";
import { MemberAvatar } from "../member-avatar.tsx";

type TeamData = RouterOutputs["team"]["getTeamsWithGrants"][number];
type ProjectAccessEntry = TeamData["projectAccess"][string][number];

// ── Role options ──────────────────────────────────────────────────────────────

const BASE_ROLE_ITEMS = [
  { label: "Admin", value: "ADMIN" },
  { label: "Member", value: "MEMBER" },
  { label: "Viewer", value: "VIEWER" },
];

function roleBadgeColor(role: string) {
  if (role === "ADMIN") return "red";
  if (role === "MEMBER") return "blue";
  return "gray";
}

// ── Role select inline ────────────────────────────────────────────────────────

function RoleSelect({
  value,
  customRoleId,
  organizationId,
  onChange,
  size = "sm",
}: {
  value: string;
  customRoleId?: string | null;
  organizationId: string;
  onChange: (role: string, customRoleId?: string) => void;
  size?: "sm" | "md";
}) {
  const customRoles = api.role.getAll.useQuery({ organizationId });

  const roleItems = [
    ...BASE_ROLE_ITEMS,
    ...(customRoles.data ?? []).map((r) => ({
      label: r.name,
      value: `CUSTOM:${r.id}`,
    })),
  ];
  const roleCollection = createListCollection({ items: roleItems });

  const selectValue = value === "CUSTOM" && customRoleId ? `CUSTOM:${customRoleId}` : value;

  return (
    <Select.Root
      collection={roleCollection}
      value={[selectValue]}
      onValueChange={(e) => {
        const v = e.value[0] ?? value;
        if (v.startsWith("CUSTOM:")) {
          onChange("CUSTOM", v.slice(7));
        } else {
          onChange(v, undefined);
        }
      }}
      disabled={customRoles.isLoading}
      size={size}
      width="140px"
    >
      <Select.Trigger>
        <Select.ValueText />
      </Select.Trigger>
      <Select.Content paddingY={2}>
        {roleItems.map((item) => (
          <Select.Item key={item.value} item={item}>
            {item.label}
          </Select.Item>
        ))}
      </Select.Content>
    </Select.Root>
  );
}

// ── Add member to team modal ──────────────────────────────────────────────────

function AddToTeamDialog({
  teamId,
  teamName,
  organizationId,
  existingMemberIds,
  open,
  onClose,
}: {
  teamId: string;
  teamName: string;
  organizationId: string;
  existingMemberIds: string[];
  open: boolean;
  onClose: () => void;
}) {
  const toaster = useOrganizationToaster();
  const showErrorToast = useShowErrorToast();
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState("MEMBER");
  const [customRoleId, setCustomRoleId] = useState<string | undefined>(undefined);
  const [attempted, setAttempted] = useState(false);
  const personRef = useRef<HTMLButtonElement>(null);
  const personMissing = attempted && !userId;
  const queryClient = api.useUtils();

  const orgMembers = api.organization.getOrganizationWithMembersAndTheirTeams.useQuery(
    { organizationId, includeDeactivated: false },
    { enabled: open },
  );
  const customRoles = api.role.getAll.useQuery({ organizationId }, { enabled: open });

  const create = api.authz.createGrant.useMutation({
    onSuccess: () => {
      toaster.create({ title: "Member added", type: "success" });
      void queryClient.team.getTeamsWithGrants.invalidate();
      onClose();
    },
    onError: (e) => showErrorToast({ error: e, fallbackTitle: "Couldn't add the member" }),
  });

  const userItems = useMemo(
    () =>
      (orgMembers.data?.members ?? [])
        .filter((m) => !existingMemberIds.includes(m.userId))
        // A Developer seat (ADR-171) cannot be added to a team, so the seat
        // is not offered; the service refuses it by name if it is asked anyway.
        .filter((m) => m.role !== OrganizationUserRole.DEVELOPER)
        .map((m) => ({
          label: `${m.user.name ?? m.user.email} (${m.user.email})`,
          value: m.userId,
        })),
    [orgMembers.data, existingMemberIds],
  );
  const userCollection = useMemo(() => createListCollection({ items: userItems }), [userItems]);

  const selectedMemberRole = useMemo(
    () => (orgMembers.data?.members ?? []).find((m) => m.userId === userId)?.role,
    [orgMembers.data, userId],
  );

  const allRoleItems = useMemo(() => {
    const items = [
      ...BASE_ROLE_ITEMS,
      ...(customRoles.data ?? []).map((r) => ({
        label: r.name,
        value: `CUSTOM:${r.id}`,
      })),
    ];
    if (!selectedMemberRole) return items;
    return items.filter((item) =>
      isGrantRoleAllowedForOrganizationRole({
        organizationRole: selectedMemberRole,
        role: (item.value.startsWith("CUSTOM:")
          ? `custom:${item.value.slice(7)}`
          : item.value) as TeamRoleValue,
      }),
    );
  }, [customRoles.data, selectedMemberRole]);
  const allRoleCollection = useMemo(
    () => createListCollection({ items: allRoleItems }),
    [allRoleItems],
  );

  useEffect(() => {
    if (selectedMemberRole !== OrganizationUserRole.EXTERNAL) return;
    if (role !== "VIEWER" || customRoleId) {
      setRole("VIEWER");
      setCustomRoleId(undefined);
    }
  }, [selectedMemberRole, role, customRoleId]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Add member to ${teamName}`}
      size="sm"
      primaryAction={{
        label: "Add member",
        loading: create.isPending,
        onClick: () => {
          if (!userId) {
            setAttempted(true);
            personRef.current?.focus();
            return;
          }
          create.mutate({
            organizationId,
            grant: {
              principal: { type: "user", id: userId },
              roleId: grantRoleId({ role, customRoleId }),
              scope: { type: "team", id: teamId },
            },
          });
        },
      }}
    >
      <VStack gap={4} align="stretch">
        <Field.Root invalid={personMissing}>
          <Field.Label>Person</Field.Label>
          <Select.Root
            collection={userCollection}
            value={userId ? [userId] : []}
            onValueChange={(e) => setUserId(e.value[0] ?? "")}
            size="md"
          >
            <Select.Trigger ref={personRef}>
              <Select.ValueText placeholder="Select person..." />
            </Select.Trigger>
            <Select.Content>
              {userItems.map((item) => (
                <Select.Item key={item.value} item={item}>
                  {item.label}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
          <Field.ErrorText>Choose a person.</Field.ErrorText>
        </Field.Root>

        <Field.Root>
          <Field.Label>Role on this team</Field.Label>
          <Select.Root
            collection={allRoleCollection}
            value={[customRoleId ? `CUSTOM:${customRoleId}` : role]}
            onValueChange={(e) => {
              const v = e.value[0] ?? "MEMBER";
              if (v.startsWith("CUSTOM:")) {
                setRole("CUSTOM");
                setCustomRoleId(v.slice(7));
              } else {
                setRole(v);
                setCustomRoleId(undefined);
              }
            }}
            size="md"
          >
            <Select.Trigger>
              <Select.ValueText />
            </Select.Trigger>
            <Select.Content>
              {allRoleItems.map((item) => (
                <Select.Item key={item.value} item={item}>
                  {item.label}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </Field.Root>

        <Text fontSize="sm" color="fg.subtle">
          This gives them access to all projects in the team at this role level.
        </Text>
      </VStack>
    </Dialog>
  );
}

// ── Add person to project modal ───────────────────────────────────────────────

function AddToProjectDialog({
  projectId,
  projectName,
  organizationId,
  open,
  onClose,
}: {
  projectId: string;
  projectName: string;
  organizationId: string;
  open: boolean;
  onClose: () => void;
}) {
  const toaster = useOrganizationToaster();
  const showErrorToast = useShowErrorToast();
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState("VIEWER");
  const [customRoleId, setCustomRoleId] = useState<string | undefined>(undefined);
  const [attempted, setAttempted] = useState(false);
  const personRef = useRef<HTMLButtonElement>(null);
  const personMissing = attempted && !userId;
  const queryClient = api.useUtils();

  const orgMembers = api.organization.getOrganizationWithMembersAndTheirTeams.useQuery(
    { organizationId, includeDeactivated: false },
    { enabled: open },
  );
  const customRoles = api.role.getAll.useQuery({ organizationId }, { enabled: open });

  const create = api.authz.createGrant.useMutation({
    onSuccess: () => {
      toaster.create({ title: "Access added", type: "success" });
      void queryClient.team.getTeamsWithGrants.invalidate();
      onClose();
    },
    onError: (e) => showErrorToast({ error: e, fallbackTitle: "Couldn't add the access" }),
  });

  const userItems = (orgMembers.data?.members ?? []).map((m) => ({
    label: `${m.user.name ?? m.user.email} (${m.user.email})`,
    value: m.userId,
  }));
  const userCollection = createListCollection({ items: userItems });

  const allRoleItems = [
    ...BASE_ROLE_ITEMS,
    ...(customRoles.data ?? []).map((r) => ({
      label: r.name,
      value: `CUSTOM:${r.id}`,
    })),
  ];
  const allRoleCollection = createListCollection({ items: allRoleItems });

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Add access to ${projectName}`}
      size="sm"
      primaryAction={{
        label: "Add access",
        loading: create.isPending,
        onClick: () => {
          if (!userId) {
            setAttempted(true);
            personRef.current?.focus();
            return;
          }
          create.mutate({
            organizationId,
            grant: {
              principal: { type: "user", id: userId },
              roleId: grantRoleId({ role, customRoleId }),
              scope: { type: "project", id: projectId },
            },
          });
        },
      }}
    >
      <VStack gap={4} align="stretch">
        <Field.Root invalid={personMissing}>
          <Field.Label>Person</Field.Label>
          <Select.Root
            collection={userCollection}
            value={userId ? [userId] : []}
            onValueChange={(e) => setUserId(e.value[0] ?? "")}
            size="md"
          >
            <Select.Trigger ref={personRef}>
              <Select.ValueText placeholder="Select person..." />
            </Select.Trigger>
            <Select.Content>
              {userItems.map((item) => (
                <Select.Item key={item.value} item={item}>
                  {item.label}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
          <Field.ErrorText>Choose a person.</Field.ErrorText>
        </Field.Root>

        <Field.Root>
          <Field.Label>Role on this project</Field.Label>
          <Select.Root
            collection={allRoleCollection}
            value={[customRoleId ? `CUSTOM:${customRoleId}` : role]}
            onValueChange={(e) => {
              const v = e.value[0] ?? "VIEWER";
              if (v.startsWith("CUSTOM:")) {
                setRole("CUSTOM");
                setCustomRoleId(v.slice(7));
              } else {
                setRole(v);
                setCustomRoleId(undefined);
              }
            }}
            size="md"
          >
            <Select.Trigger>
              <Select.ValueText />
            </Select.Trigger>
            <Select.Content>
              {allRoleItems.map((item) => (
                <Select.Item key={item.value} item={item}>
                  {item.label}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </Field.Root>

        <Text fontSize="sm" color="fg.subtle">
          If they&apos;re already on the team, this overrides their team role for this project only.
        </Text>
      </VStack>
    </Dialog>
  );
}

// ── Project row ───────────────────────────────────────────────────────────────

function ProjectSection({
  project,
  teamId,
  access,
  organizationId,
  canManage,
  department,
}: {
  project: { id: string; name: string };
  teamId: string;
  access: ProjectAccessEntry[];
  organizationId: string;
  canManage: boolean;
  department: ReturnType<typeof useDepartmentColumn>;
}) {
  const showErrorToast = useShowErrorToast();
  const [expanded, setExpanded] = useState(false);
  const [addingPerson, setAddingPerson] = useState(false);
  const { openDrawer } = useDrawer();
  const queryClient = api.useUtils();

  const revokeGrant = api.authz.revokeGrant.useMutation({
    onSuccess: () => {
      void queryClient.team.getTeamsWithGrants.invalidate();
    },
    onError: (e) => showErrorToast({ error: e, fallbackTitle: "Couldn't remove the access" }),
  });

  const inherited = access.filter((a) => a.source === "team");
  const projectLevel = access.filter((a) => a.source !== "team");
  const hasOverrides = projectLevel.length > 0;

  return (
    <>
      <Box mb={2}>
        <Card variant="frame" padding="none">
          <HStack
            px={3}
            py={2}
            cursor="pointer"
            onClick={() => setExpanded((v) => !v)}
            _hover={{ bg: "bg.subtle" }}
          >
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <Text fontSize="sm" fontWeight="medium" truncate minWidth={0} title={project.name}>
              📁 {project.name}
            </Text>
            {hasOverrides && (
              <Badge colorPalette="orange" size="sm">
                has overrides
              </Badge>
            )}
            <Spacer />
            <Text fontSize="xs" color="fg.subtle">
              {access.length} with access
            </Text>
            {canManage && (
              <Button
                size="xs"
                variant="ghost"
                color="fg.subtle"
                onClick={(e) => {
                  e.stopPropagation();
                  openDrawer(EditProjectDrawerToken, {
                    projectId: project.id,
                    projectName: project.name,
                    currentTeamId: teamId,
                  });
                }}
              >
                <Pencil size={13} />
                Edit
              </Button>
            )}
            {department.show && canManage && (
              <InlineDepartment
                organizationId={organizationId}
                kind="project"
                entityId={project.id}
                value={department.byProject.get(project.id) ?? null}
                departments={department.departments}
                onAssigned={department.refetch}
              />
            )}
          </HStack>

          {expanded && (
            <Box px={3} pb={3} borderTopWidth="1px">
              {/* Inherited from team */}
              {inherited.length > 0 && (
                <Box mt={3}>
                  <Text
                    fontSize="xs"
                    fontWeight="semibold"
                    color="fg.subtle"
                    textTransform="uppercase"
                    letterSpacing="wider"
                    mb={2}
                  >
                    Inherited from team
                  </Text>
                  {inherited.map((m, i) => (
                    <HStack key={i} py={1} opacity={0.5} fontSize="sm">
                      <MemberAvatar name={m.name} image={m.image} size="xs" />
                      <Text flex={1}>{m.name}</Text>
                      <Badge colorPalette={roleBadgeColor(m.role)} size="sm">
                        <Text truncate maxWidth="160px" title={m.customRoleName ?? m.role}>
                          {m.customRoleName ?? m.role}
                        </Text>
                      </Badge>
                      {m.viaGroupName ? (
                        <Link href="/settings/directory?tab=groups" fontSize="xs" color="purple.fg">
                          via {m.viaGroupName}
                        </Link>
                      ) : (
                        <Text fontSize="xs" color="fg.subtle">
                          from team
                        </Text>
                      )}
                    </HStack>
                  ))}
                </Box>
              )}

              {/* Project-level access */}
              {projectLevel.length > 0 && (
                <Box mt={3}>
                  <Text
                    fontSize="xs"
                    fontWeight="semibold"
                    color="fg.subtle"
                    textTransform="uppercase"
                    letterSpacing="wider"
                    mb={2}
                  >
                    Project-level access
                  </Text>
                  {projectLevel.map((m, i) => (
                    <HStack key={i} py={1} fontSize="sm">
                      <MemberAvatar name={m.name} image={m.image} size="xs" />
                      <Box flex={1}>
                        <Text display="inline">{m.name}</Text>
                        {m.source === "override" && m.teamRole && (
                          <Text as="span" fontSize="xs" color="fg.subtle" ml={2}>
                            team role: {m.teamRole}
                          </Text>
                        )}
                      </Box>
                      {m.source === "override" && (
                        <Badge colorPalette="orange" size="sm">
                          override
                        </Badge>
                      )}
                      <Badge colorPalette={roleBadgeColor(m.role)} size="sm">
                        {m.role}
                      </Badge>
                      {canManage && m.bindingId && (
                        <Button
                          size="xs"
                          variant="ghost"
                          color={m.source === "override" ? "accent.fg" : "fg.subtle"}
                          title={
                            m.source === "override"
                              ? "Remove override, revert to team role"
                              : "Remove project access"
                          }
                          loading={revokeGrant.isPending}
                          onClick={() =>
                            revokeGrant.mutate({
                              organizationId,
                              grantId: m.bindingId!,
                            })
                          }
                        >
                          {m.source === "override" ? (
                            <HStack gap={1}>
                              <RotateCcw size={12} />
                              <Text>revert</Text>
                            </HStack>
                          ) : (
                            <X size={14} />
                          )}
                        </Button>
                      )}
                    </HStack>
                  ))}
                </Box>
              )}

              {/* Empty state */}
              {projectLevel.length === 0 && inherited.length > 0 && (
                <Text fontSize="xs" color="fg.subtle" fontStyle="italic" mt={2}>
                  No project-level overrides. Everyone uses their team role.
                </Text>
              )}

              {/* Add actions */}
              {canManage && (
                <HStack mt={3} gap={2} flexWrap="wrap">
                  <Button size="xs" variant="outline" onClick={() => setAddingPerson(true)}>
                    <Plus size={12} />
                    Add person to this project
                  </Button>
                </HStack>
              )}
            </Box>
          )}
        </Card>
      </Box>

      {addingPerson && (
        <AddToProjectDialog
          projectId={project.id}
          projectName={project.name}
          organizationId={organizationId}
          open={addingPerson}
          onClose={() => setAddingPerson(false)}
        />
      )}
    </>
  );
}

// ── Team card ─────────────────────────────────────────────────────────────────

// Inline department picker for team and project rows. Reads as one more meta
// item next to "N projects · M members": a leading dot, a normal-case
// "Department" caption, then a compact select.
function InlineDepartment({
  organizationId,
  kind,
  entityId,
  value,
  departments,
  onAssigned,
}: {
  organizationId: string;
  kind: "team" | "project";
  entityId: string;
  value: string | null;
  departments: DepartmentOption[];
  onAssigned: () => Promise<unknown> | undefined;
}) {
  return (
    <HStack gap={2} pl={2} color="fg.subtle" fontSize="sm" onClick={(e) => e.stopPropagation()}>
      <Text>·</Text>
      <Text>Department</Text>
      <DepartmentPicker
        organizationId={organizationId}
        kind={kind}
        entityId={entityId}
        value={value}
        departments={departments}
        onAssigned={onAssigned}
        width="130px"
      />
    </HStack>
  );
}

function TeamMemberRoleControls({
  member,
  organizationId,
  canManage,
  removing,
  onChangeRole,
  onRemove,
}: {
  member: TeamData["directMembers"][number];
  organizationId: string;
  canManage: boolean;
  removing: boolean;
  onChangeRole: (change: { grantId: string; role: string; customRoleId?: string }) => void;
  onRemove: (grantId: string) => void;
}) {
  const roleBadge = (
    <Badge colorPalette={roleBadgeColor(member.role)} size="sm">
      <Text truncate maxWidth="160px" title={member.customRoleName ?? member.role}>
        {member.customRoleName ?? member.role}
      </Text>
    </Badge>
  );
  if (member.viaGroupId) {
    return (
      <>
        {roleBadge}
        <Link href="/settings/directory?tab=groups" fontSize="xs" color="purple.fg">
          via {member.viaGroupName}
        </Link>
      </>
    );
  }
  const grantId = member.bindingId;
  if (!canManage || !grantId) return roleBadge;
  return (
    <>
      <RoleSelect
        value={member.role}
        customRoleId={member.customRoleId}
        organizationId={organizationId}
        onChange={(role, customRoleId) => onChangeRole({ grantId, role, customRoleId })}
      />
      <Button
        size="xs"
        variant="ghost"
        color="fg.subtle"
        loading={removing}
        onClick={() => onRemove(grantId)}
      >
        <X size={14} />
      </Button>
    </>
  );
}

const TEAMS_DOCS_HREF = "https://langwatch.ai/docs/platform/members-and-teams";

function EmptyTeamMembers({ canManage, onAdd }: { canManage: boolean; onAdd: () => void }) {
  return (
    <NoDataInfoBlock
      size="line"
      title="No members yet."
      action={canManage ? { label: "Add a member", onClick: onAdd } : void 0}
      next={[{ kind: "docs", label: "How team access works", href: TEAMS_DOCS_HREF }]}
    />
  );
}

function EmptyTeamProjects({ canCreate, onCreate }: { canCreate: boolean; onCreate: () => void }) {
  return (
    <NoDataInfoBlock
      size="line"
      title="No projects yet."
      action={canCreate ? { label: "Create a project", onClick: onCreate } : void 0}
      next={[{ kind: "docs", label: "How projects and teams relate", href: TEAMS_DOCS_HREF }]}
    />
  );
}

function TeamCard({
  team,
  organizationId,
  canManage,
}: {
  team: TeamData;
  organizationId: string;
  canManage: boolean;
}) {
  const showErrorToast = useShowErrorToast();
  const [expanded, setExpanded] = useState(false);
  const [addingMember, setAddingMember] = useState(false);
  const { openDrawer } = useDrawer();
  const host = useOrganizationHost();
  const queryClient = api.useUtils();
  const governanceEnabled = useOrganizationHost().isFeatureEnabled(
    FrontendFlags.release_ui_ai_governance_enabled,
  );
  const department = useDepartmentColumn(organizationId, governanceEnabled);

  const revokeGrant = api.authz.revokeGrant.useMutation({
    onSuccess: () => {
      void queryClient.team.getTeamsWithGrants.invalidate();
    },
    onError: (e) => showErrorToast({ error: e, fallbackTitle: "Couldn't remove the member" }),
  });

  const changeGrantRole = api.authz.changeGrantRole.useMutation({
    onSuccess: () => {
      void queryClient.team.getTeamsWithGrants.invalidate();
    },
    onError: (e) =>
      showErrorToast({
        error: e,
        fallbackTitle: "Couldn't update the member's role",
      }),
  });

  const existingMemberIds = team.directMembers.flatMap((m) => (m.userId ? [m.userId] : []));

  return (
    <>
      <Card padding="none">
        {/* Team header */}
        <HStack
          px={4}
          py={3}
          cursor="pointer"
          onClick={() => setExpanded((v) => !v)}
          _hover={{ bg: "bg.subtle" }}
        >
          {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          <Text fontWeight="semibold" truncate minWidth={0} title={team.name}>
            {team.name}
          </Text>
          <Spacer />
          <Text fontSize="sm" color="fg.subtle">
            {team.projects.length} {team.projects.length === 1 ? "project" : "projects"}
            {" · "}
            {team.directMembers.length} {team.directMembers.length === 1 ? "member" : "members"}
            {team.projectOnlyAccess.length > 0 &&
              ` · ${team.projectOnlyAccess.length} via projects`}
          </Text>
          {department.show && canManage && (
            <InlineDepartment
              organizationId={organizationId}
              kind="team"
              entityId={team.id}
              value={department.byTeam.get(team.id) ?? null}
              departments={department.departments}
              onAssigned={department.refetch}
            />
          )}
          {canManage && (
            <Link href={`/settings/teams/${team.slug}`} onClick={(e) => e.stopPropagation()}>
              <Button size="xs" variant="ghost" color="fg.subtle">
                <Pencil size={13} />
                Edit
              </Button>
            </Link>
          )}
        </HStack>

        {expanded && (
          <Box padding={5} paddingTop={0} borderTopWidth="1px">
            {/* ── Team members (team-scoped grants, editable) ── */}
            <Box mt={4}>
              <HStack mb={3}>
                <Text
                  fontSize="xs"
                  fontWeight="semibold"
                  color="fg.subtle"
                  textTransform="uppercase"
                  letterSpacing="wider"
                >
                  Team members
                </Text>
                <Spacer />
                {canManage && (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={(e) => {
                      e.stopPropagation();
                      setAddingMember(true);
                    }}
                  >
                    <Plus size={12} />
                    Add to team
                  </Button>
                )}
              </HStack>

              {team.directMembers.length === 0 ? (
                <EmptyTeamMembers canManage={canManage} onAdd={() => setAddingMember(true)} />
              ) : (
                team.directMembers.map((m, i, arr) => (
                  <HStack
                    key={i}
                    py={2}
                    borderBottomWidth={i < arr.length - 1 ? "1px" : "0"}
                    borderColor="border.muted"
                    opacity={m.viaGroupId ? 0.7 : 1}
                  >
                    <MemberAvatar name={m.name} image={m.image} size="xs" />
                    <Text fontSize="sm" flex={1}>
                      {m.name}
                    </Text>
                    <TeamMemberRoleControls
                      member={m}
                      organizationId={organizationId}
                      canManage={canManage}
                      removing={revokeGrant.isPending}
                      onChangeRole={({ grantId, role, customRoleId }) =>
                        changeGrantRole.mutate({
                          organizationId,
                          grantId,
                          roleId: grantRoleId({ role, customRoleId }),
                        })
                      }
                      onRemove={(grantId) =>
                        revokeGrant.mutate({
                          organizationId,
                          grantId,
                        })
                      }
                    />
                  </HStack>
                ))
              )}
              <Text fontSize="xs" color="fg.subtle" mt={2}>
                Editing a role here changes their team-level access, inherited by all projects
                below.
              </Text>
            </Box>

            {/* ── Project-only access (read-only at team level) ── */}
            {team.projectOnlyAccess.length > 0 && (
              <Box mt={5}>
                <Text
                  fontSize="xs"
                  fontWeight="semibold"
                  color="fg.subtle"
                  textTransform="uppercase"
                  letterSpacing="wider"
                  mb={3}
                >
                  Also has access via projects
                </Text>
                {team.projectOnlyAccess.map((m, i) => (
                  <HStack
                    key={i}
                    py={2}
                    fontSize="sm"
                    borderBottomWidth={i < team.projectOnlyAccess.length - 1 ? "1px" : "0"}
                    borderColor="border.muted"
                  >
                    <MemberAvatar name={m.name} image={m.image} size="xs" />
                    <Text flex={1}>{m.name}</Text>
                    <Badge colorPalette={roleBadgeColor(m.role)} size="sm">
                      {m.role}
                    </Badge>
                    <Text fontSize="xs" color="fg.subtle">
                      on
                    </Text>
                    <Badge colorPalette="green" size="sm">
                      <Text as="span" truncate maxWidth="200px" title={m.projectName}>
                        📁 {m.projectName}
                      </Text>
                    </Badge>
                    <Link
                      fontSize="xs"
                      color="purple.fg"
                      href="#"
                      onClick={(e) => {
                        e.preventDefault();
                        setExpanded(true);
                      }}
                    >
                      Edit in project →
                    </Link>
                  </HStack>
                ))}
              </Box>
            )}

            {/* ── Projects ── */}
            <Box mt={5}>
              <HStack mb={3}>
                <Text
                  fontSize="xs"
                  fontWeight="semibold"
                  color="fg.subtle"
                  textTransform="uppercase"
                  letterSpacing="wider"
                >
                  Projects
                </Text>
                <Spacer />
                {host.hasPermission("project:create") && (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={(e) => {
                      e.stopPropagation();
                      openDrawer(CreateProjectDrawerToken, {
                        defaultTeamId: team.id,
                      });
                    }}
                  >
                    <Plus size={12} />
                    Add project
                  </Button>
                )}
              </HStack>
              {team.projects.length === 0 ? (
                <EmptyTeamProjects
                  canCreate={host.hasPermission("project:create")}
                  onCreate={() => openDrawer(CreateProjectDrawerToken, { defaultTeamId: team.id })}
                />
              ) : (
                team.projects.map((proj) => (
                  <ProjectSection
                    key={proj.id}
                    project={proj}
                    teamId={team.id}
                    access={team.projectAccess[proj.id] ?? []}
                    organizationId={organizationId}
                    canManage={canManage}
                    department={department}
                  />
                ))
              )}
            </Box>
          </Box>
        )}
      </Card>

      {addingMember && (
        <AddToTeamDialog
          teamId={team.id}
          teamName={team.name}
          organizationId={organizationId}
          existingMemberIds={existingMemberIds}
          open={addingMember}
          onClose={() => setAddingMember(false)}
        />
      )}
    </>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function TeamsScreen() {
  const { organization } = useOrganizationTeamProject();
  const host = useOrganizationHost();
  const { openDrawer } = useDrawer();

  const teams = api.team.getTeamsWithGrants.useQuery(
    { organizationId: organization?.id ?? "" },
    { enabled: !!organization },
  );
  const counts = api.organization.getDirectoryCounts.useQuery(
    { organizationId: organization?.id ?? "" },
    { enabled: !!organization && host.hasOrganizationPermission("organization:manage") },
  );
  const personalLine = personalWorkspacesLine(counts.data?.personalWorkspaces ?? 0);

  const canManage = host.hasPermission("team:manage");

  if (!organization) return null;

  return (
    <VStack gap={6} width="full" align="start">
      <HStack width="full">
        <Box>
          <Heading size="sm">Teams and projects</Heading>
          <Text fontSize="sm" color="fg.subtle" mt={1}>
            People on a team inherit access to all its projects. Expand a project to add overrides
            or direct access.
          </Text>
        </Box>
        <Spacer />
        {host.hasPermission("project:create") && (
          <PageLayout.HeaderButton
            onClick={() => openDrawer(CreateProjectDrawerToken)}
            data-testid="teams-project-add"
          >
            <Plus size={16} />
            Add project
          </PageLayout.HeaderButton>
        )}
        {canManage && (
          <PageLayout.HeaderButton
            primary
            onClick={() => openDrawer(CreateTeamDrawerToken)}
            data-testid="teams-team-new"
          >
            <Plus size={16} />
            New team
          </PageLayout.HeaderButton>
        )}
      </HStack>

      {teams.isLoading && <SkeletonRows rows={3} />}

      {teams.data?.length === 0 && (
        <NoDataInfoBlock
          size="inline"
          icon={<Users size={24} />}
          title="No teams yet"
          description="Create a team to group people and the projects they work on."
          primaryAction={
            canManage ? (
              <Button size="sm" onClick={() => openDrawer(CreateTeamDrawerToken)}>
                Create a team
              </Button>
            ) : (
              void 0
            )
          }
          next={[
            {
              kind: "docs",
              label: "How teams work",
              href: "https://langwatch.ai/docs/platform/members-and-teams",
            },
          ]}
        />
      )}

      <VStack gap={3} width="full" align="stretch">
        {teams.data?.map((team) => (
          <TeamCard
            key={team.id}
            team={team}
            organizationId={organization.id}
            canManage={canManage}
          />
        ))}
        {personalLine && (
          <HStack
            gap={2}
            paddingX={4}
            paddingY={3}
            borderWidth="1px"
            borderStyle="dashed"
            borderColor="border"
            borderRadius="lg"
            data-testid="teams-personal-workspaces"
          >
            <UserRound size={16} />
            <Text fontSize="sm" color="fg.muted">
              {personalLine}
            </Text>
          </HStack>
        )}
      </VStack>
    </VStack>
  );
}
