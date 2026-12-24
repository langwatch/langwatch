import { Link as RoutedLink } from "@langwatch/browser-host/link";
import { Dialog } from "@langwatch/design-system/dialog";
import { Drawer } from "@langwatch/design-system/drawer";
import { ListTable } from "@langwatch/design-system/list-table";
import { Menu } from "@langwatch/design-system/menu";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import {
  Badge,
  Box,
  Button,
  Field,
  HStack,
  Input,
  Spacer,
  Text,
  VStack,
  Wrap,
} from "@langwatch/design-system/primitives";
import { Switch } from "@langwatch/design-system/switch";
import { HandledErrorAlert } from "@langwatch/error-views";
import type { AdminUserSortField } from "@langwatch/ops-contract";
import { nowInstant, toDate } from "@langwatch/time";
import { BadgeCheck, MoreVertical, Pencil, PowerOff, SearchX, UserCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useDebounce } from "use-debounce";

import { useOpsToaster, useShowErrorToast } from "../../../../behavior/ops-feedback.ts";
import { useOpsRouter as useRouter } from "../../../../behavior/ops-router.ts";
import { useOpsHost } from "../../../../model/ops-host.ts";
import { impersonateUser } from "../../behavior/admin-client.ts";
import { useAdminList, useAdminUpdate } from "../../behavior/use-admin-resource.ts";
import { useSignUpReviews } from "../../behavior/use-sign-up-reviews.ts";
import { canSettle } from "../../model/sign-up-verdict.ts";
import { nextUserSort, readUserSort, userSortParams, withUserSort } from "../../model/user-sort.ts";
import { AdminDate, EmptyCell, formatDateTime } from "../elements/admin-cells.tsx";
import { SignUpVerdictTags } from "../elements/sign-up-verdict-tags.tsx";
import { AcceptSignUpDialog } from "./accept-sign-up-dialog.tsx";
import { AdminTable } from "./admin-table-shell.tsx";
interface OrgRef {
  id: string;
  name: string;
}
interface ProjectRef {
  id: string;
  name: string;
  slug: string;
}

export interface AdminUser {
  id: string;
  name: string | null;
  email: string | null;
  image: string | null;
  emailVerified: boolean;
  pendingSsoSetup: boolean | null;
  createdAt: string;
  lastLoginAt: string | null;
  deactivatedAt: string | null;
  /**
   * Deduped `{id, name}` list the server maps from orgMemberships — lets the
   * table render each org as its own clickable chip without re-parsing a
   * joined string.
   */
  organizations: OrgRef[];
  /** Same treatment for projects (through org.teams → team.projects). */
  projects: ProjectRef[];
}

const PAGE_SIZE = 25;

export default function UsersView() {
  const router = useRouter();
  // Deep-link support: /ops/users?q=<orgId|userId|email>. The
  // RefChipList on this view already builds those URLs for Org / Project
  // chips, and Customer Pulse links to this page from its registry. Seed the
  // search input once from the URL so an external link lands on the matching
  // row instead of an empty search.
  const initialQueryRef = useRef<string>(typeof router.query.q === "string" ? router.query.q : "");
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState(initialQueryRef.current);
  const [debouncedSearch] = useDebounce(search, 300);
  const [editing, setEditing] = useState<AdminUser | null>(null);
  // Impersonation is driven by a dialog opened from the row-action menu so
  // there's exactly one Dialog instance at a time — avoids the "mount a
  // Dialog per row" smell from the previous ImpersonateButton component.
  const [impersonating, setImpersonating] = useState<AdminUser | null>(null);
  // The row menu closes and its item unmounts, so focus returns to the row's own trigger.
  const menuTriggers = useRef(new Map<string, HTMLElement>());
  const returnFocusTo = useRef<HTMLElement | null>(null);

  const sort = readUserSort(router.query);
  const list = useAdminList<AdminUser>("user", {
    pagination: { page, perPage: PAGE_SIZE },
    sort: userSortParams(sort),
    filter: debouncedSearch ? { query: debouncedSearch } : {},
  });
  const {
    byUser: reviews,
    loaded: reviewsLoaded,
    error: reviewsError,
    retry: retryReviews,
  } = useSignUpReviews({
    userIds: list.data?.data.map((user) => user.id) ?? [],
  });
  const toaster = useOpsToaster();
  const [accepting, setAccepting] = useState<AdminUser | null>(null);
  // The Slack card's Accept lands on /ops/users?q=<userId>&review=accept: open it once.
  const acceptLinkOpened = useRef(router.query.review !== "accept");
  useEffect(() => {
    if (acceptLinkOpened.current) return;
    const linked = list.data?.data.find((user) => user.id === initialQueryRef.current);
    if (!linked || !reviewsLoaded) return;
    acceptLinkOpened.current = true;
    if (canSettle(reviews.get(linked.id))) setAccepting(linked);
    else toaster.create({ title: "This sign-up is already settled", type: "info", duration: 3000 });
  }, [list.data, reviews, reviewsLoaded, toaster]);
  const sortBy = (field: AdminUserSortField) => {
    setPage(1);
    router.replace(
      {
        query: withUserSort({ query: router.query, sort: nextUserSort({ current: sort, field }) }),
      },
      { shallow: true },
    );
  };
  const header = (field: AdminUserSortField, label: string) => (
    <ListTable.SortHeader
      sorted={sort?.field === field ? sort.direction : false}
      onSort={() => sortBy(field)}
    >
      {label}
    </ListTable.SortHeader>
  );

  return (
    <>
      <AdminTable
        title="Users"
        searchValue={search}
        onSearchChange={(v) => {
          setSearch(v);
          setPage(1);
        }}
        searchPlaceholder="Search by ID, name, email, org, or project"
        isLoading={list.isLoading}
        isFetching={list.isFetching}
        error={list.error}
        pagination={{
          page,
          perPage: PAGE_SIZE,
          total: list.data?.total ?? 0,
          onPageChange: setPage,
        }}
      >
        {reviewsError ? (
          <HandledErrorAlert
            error={reviewsError}
            fallbackTitle="Couldn't load the sign-up checks"
            onRetry={retryReviews}
          />
        ) : null}
        <ListTable density="compact" scroll="x" scrollLabel="Users table">
          <ListTable.Header>
            <ListTable.Row>
              {header("id", "ID")}
              {header("name", "Name")}
              {header("email", "Email")}
              {header("organizations", "Organizations")}
              {header("projects", "Projects")}
              {header("createdAt", "Created")}
              {header("lastLoginAt", "Last login")}
              {header("status", "Status")}
              <ListTable.ColumnHeader>Sign-up check</ListTable.ColumnHeader>
              <ListTable.ColumnHeader width={60} align="end" label="Actions" />
            </ListTable.Row>
          </ListTable.Header>
          <ListTable.Body>
            {list.data?.data.length === 0 && (
              <ListTable.SpanRow columns={10}>
                <NoDataInfoBlock
                  icon={<SearchX />}
                  title="No users match your search."
                  description="Try a different search or clear the filter to see all records."
                />
              </ListTable.SpanRow>
            )}
            {list.data?.data.map((user) => (
              <ListTable.Row key={user.id}>
                <ListTable.IdCell value={user.id} label="user ID" />
                <ListTable.Cell>{user.name ?? <EmptyCell />}</ListTable.Cell>
                <ListTable.Cell>{user.email ?? <EmptyCell />}</ListTable.Cell>
                <ListTable.Cell>
                  <RefChipList refs={user.organizations} resource="organizations" />
                </ListTable.Cell>
                <ListTable.Cell>
                  <RefChipList refs={user.projects} resource="projects" />
                </ListTable.Cell>
                <ListTable.Cell>
                  <AdminDate value={user.createdAt} display="date" />
                </ListTable.Cell>
                <ListTable.Cell>
                  <AdminDate value={user.lastLoginAt} display="datetime" />
                </ListTable.Cell>
                <ListTable.Cell>
                  <UserStatusBadge user={user} />
                </ListTable.Cell>
                <ListTable.Cell>
                  <SignUpVerdictTags review={reviews.get(user.id)} />
                </ListTable.Cell>
                <ListTable.Cell align="end">
                  <Box width="full" height="full" display="flex" justifyContent="end">
                    <Menu.Root>
                      <Menu.Trigger
                        ref={(element) => {
                          if (element) menuTriggers.current.set(user.id, element);
                          else menuTriggers.current.delete(user.id);
                        }}
                      >
                        <MoreVertical size={16} />
                      </Menu.Trigger>
                      <Menu.Content>
                        <Menu.Item value="edit" onClick={() => setEditing(user)}>
                          <Pencil size={16} />
                          Edit
                        </Menu.Item>
                        {!user.deactivatedAt && (
                          <Menu.Item
                            value="impersonate"
                            onClick={() => {
                              returnFocusTo.current = menuTriggers.current.get(user.id) ?? null;
                              setImpersonating(user);
                            }}
                          >
                            <UserCheck size={16} />
                            Impersonate
                          </Menu.Item>
                        )}
                        {canSettle(reviews.get(user.id)) && (
                          <Menu.Item value="accept-sign-up" onClick={() => setAccepting(user)}>
                            <BadgeCheck size={16} />
                            Accept sign-up
                          </Menu.Item>
                        )}
                        {canSettle(reviews.get(user.id)) && (
                          <Menu.Item value="switch-off" asChild>
                            <RoutedLink
                              href={`/ops/suspensions?suspend=${encodeURIComponent(user.id)}`}
                            >
                              <PowerOff size={16} />
                              Switch off
                            </RoutedLink>
                          </Menu.Item>
                        )}
                      </Menu.Content>
                    </Menu.Root>
                  </Box>
                </ListTable.Cell>
              </ListTable.Row>
            ))}
          </ListTable.Body>
        </ListTable>
      </AdminTable>

      <UserEditDrawer user={editing} onClose={() => setEditing(null)} />
      <AcceptSignUpDialog user={accepting} onClose={() => setAccepting(null)} />
      <ImpersonateDialog
        user={impersonating}
        onClose={() => setImpersonating(null)}
        finalFocusEl={() => returnFocusTo.current}
      />
    </>
  );
}

/** Where an account stands, as the one badge its row shows. */
function UserStatusBadge({ user }: { user: AdminUser }) {
  if (user.deactivatedAt) {
    return (
      <Badge colorPalette="red" size="sm">
        Deactivated
      </Badge>
    );
  }
  if (user.pendingSsoSetup) {
    return (
      <Badge colorPalette="yellow" size="sm">
        Pending SSO
      </Badge>
    );
  }
  if (user.emailVerified) {
    return (
      <Badge colorPalette="green" size="sm">
        Active
      </Badge>
    );
  }
  return (
    <Badge colorPalette="gray" size="sm">
      Unverified
    </Badge>
  );
}

export function ImpersonateDialog({
  user,
  onClose,
  finalFocusEl,
}: {
  user: AdminUser | null;
  onClose: () => void;
  /** Where focus lands on close; the opener's menu item has gone by then. */
  finalFocusEl?: () => HTMLElement | null;
}) {
  const showErrorToast = useShowErrorToast();
  const toaster = useOpsToaster();
  const host = useOpsHost();
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(false);
  const reasonRef = useRef<HTMLInputElement>(null);

  // Re-seed the reason on every new target user — prevents leaking one
  // reason across multiple impersonation attempts.
  useEffect(() => {
    if (user) setReason("");
  }, [user]);

  const submit = async () => {
    if (!user) return;
    const trimmed = reason.trim();
    if (!trimmed) {
      toaster.create({
        title: "Reason is required",
        description: "Saved to the audit log alongside the impersonation.",
        type: "error",
        duration: 3000,
      });
      return;
    }
    setLoading(true);
    try {
      await impersonateUser({
        userIdToImpersonate: user.id,
        reason: trimmed,
      });
      // The application decides where an impersonated session lands, and it is
      // a navigation rather than a page load: `window.location` is one of the
      // browser reaches ADR-004 seals off from a screen closure.
      host.navigate("/");
    } catch (err) {
      showErrorToast({
        error: err,
        fallbackTitle: "Couldn't impersonate the user",
      });
      setLoading(false);
    }
  };

  return (
    <Dialog
      open={!!user}
      onClose={onClose}
      title="Impersonate user"
      busy={loading}
      initialFocusEl={() => reasonRef.current}
      finalFocusEl={finalFocusEl}
      primaryAction={{ label: "Impersonate", onClick: submit, loading }}
    >
      <VStack gap={3} align="stretch">
        <Text fontSize="sm" color="fg.muted">
          You will sign in as{" "}
          <Text as="span" fontWeight="semibold" color="fg">
            {user?.name ?? user?.email ?? user?.id}
          </Text>
          . The reason below is saved to the audit log.
        </Text>
        <Field.Root required>
          <Field.Label>Reason</Field.Label>
          <Input
            ref={reasonRef}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void submit();
              }
            }}
            placeholder="e.g. Debugging a stuck trace reported by support ticket #…"
            disabled={loading}
          />
        </Field.Root>
      </VStack>
    </Dialog>
  );
}

function UserEditDrawer({ user, onClose }: { user: AdminUser | null; onClose: () => void }) {
  const showErrorToast = useShowErrorToast();
  const toaster = useOpsToaster();
  const update = useAdminUpdate<AdminUser>("user");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [image, setImage] = useState("");
  const [pendingSsoSetup, setPendingSsoSetup] = useState(false);
  const [deactivate, setDeactivate] = useState(false);

  // Re-seed the form every time the drawer opens on a different user.
  useEffect(() => {
    if (!user) return;
    setName(user.name ?? "");
    setEmail(user.email ?? "");
    setImage(user.image ?? "");
    setPendingSsoSetup(!!user.pendingSsoSetup);
    setDeactivate(!!user.deactivatedAt);
  }, [user]);

  const handleSave = () => {
    if (!user) return;
    const data: Record<string, unknown> = {};
    if (name !== (user.name ?? "")) data.name = name;
    if (email !== (user.email ?? "")) data.email = email;
    if (image !== (user.image ?? "")) data.image = image || null;
    if (pendingSsoSetup !== !!user.pendingSsoSetup) {
      data.pendingSsoSetup = pendingSsoSetup;
    }
    const currentlyDeactivated = !!user.deactivatedAt;
    if (deactivate !== currentlyDeactivated) {
      data.deactivatedAt = deactivate ? toDate(nowInstant()).toISOString() : null;
    }
    if (Object.keys(data).length === 0) {
      onClose();
      return;
    }
    update.mutate(
      { id: user.id, data },
      {
        onSuccess: () => {
          toaster.create({
            title: "User updated",
            type: "success",
            duration: 3000,
          });
          onClose();
        },
        onError: (err) =>
          showErrorToast({
            error: err,
            fallbackTitle: "Couldn't update the user",
          }),
      },
    );
  };

  return (
    <Drawer
      open={!!user}
      onClose={onClose}
      title="Edit user"
      footer={{
        primaryAction: { label: "Save", onClick: handleSave, loading: update.isPending },
        cancel: { onClick: onClose },
      }}
    >
      {user && (
        <VStack gap={4} align="stretch">
          <Field.Root>
            <Field.Label>Name</Field.Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field.Root>
          <Field.Root>
            <Field.Label>Email</Field.Label>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field.Root>
          <Field.Root>
            <Field.Label>Avatar URL</Field.Label>
            <Input
              type="url"
              value={image}
              onChange={(e) => setImage(e.target.value)}
              placeholder="https://…"
            />
          </Field.Root>
          <ToggleRow
            label="Pending SSO setup"
            hint="Allows first-time SSO provider linking."
            checked={pendingSsoSetup}
            onChange={setPendingSsoSetup}
          />
          <ToggleRow
            label="Deactivated"
            hint="Revokes sessions + blocks new logins until reactivated."
            checked={deactivate}
            onChange={setDeactivate}
          />
          <VStack align="start" gap={0} pt={2}>
            <Text fontSize="xs" color="fg.muted">
              User ID: {user.id}
            </Text>
            <Text fontSize="xs" color="fg.muted">
              Created: {formatDateTime(user.createdAt)}
            </Text>
            <Text fontSize="xs" color="fg.muted">
              Last login: {formatDateTime(user.lastLoginAt)}
            </Text>
          </VStack>
        </VStack>
      )}
    </Drawer>
  );
}

/**
 * Renders clickable chips for the Users table's Organizations/Projects
 * columns. Each chip deep-links to the matching instance admin list page with
 * the row's id pre-loaded into `q`, landing on a filtered single-row view.
 */
function RefChipList({
  refs,
  resource,
}: {
  refs: { id: string; name: string }[] | string | null | undefined;
  resource: "organizations" | "projects";
}) {
  // Defend against legacy shape: prior server versions returned a
  // comma-joined string for these columns, and a cold dev server + cached
  // response can still deliver that on first hit. Render it as plain text
  // instead of crashing with `.map is not a function`.
  if (typeof refs === "string") {
    return refs ? <Text fontSize="xs">{refs}</Text> : <EmptyCell />;
  }
  if (!Array.isArray(refs) || refs.length === 0) return <EmptyCell />;
  return (
    <Wrap gap={1} minWidth={0} maxWidth="60">
      {refs.slice(0, 2).map((ref) => (
        <Badge key={ref.id} variant="outline" asChild maxWidth="full">
          <RoutedLink href={`/ops/${resource}?q=${encodeURIComponent(ref.id)}`}>
            <Text as="span" truncate>
              {ref.name}
            </Text>
          </RoutedLink>
        </Badge>
      ))}
      {refs.length > 2 && (
        <Menu.Root>
          <Menu.Trigger asChild>
            <Button
              size="xs"
              variant="ghost"
              aria-label={`Show ${refs.length - 2} more ${resource}`}
            >
              +{refs.length - 2} more
            </Button>
          </Menu.Trigger>
          <Menu.Content maxHeight="80" overflowY="auto">
            {refs.slice(2).map((ref) => (
              <Menu.Item key={ref.id} value={ref.id} asChild>
                <RoutedLink href={`/ops/${resource}?q=${encodeURIComponent(ref.id)}`}>
                  {ref.name}
                </RoutedLink>
              </Menu.Item>
            ))}
          </Menu.Content>
        </Menu.Root>
      )}
    </Wrap>
  );
}

function ToggleRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <Field.Root>
      <HStack width="full">
        <VStack align="start" gap={0}>
          <Field.Label>{label}</Field.Label>
          <Text fontSize="xs" color="fg.muted">
            {hint}
          </Text>
        </VStack>
        <Spacer />
        <Switch
          colorPalette="accent"
          checked={checked}
          onCheckedChange={(e) => onChange(e.checked)}
        />
      </HStack>
    </Field.Root>
  );
}
