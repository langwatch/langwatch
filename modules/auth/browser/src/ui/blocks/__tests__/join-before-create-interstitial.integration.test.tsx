/**
 * @vitest-environment jsdom
 * Join-before-create interstitial: no org created without user choice.
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { JoinLookupDecision } from "@langwatch/identity-contract";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { JoinBeforeCreateInterstitial } from "../join-before-create-interstitial.tsx";

const renderStep = (
  props: Partial<React.ComponentProps<typeof JoinBeforeCreateInterstitial>> = {},
) => {
  const onCreateWorkspace = vi.fn();
  const onJoinOrganization = vi.fn();
  const onAlreadyJoined = vi.fn();
  const result = renderWithDesignSystem(
    <JoinBeforeCreateInterstitial
      verifiedEmail="sam@acme.com"
      onCreateWorkspace={onCreateWorkspace}
      onJoinOrganization={onJoinOrganization}
      onAlreadyJoined={onAlreadyJoined}
      {...props}
    />,
  );
  return { ...result, onCreateWorkspace, onJoinOrganization, onAlreadyJoined };
};

const openToAcme: JoinLookupDecision = {
  outcome: "ask",
  organizations: [{ organizationId: "org_acme", name: "Acme", colleagueCount: 10 }],
};

describe("given a verified address that matches no organization", () => {
  afterEach(() => cleanup());

  describe("when sign-up reaches the join-before-create step", () => {
    /** @scenario With no match, sign-up proceeds to workspace creation */
    /** @scenario With nothing to offer, sign-up continues exactly as before */
    it("renders nothing and continues to workspace creation", async () => {
      const { container, onCreateWorkspace, onJoinOrganization } = renderStep({
        lookup: { outcome: "none" },
      });

      expect(container.innerHTML).toBe("");
      await waitFor(() => {
        expect(onCreateWorkspace).toHaveBeenCalledTimes(1);
      });
      expect(onJoinOrganization).not.toHaveBeenCalled();
    });
  });
});

describe("given an organization open to requests from the domain", () => {
  afterEach(() => cleanup());

  describe("when sign-up reaches the join-before-create step", () => {
    /** @scenario Sign-up offers the team before offering a workspace */
    it("leads with joining and keeps creating as the explicit secondary", async () => {
      const { onCreateWorkspace } = renderStep({ lookup: openToAcme });

      const buttons = await screen.findAllByRole("button");
      // The ORDER is the whole point: today every sign-up mints an
      // organization unconditionally, which is what leaves people alone in a
      // workspace they never chose.
      expect(buttons[0]).toHaveTextContent("Join Acme");
      expect(buttons[1]).toHaveTextContent("Create a new organization");

      // And nothing is created without a click.
      expect(onCreateWorkspace).not.toHaveBeenCalled();
    });

    it("names the organization with a rounded count and nothing more", async () => {
      renderStep({ lookup: openToAcme });

      const join = await screen.findByRole("button", { name: /Join Acme/ });
      // Spelled out, not abbreviated, and no member of Acme is named.
      expect(join).toHaveTextContent("Join Acme (10+ colleagues)");
    });

    /** @scenario Sign-up offers the team before offering a workspace */
    it("keeps the count outside the part a long name truncates", async () => {
      const name = "Acme Engineering Platform and Developer Productivity Group Worldwide";
      renderStep({
        lookup: {
          outcome: "ask",
          organizations: [{ organizationId: "org_long", name, colleagueCount: 20 }],
        },
      });

      const join = await screen.findByRole("button", { name: `Join ${name} (20+ colleagues)` });
      const truncated = join.querySelector(`[title="${name}"]`);
      expect(truncated).toHaveTextContent(`Join ${name}`);
      expect(truncated).not.toHaveTextContent("colleagues");
    });
  });
});

const openToMany = (count: number): JoinLookupDecision => ({
  outcome: "ask",
  organizations: Array.from({ length: count }, (_, index) => ({
    organizationId: `org_${index}`,
    name: index === 0 ? "Acme" : `Acme team ${index}`,
    colleagueCount: index === 0 ? 10 : 1,
  })),
});

/** A row's accessible name: the organization and its rounded count. */
const row = (name: string) => screen.getByRole("button", { name: `Join ${name} (1+ colleague)` });

describe("given a few organizations open to requests from the domain", () => {
  afterEach(() => cleanup());

  describe("when sign-up reaches the join-before-create step", () => {
    /** @scenario A few organizations list as rows with nothing to unfold */
    it("lists every other organization as a row with no toggle and no filter", async () => {
      renderStep({ lookup: openToMany(4) });

      expect(
        await screen.findByRole("button", { name: "Join Acme (10+ colleagues)" }),
      ).toBeInTheDocument();
      expect(screen.getAllByRole("button", { name: /^Join Acme team/ })).toHaveLength(3);
      expect(screen.queryByRole("button", { name: /^Show all/ })).toBeNull();
      expect(screen.queryByRole("textbox")).toBeNull();
    });
  });
});

describe("given many organizations open to requests from the domain", () => {
  afterEach(() => cleanup());

  describe("when sign-up reaches the join-before-create step", () => {
    /** @scenario Many organizations stay one clear choice and a short list */
    it("keeps one primary action and folds the rest behind a toggle", async () => {
      renderStep({ lookup: openToMany(12) });

      expect(
        await screen.findByRole("button", { name: "Join Acme (10+ colleagues)" }),
      ).toBeInTheDocument();
      expect(row("Acme team 1")).toBeInTheDocument();
      expect(row("Acme team 3")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Join Acme team 4 / })).toBeNull();
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.getByRole("button", { name: "Create a new organization" })).toBeInTheDocument();
    });

    /** @scenario Many organizations stay one clear choice and a short list */
    it("reads each row's rounded count out with its name", async () => {
      renderStep({
        lookup: {
          outcome: "ask",
          organizations: [
            { organizationId: "org_acme", name: "Acme", colleagueCount: 20 },
            { organizationId: "org_data", name: "Acme Data", colleagueCount: 10 },
            { organizationId: "org_labs", name: "Acme Labs", colleagueCount: 1 },
            { organizationId: "org_ops", name: "Acme Ops", colleagueCount: 1 },
            { organizationId: "org_qa", name: "Acme QA", colleagueCount: 1 },
          ],
        },
      });

      // The count is half of what a row says, so a screen reader hears it too.
      expect(
        await screen.findByRole("button", { name: "Join Acme Data (10+ colleagues)" }),
      ).toHaveTextContent("10+ colleagues");
      expect(
        screen.getByRole("button", { name: "Join Acme Labs (1+ colleague)" }),
      ).toBeInTheDocument();
    });

    it("lists and filters every organization once asked to show all", async () => {
      const user = userEvent.setup();
      const { onJoinOrganization } = renderStep({ lookup: openToMany(12) });

      await user.click(await screen.findByRole("button", { name: "Show all 11 organizations" }));
      expect(row("Acme team 11")).toBeInTheDocument();

      await user.type(screen.getByRole("textbox", { name: "Search organizations" }), "team 11");
      expect(screen.queryByRole("button", { name: /^Join Acme team 1 / })).toBeNull();
      expect(screen.queryByRole("button", { name: /^Join Acme team 10 / })).toBeNull();

      await user.click(row("Acme team 11"));
      expect(onJoinOrganization).toHaveBeenCalledWith(
        expect.objectContaining({ id: "org_11", name: "Acme team 11" }),
      );
    });
  });

  describe("when the name filter matches nothing", () => {
    let user: ReturnType<typeof userEvent.setup>;

    beforeEach(async () => {
      user = userEvent.setup();
      renderStep({ lookup: openToMany(12) });
      await user.click(await screen.findByRole("button", { name: "Show all 11 organizations" }));
      await user.type(screen.getByRole("textbox", { name: "Search organizations" }), "globex");
    });

    /** @scenario A name filter that matches nothing says so and folds back cleanly */
    it("says no organization matches and offers to clear the search", async () => {
      expect(screen.getByText('No other organization matches "globex".')).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Join Acme team/ })).toBeNull();

      await user.click(screen.getByRole("button", { name: "Clear search" }));
      expect(screen.getByRole("textbox", { name: "Search organizations" })).toHaveValue("");
      expect(row("Acme team 11")).toBeInTheDocument();
    });

    it("puts the caret back in the search after clearing it", async () => {
      await user.click(screen.getByRole("button", { name: "Clear search" }));

      expect(screen.getByRole("textbox", { name: "Search organizations" })).toHaveFocus();
    });

    it("folds back to three rows and clears the query on Show fewer", async () => {
      await user.click(screen.getByRole("button", { name: "Show fewer" }));

      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByText(/No other organization matches/)).toBeNull();
      expect(screen.getAllByRole("button", { name: /^Join Acme team/ })).toHaveLength(3);

      await user.click(screen.getByRole("button", { name: "Show all 11 organizations" }));
      expect(screen.getByRole("textbox", { name: "Search organizations" })).toHaveValue("");
    });
  });
});

describe("given a domain that admits verified colleagues automatically", () => {
  afterEach(() => cleanup());

  describe("when sign-up reaches the join-before-create step", () => {
    /** @scenario Automatic joining skips the step entirely */
    it("shows neither a join offer nor a workspace creation step", async () => {
      const { container, onCreateWorkspace, onJoinOrganization, onAlreadyJoined } = renderStep({
        lookup: {
          outcome: "auto",
          organization: {
            organizationId: "org_acme",
            name: "Acme",
            colleagueCount: 10,
          },
        },
      });

      expect(container.innerHTML).toBe("");
      await waitFor(() => {
        expect(onAlreadyJoined).toHaveBeenCalledTimes(1);
      });
      expect(onCreateWorkspace).not.toHaveBeenCalled();
      expect(onJoinOrganization).not.toHaveBeenCalled();
    });
  });
});

describe("given a request that is already waiting on the admins", () => {
  afterEach(() => cleanup());

  describe("when the requester signs in again", () => {
    /** @scenario A waiting requester can still create a workspace, deliberately */
    it("says who it is waiting on and offers creating anyway as a plain choice", async () => {
      const { onCreateWorkspace } = renderStep({
        lookup: openToAcme,
        pending: [{ organizationId: "org_acme", organizationName: "Acme" }],
      });

      expect(
        await screen.findByText(/waiting for one of their administrators/i),
      ).toBeInTheDocument();
      // Explicit, and never automatic: the request stays open either way.
      expect(
        screen.getByRole("button", {
          name: /Create a new organization anyway/,
        }),
      ).toBeInTheDocument();
      expect(onCreateWorkspace).not.toHaveBeenCalled();
      // The ask is not offered a second time.
      expect(screen.queryByRole("button", { name: /^Join / })).toBeNull();
    });
  });
});

describe("given a request single sign-on raised on an organization the lookup never offers", () => {
  afterEach(() => cleanup());

  const strays: JoinLookupDecision = {
    outcome: "ask",
    organizations: [
      { organizationId: "org_stray_1", name: "ACME", colleagueCount: 1 },
      { organizationId: "org_stray_2", name: "ACME", colleagueCount: 1 },
    ],
  };

  describe("when the requester lands on the join step", () => {
    /** @scenario A request the domain lookup does not carry still shows as waiting */
    it("says the request waits on that organization and offers no workspace", async () => {
      const { onCreateWorkspace } = renderStep({
        lookup: strays,
        pending: [{ organizationId: "org_sso", organizationName: "ACME Corp" }],
      });

      expect(await screen.findByText(/ACME Corp/)).toBeInTheDocument();
      expect(screen.getByText(/waiting for one of their administrators/i)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Join / })).toBeNull();
      expect(onCreateWorkspace).not.toHaveBeenCalled();
    });

    /** @scenario A request the domain lookup does not carry still shows as waiting */
    it("still waits when the lookup has nothing to offer at all", async () => {
      const { onCreateWorkspace } = renderStep({
        lookup: { outcome: "none" },
        pending: [{ organizationId: "org_sso", organizationName: "ACME Corp" }],
      });

      expect(await screen.findByText(/ACME Corp/)).toBeInTheDocument();
      expect(onCreateWorkspace).not.toHaveBeenCalled();
    });
  });

  describe("when the requester waits on two organizations", () => {
    /** @scenario Every waiting request is named */
    it("names both", async () => {
      renderStep({
        lookup: strays,
        pending: [
          { organizationId: "org_sso", organizationName: "ACME Corp" },
          { organizationId: "org_labs", organizationName: "Acme Labs" },
        ],
      });

      const waiting = await screen.findByTestId("join-before-create");
      expect(waiting).toHaveTextContent("ACME Corp");
      expect(waiting).toHaveTextContent("Acme Labs");
    });
  });
});

describe("given a domain whose single sign-on one organization owns", () => {
  afterEach(() => cleanup());

  describe("when a non-member with no request lands on the join step", () => {
    /** @scenario A domain single sign-on owns names that organization instead of offering workspaces */
    it("names the organization, offers no workspace to ask, and keeps creating explicit", async () => {
      const onDeclineJoin = vi.fn();
      const { onCreateWorkspace, onJoinOrganization } = renderStep({
        lookup: { outcome: "sso", organization: { organizationId: "org_sso", name: "ACME Corp" } },
        onDeclineJoin,
      });

      const step = await screen.findByTestId("join-before-create");
      expect(step).toHaveTextContent("ACME Corp");
      expect(step).toHaveTextContent(/administrator/i);
      expect(screen.queryByRole("button", { name: /^Join / })).toBeNull();
      const create = screen.getByRole("button", { name: /Create a new organization/ });
      expect(onCreateWorkspace).not.toHaveBeenCalled();

      // Recorded as a decline, so the welcome screen does not name it a second time.
      await userEvent.click(create);
      expect(onDeclineJoin).toHaveBeenCalledTimes(1);
      expect(onJoinOrganization).not.toHaveBeenCalled();
    });
  });
});

describe("given an address the person has not verified", () => {
  afterEach(() => cleanup());

  describe("when the sign-up flow reaches this point", () => {
    /** @scenario The step never runs before the address is verified */
    it("offers nothing, and no organization name reaches the browser", async () => {
      const { container, onJoinOrganization } = renderStep({
        verified: false,
        // Even handed an answer, an unverified address renders nothing: the
        // gate is the verification, not the absence of a lookup.
        lookup: openToAcme,
      });

      expect(container.innerHTML).toBe("");
      expect(container.innerHTML).not.toContain("Acme");
      expect(onJoinOrganization).not.toHaveBeenCalled();
    });
  });
});

describe("given a verified address on a public email provider", () => {
  afterEach(() => cleanup());

  describe("when a lookup somehow answers with an organization", () => {
    it("still renders nothing, as a second independent guard", async () => {
      const { container } = renderStep({
        verifiedEmail: "sam@gmail.com",
        lookup: openToAcme,
      });

      // The server enforces this too. Two independent places have to fail
      // before strangers are offered to each other.
      expect(container.innerHTML).toBe("");
    });
  });
});
