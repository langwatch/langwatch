/**
 * @vitest-environment jsdom
 *
 * One audit entry about personal projects: people and projects by name, never by id alone.
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 */
import type { WireOf } from "@langwatch/api/web";
import { ListTable } from "@langwatch/design-system/list-table";
import type { EnrichedAuditLog } from "@langwatch/organization-contract";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { renderWithOrganizationHost } from "../../../testing.tsx";
import { AuditLogEntry } from "../audit-log-entry.tsx";

type Row = WireOf<EnrichedAuditLog>;

function renderEntry(overrides: Partial<Row>) {
  const row: Row = {
    id: "audit-1",
    createdAt: "2026-12-23T09:30:00.000Z",
    userId: "adam",
    organizationId: "org-1",
    projectId: null,
    action: "personal_project.view",
    payload: null,
    ipAddress: null,
    userAgent: null,
    error: null,
    args: null,
    user: { id: "adam", name: "Adam", email: "adam@example.com" },
    project: null,
    source: "platform",
    targetKind: null,
    targetId: null,
    targetName: null,
    before: null,
    after: null,
    actorUserId: null,
    actorUser: null,
    channel: "app",
    apiKeyId: null,
    staffAccess: null,
    ...overrides,
  };
  renderWithOrganizationHost(
    <ListTable>
      <ListTable.Body>
        <AuditLogEntry run={{ id: row.id, entries: [row] }} projectLabel={(id) => id} />
      </ListTable.Body>
    </ListTable>,
  );
}

const entry = () => within(screen.getByTestId("audit-log-entry"));

afterEach(() => cleanup());

describe("given a right to look inside personal projects given to Vera", () => {
  const given = {
    action: "personal_project.right_given",
    targetKind: "user",
    targetId: "u-vera",
    targetName: "Vera",
  };

  /** @scenario PP30c The audit log names whose right it was, and every project of a look */
  it("names her in the row and in its details", async () => {
    renderEntry(given);

    expect(entry().getByText("Gave the right to look inside personal projects")).toBeVisible();
    expect(entry().getByText("Vera")).toBeInTheDocument();
    expect(entry().queryByText("u-vera")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(within(screen.getByTestId("audit-log-detail")).getByText("Vera")).toBeInTheDocument();
  });
});

describe("given one look over three personal projects", () => {
  /** @scenario PP30c The audit log names whose right it was, and every project of a look */
  it("counts them in the row and lists their names in its details", async () => {
    renderEntry({
      projects: [
        { id: "p-1", name: "Olive" },
        { id: "p-2", name: "Pip" },
        { id: "p-3", name: null },
      ],
    });

    expect(entry().getByText("3 projects")).toBeInTheDocument();
    expect(entry().queryByText("Not recorded")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Details" }));
    const names = within(screen.getByRole("list", { name: "Projects" })).getAllByRole("listitem");
    expect(names.map((name) => name.textContent)).toEqual([
      "Olive",
      "Pip",
      "A project no longer here",
    ]);
  });
});
