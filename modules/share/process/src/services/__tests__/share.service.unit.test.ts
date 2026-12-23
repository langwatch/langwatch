import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  ShareLinkExhaustedError,
  ShareLinkExpiredError,
  ShareLinkForbiddenError,
  ShareLinkNotFoundError,
  PinnedToActiveShareError,
  type ShareViewer,
  type ShareWithProject,
  TraceSharingDisabledError,
} from "@langwatch/share-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import {
  createShareTestAuthz,
  createShareTestDataRetention,
  createShareTestProjects,
  createShareTestStoredObjects,
  shareTestProject,
} from "../../app/__tests__/share.fixture.ts";
import { MemoryShareRepositories } from "../../repositories/memory/memory.share.repositories.ts";
import type { ShareCacheRepository } from "../../repositories/share-cache.repository.ts";
import type { ShareRepository } from "../../repositories/share.repository.ts";
import { ShareService } from "../share.service.ts";

const ORG_ID = "org_1";
const PROJECT_ID = "project_1";

function buildShare(overrides: Partial<ShareWithProject> = {}): ShareWithProject {
  return {
    id: "share_1",
    token: "tok_abc",
    resourceType: "TRACE",
    resourceId: "trace_a",
    threadId: null,
    projectId: PROJECT_ID,
    userId: null,
    visibility: "PUBLIC",
    expiresAt: null,
    maxViews: null,
    viewCount: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    project: {
      traceSharingEnabled: true,
      team: {
        organizationId: ORG_ID,
        organization: { traceSharingEnabled: true },
      },
    },
    ...overrides,
  } as ShareWithProject;
}

const anonymousViewer: ShareViewer = { type: "anonymous" };
const userViewer: ShareViewer = { type: "user", id: "user_1" };

describe("ShareService", () => {
  let repo: ShareRepository;
  // Not typed as DataRetentionApi/AuthzApi (owned by other modules, whose
  // shorthand method signatures are an unbound-method risk we can't fix
  // here): the inferred property-function shape avoids that; the real
  // contract types are cast in only at the `.create()` call below.
  let dataRetention: { autoUnpin: Mock; autoPin: Mock; unpin: Mock };
  let permissions: { getDecision: Mock; findClosedPersonalProjects: Mock };
  let projects: Pick<ProjectApi, "findTraceSharingConfig" | "findById">;
  let cache: ShareCacheRepository;
  let pictures: ReturnType<typeof createShareTestStoredObjects>;
  let service: ShareService;

  beforeEach(() => {
    repo = {
      findByToken: vi.fn(),
      findById: vi.fn(),
      existsById: vi.fn().mockResolvedValue(false),
      findAllByResource: vi.fn(),
      countActiveForResource: vi.fn().mockResolvedValue(0),
      create: vi.fn(),
      consumeView: vi.fn().mockResolvedValue(true),
      findAllIdsByResource: vi.fn().mockResolvedValue([]),
      deleteById: vi.fn(),
      deleteByResource: vi.fn(),
      findAllTraceShareResourceIds: vi.fn(),
      deleteAllTraceShares: vi.fn(),
    };
    dataRetention = {
      autoUnpin: vi.fn().mockResolvedValue(void 0),
      autoPin: vi.fn().mockResolvedValue(void 0),
      unpin: vi.fn().mockResolvedValue(void 0),
    };
    permissions = {
      getDecision: vi.fn().mockResolvedValue({ permitted: false }),
      findClosedPersonalProjects: vi.fn().mockResolvedValue(new Set()),
    };
    projects = {
      findTraceSharingConfig: vi.fn().mockResolvedValue({
        orgEnabled: true,
        projectEnabled: true,
      }),
      findById: vi.fn().mockResolvedValue(shareTestProject({ id: PROJECT_ID })),
    };
    cache = {
      hasViewing: vi.fn().mockResolvedValue(false),
      recordViewing: vi.fn().mockResolvedValue(void 0),
      findPayload: vi.fn().mockResolvedValue(null),
      setPayload: vi.fn().mockResolvedValue(void 0),
      holdPayloads: vi.fn().mockResolvedValue(void 0),
      isPayloadHeld: vi.fn().mockResolvedValue(false),
    };
    pictures = createShareTestStoredObjects();
    service = ShareService.create({
      repository: repo,
      dataRetention: createApiFixture<DataRetentionApi>(dataRetention),
      permissions: createApiFixture<AuthzApi>(permissions),
      projects,
      cache,
      pictures,
    });
  });

  describe("given resolveForViewer's view accounting", () => {
    /**
     * `maxViews` counts distinct viewings, not requests, so a refresh does not kill a single-view
     * link. Authorization still re-runs on every request; only counting is deduped (ADR-057).
     */
    describe("given the same viewer re-opens a link inside the window", () => {
      beforeEach(() => {
        vi.mocked(repo.findByToken).mockResolvedValue(buildShare());
      });

      /** @scenario One viewing session counts as a single view */
      it("does not consume another view", async () => {
        vi.mocked(cache.hasViewing).mockResolvedValue(true);

        await service.resolveForViewer({
          token: "tok_abc",
          viewer: anonymousViewer,
          viewerKey: "viewer_1",
        });

        expect(repo.consumeView).not.toHaveBeenCalled();
      });

      /** @scenario A viewer refreshing a single-view link keeps access */
      it("still resolves a link their own earlier view already spent", async () => {
        vi.mocked(cache.hasViewing).mockResolvedValue(true);
        vi.mocked(repo.findByToken).mockResolvedValue(buildShare({ maxViews: 1, viewCount: 1 }));

        await expect(
          service.resolveForViewer({
            token: "tok_abc",
            viewer: anonymousViewer,
            viewerKey: "viewer_1",
          }),
        ).resolves.toMatchObject({ id: "share_1" });
      });
    });

    describe("given a viewer opening a link for the first time", () => {
      /** @scenario A different viewer cannot reuse someone else's viewing */
      it("consumes a view", async () => {
        vi.mocked(repo.findByToken).mockResolvedValue(buildShare());
        vi.mocked(cache.hasViewing).mockResolvedValue(false);

        await service.resolveForViewer({
          token: "tok_abc",
          viewer: anonymousViewer,
          viewerKey: "viewer_1",
        });

        expect(repo.consumeView).toHaveBeenCalledTimes(1);
      });
    });

    describe("given a single-view link one viewer has opened", () => {
      const open = async () => {
        const repositories = MemoryShareRepositories.create();
        const shares = ShareService.create({
          repository: repositories.shares,
          dataRetention: createShareTestDataRetention(),
          permissions: createShareTestAuthz(),
          projects: createShareTestProjects(),
          cache: repositories.cache,
          pictures: createShareTestStoredObjects(),
        });
        const { token } = await shares.createShare({
          projectId: PROJECT_ID,
          resourceType: "TRACE",
          resourceId: "trace_a",
          maxViews: 1,
        });
        const openAs = (viewerKey: string) =>
          shares.resolveForViewer({ token, viewer: anonymousViewer, viewerKey });

        await openAs("viewer_1");
        return openAs;
      };

      /** @scenario Only a counted viewing is remembered */
      it("does not remember a viewer it did not count", async () => {
        const openAs = await open();

        await expect(openAs("viewer_2")).rejects.toThrow(ShareLinkExhaustedError);
        await expect(openAs("viewer_2")).rejects.toThrow(ShareLinkExhaustedError);
      });

      it("still lets the first viewer refresh", async () => {
        const openAs = await open();

        await expect(openAs("viewer_1")).resolves.toMatchObject({ resourceId: "trace_a" });
      });
    });

    describe("given no viewer key (dedupe unavailable)", () => {
      it("counts every request, the stricter behaviour", async () => {
        vi.mocked(repo.findByToken).mockResolvedValue(buildShare());
        vi.mocked(cache.hasViewing).mockResolvedValue(true);

        await service.resolveForViewer({
          token: "tok_abc",
          viewer: anonymousViewer,
        });

        expect(cache.hasViewing).not.toHaveBeenCalled();
        expect(cache.recordViewing).not.toHaveBeenCalled();
        expect(repo.consumeView).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("resolveForViewer()", () => {
    describe("given a trace id presented in place of the token", () => {
      /** @scenario Knowing a shared trace's id is not enough to read it */
      it("throws not-found, because no share carries that token", async () => {
        vi.mocked(repo.findByToken).mockResolvedValue(null);

        await expect(
          service.resolveForViewer({ token: "trace-1", viewer: anonymousViewer }),
        ).rejects.toThrow(ShareLinkNotFoundError);
        expect(repo.findByToken).toHaveBeenCalledWith("trace-1");
      });
    });

    describe("given no share matches the token", () => {
      it("throws not-found", async () => {
        vi.mocked(repo.findByToken).mockResolvedValue(null);

        await expect(
          service.resolveForViewer({
            token: "tok_nope",
            viewer: anonymousViewer,
          }),
        ).rejects.toThrow(ShareLinkNotFoundError);
      });
    });

    describe("given the sharing kill switch (org AND project)", () => {
      /**
       * Effective sharing = org AND project. Off at either level makes the link
       * resolve like a bad token. Covers the org-disable half of "Disabling
       * trace sharing for the organization disables it everywhere".
       */
      /** @scenario A link is resolvable only while both org and project allow sharing */
      /** @scenario Disabling trace sharing for the organization disables it everywhere */
      it("throws not-found when the ORGANIZATION disabled sharing", async () => {
        vi.mocked(repo.findByToken).mockResolvedValue(
          buildShare({
            project: {
              traceSharingEnabled: true,
              team: {
                organizationId: ORG_ID,
                organization: { traceSharingEnabled: false },
              },
            },
          }),
        );

        await expect(
          service.resolveForViewer({ token: "tok_abc", viewer: anonymousViewer }),
        ).rejects.toThrow(ShareLinkNotFoundError);
      });

      it("throws the same not-found as a bad token when the PROJECT disabled sharing", async () => {
        vi.mocked(repo.findByToken).mockResolvedValue(
          buildShare({
            project: {
              traceSharingEnabled: false,
              team: {
                organizationId: ORG_ID,
                organization: { traceSharingEnabled: true },
              },
            },
          }),
        );

        await expect(
          service.resolveForViewer({ token: "tok_abc", viewer: anonymousViewer }),
        ).rejects.toThrow(ShareLinkNotFoundError);
      });

      it("resolves when BOTH the org and the project allow sharing", async () => {
        vi.mocked(repo.findByToken).mockResolvedValue(buildShare());

        const share = await service.resolveForViewer({
          token: "tok_abc",
          viewer: anonymousViewer,
        });

        expect(share.id).toBe("share_1");
      });
    });

    describe("given the link expired in the past", () => {
      /** @scenario A timed link stops resolving after its expiry */
      it("throws expired and does not consume a view", async () => {
        vi.mocked(repo.findByToken).mockResolvedValue(
          buildShare({ expiresAt: new Date(Date.now() - 1000) }),
        );

        await expect(
          service.resolveForViewer({ token: "tok_abc", viewer: anonymousViewer }),
        ).rejects.toThrow(ShareLinkExpiredError);
        expect(repo.consumeView).not.toHaveBeenCalled();
      });
    });

    describe("given a public link", () => {
      /** @scenario A public link resolves for an anonymous viewer */
      /** @scenario A link with no expiry and no view cap resolves indefinitely */
      it("grants an anonymous viewer and consumes one view", async () => {
        vi.mocked(repo.findByToken).mockResolvedValue(buildShare());

        const share = await service.resolveForViewer({
          token: "tok_abc",
          viewer: anonymousViewer,
        });

        expect(share.id).toBe("share_1");
        expect(repo.consumeView).toHaveBeenCalledWith({
          id: "share_1",
          projectId: PROJECT_ID,
          maxViews: null,
        });
      });
    });

    describe("given an organization-scoped link", () => {
      it("denies a non-member", async () => {
        vi.mocked(repo.findByToken).mockResolvedValue(buildShare({ visibility: "ORGANIZATION" }));

        await expect(
          service.resolveForViewer({
            token: "tok_abc",
            viewer: anonymousViewer,
          }),
        ).rejects.toThrow(ShareLinkForbiddenError);
        expect(repo.consumeView).not.toHaveBeenCalled();
      });

      /** @scenario An organization link requires a member of the same organization */
      it("grants a member of that organization", async () => {
        vi.mocked(repo.findByToken).mockResolvedValue(buildShare({ visibility: "ORGANIZATION" }));
        vi.mocked(permissions.getDecision).mockResolvedValue({
          permitted: true,
        } as never);

        const share = await service.resolveForViewer({
          token: "tok_abc",
          viewer: userViewer,
        });

        expect(share.id).toBe("share_1");
        expect(permissions.getDecision).toHaveBeenCalledWith({
          userId: "user_1",
          permission: "organization:view",
          scope: { tier: "organization", id: ORG_ID },
        });
      });
    });

    describe("given a project-scoped link", () => {
      /** @scenario A project link requires a member of the same project */
      it("grants a member of that project", async () => {
        vi.mocked(repo.findByToken).mockResolvedValue(buildShare({ visibility: "PROJECT" }));
        vi.mocked(permissions.getDecision).mockResolvedValue({
          permitted: true,
        } as never);

        const share = await service.resolveForViewer({
          token: "tok_abc",
          viewer: userViewer,
        });

        expect(share.id).toBe("share_1");
        expect(permissions.getDecision).toHaveBeenCalledWith({
          userId: "user_1",
          permission: "traces:view",
          scope: { tier: "project", id: PROJECT_ID },
        });
      });

      it("denies a non-member", async () => {
        vi.mocked(repo.findByToken).mockResolvedValue(buildShare({ visibility: "PROJECT" }));

        await expect(
          service.resolveForViewer({ token: "tok_abc", viewer: anonymousViewer }),
        ).rejects.toThrow(ShareLinkForbiddenError);
      });
    });

    describe("given a single-view link", () => {
      /** @scenario A single-view link resolves exactly once */
      /** @scenario One page load counts as one view */
      it("grants the first view through the atomic consume", async () => {
        vi.mocked(repo.findByToken).mockResolvedValue(buildShare({ maxViews: 1, viewCount: 0 }));

        const share = await service.resolveForViewer({
          token: "tok_abc",
          viewer: anonymousViewer,
        });

        expect(share.id).toBe("share_1");
        expect(repo.consumeView).toHaveBeenCalledWith({
          id: "share_1",
          projectId: PROJECT_ID,
          maxViews: 1,
        });
      });

      it("throws exhausted once the view was already spent, without a write attempt", async () => {
        vi.mocked(repo.findByToken).mockResolvedValue(buildShare({ maxViews: 1, viewCount: 1 }));

        await expect(
          service.resolveForViewer({ token: "tok_abc", viewer: anonymousViewer }),
        ).rejects.toThrow(ShareLinkExhaustedError);
        expect(repo.consumeView).not.toHaveBeenCalled();
      });

      describe("when a simultaneous open won the race for the last view", () => {
        /**
         * The read said a view remained, but the atomic conditional UPDATE
         * matched zero rows because another request consumed it in between.
         * The loser must be denied — check-then-increment would have admitted
         * both viewers through a single-view link.
         */
        /** @scenario Simultaneous opens cannot beat the view cap */
        it("throws exhausted when the atomic consume reports no view left", async () => {
          vi.mocked(repo.findByToken).mockResolvedValue(buildShare({ maxViews: 1, viewCount: 0 }));
          vi.mocked(repo.consumeView).mockResolvedValue(false);

          await expect(
            service.resolveForViewer({
              token: "tok_abc",
              viewer: anonymousViewer,
            }),
          ).rejects.toThrow(ShareLinkExhaustedError);
        });
      });
    });
  });

  describe("createShare()", () => {
    /** @scenario Creating a share link for a trace mints a high-entropy token */
    it("mints an unprefixed 32-char high-entropy token and auto-pins the trace", async () => {
      vi.mocked(repo.create).mockImplementation(
        async (params) => ({ ...params, id: "share_1" }) as never,
      );

      await service.createShare({
        projectId: PROJECT_ID,
        resourceType: "TRACE",
        resourceId: "trace_a",
      });

      const created = vi.mocked(repo.create).mock.calls[0]![0];
      expect(created.token).toMatch(/^[0-9A-Za-z]{32}$/);
      expect(dataRetention.autoPin).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        traceId: "trace_a",
      });
    });

    describe("when the project disabled trace sharing", () => {
      it("refuses to mint a link", async () => {
        vi.mocked(projects.findTraceSharingConfig).mockResolvedValue({
          orgEnabled: true,
          projectEnabled: false,
        });

        await expect(
          service.createShare({
            projectId: PROJECT_ID,
            resourceType: "TRACE",
            resourceId: "trace_a",
          }),
        ).rejects.toThrow(TraceSharingDisabledError);
        expect(repo.create).not.toHaveBeenCalled();
      });
    });

    describe("when sharing a trace", () => {
      /**
       * Thread sharing is parked: a THREAD-typed link has no renderable
       * payload, so no code path may bind a link to a conversation until the
       * aggregate can carry one. See ADR-057's follow-ups.
       */
      /** @scenario A share link covers the trace alone */
      it("never binds the link to a conversation", async () => {
        vi.mocked(repo.create).mockImplementation(
          async (params) => ({ ...params, id: "share_1" }) as never,
        );

        await service.createShare({
          projectId: PROJECT_ID,
          resourceType: "TRACE",
          resourceId: "trace_a",
        });

        expect(vi.mocked(repo.create).mock.calls[0]![0]).not.toHaveProperty("threadId");
      });
    });

    it("rolls the link back when auto-pinning fails", async () => {
      vi.mocked(repo.create).mockResolvedValue({ id: "share_1" } as never);
      vi.mocked(dataRetention.autoPin).mockRejectedValue(new Error("boom"));

      await expect(
        service.createShare({
          projectId: PROJECT_ID,
          resourceType: "TRACE",
          resourceId: "trace_a",
        }),
      ).rejects.toThrow("boom");

      expect(repo.deleteById).toHaveBeenCalledWith({
        id: "share_1",
        projectId: PROJECT_ID,
      });
    });

    describe("when the rollback delete ALSO fails", () => {
      it("propagates the original pin error, not the rollback error", async () => {
        vi.mocked(repo.create).mockResolvedValue({ id: "share_1" } as never);
        vi.mocked(dataRetention.autoPin).mockRejectedValue(new Error("pin failed"));
        vi.mocked(repo.deleteById).mockRejectedValue(new Error("rollback failed"));

        // The caller must see the real cause (pin failed), never the masking
        // rollback error. The rollback failure is logged, not thrown.
        await expect(
          service.createShare({
            projectId: PROJECT_ID,
            resourceType: "TRACE",
            resourceId: "trace_a",
          }),
        ).rejects.toThrow("pin failed");
      });
    });
  });

  describe("revokeById()", () => {
    describe("when other links still cover the trace", () => {
      it("revokes the link but keeps the trace pinned", async () => {
        vi.mocked(repo.findById).mockResolvedValue(buildShare());
        vi.mocked(repo.countActiveForResource).mockResolvedValue(1);

        await service.revokeById({ id: "share_1", projectId: PROJECT_ID });

        expect(repo.deleteById).toHaveBeenCalledWith({
          id: "share_1",
          projectId: PROJECT_ID,
        });
        expect(dataRetention.autoUnpin).not.toHaveBeenCalled();
      });
    });

    describe("when it was the trace's last link", () => {
      /** @scenario A revoked link stops resolving */
      it("revokes the link and auto-unpins the trace", async () => {
        vi.mocked(repo.findById).mockResolvedValue(buildShare());
        vi.mocked(repo.countActiveForResource).mockResolvedValue(0);

        await service.revokeById({ id: "share_1", projectId: PROJECT_ID });

        expect(dataRetention.autoUnpin).toHaveBeenCalledWith({
          projectId: PROJECT_ID,
          traceId: "trace_a",
        });
      });
    });

    describe("when the link belongs to another project", () => {
      it("does nothing — the lookup is project-scoped, so it returns null", async () => {
        // tryFindById is scoped by projectId now, so a cross-tenant id never
        // resolves; the service just no-ops on the null.
        vi.mocked(repo.findById).mockResolvedValue(null);

        await service.revokeById({ id: "share_1", projectId: PROJECT_ID });

        expect(repo.findById).toHaveBeenCalledWith({
          id: "share_1",
          projectId: PROJECT_ID,
        });
        expect(repo.deleteById).not.toHaveBeenCalled();
      });
    });
  });

  describe("given a share page's outside pictures", () => {
    const CAT = "https://pics.test/cat.png";
    const SEAL = `seal.share_1.${PROJECT_ID}`;
    const ask = () => service.proxyPicture({ sig: SEAL, callerAddress: "203.0.113.9" });
    const sharingOff = (organizationOn: boolean, projectOn: boolean) =>
      buildShare({
        project: {
          traceSharingEnabled: projectOn,
          team: { organizationId: ORG_ID, organization: { traceSharingEnabled: organizationOn } },
        },
      });

    it("relays the picture while the link is live", async () => {
      vi.mocked(repo.findById).mockResolvedValue(buildShare());

      const response = await ask();

      expect(response.status).toBe(200);
      expect(repo.findById).toHaveBeenCalledWith({ id: "share_1", projectId: PROJECT_ID });
      expect(pictures.opened).toEqual([{ sig: SEAL, callerAddress: "203.0.113.9" }]);
      expect(pictures.relayed).toEqual([SEAL]);
    });

    describe("given a seal asked past stored-object's allowance", () => {
      /** @scenario "A share picture asked past its allowance is refused before the link is read" */
      it("refuses with 429 without reading the link or relaying", async () => {
        const limited = service.proxyPicture({
          sig: `limited.share_1.${PROJECT_ID}`,
          callerAddress: "203.0.113.9",
        });

        await expect(limited).rejects.toMatchObject({ code: "image_proxy_rate_limited" });
        expect(repo.findById).not.toHaveBeenCalled();
        expect(pictures.relayed).toEqual([]);
      });
    });

    describe("given the link has been turned off", () => {
      /** @scenario "A turned-off link's outside pictures stop loading at once" */
      it("refuses the picture of a revoked link with 401 and relays nothing", async () => {
        vi.mocked(repo.findById).mockResolvedValue(null);

        await expect(ask()).rejects.toMatchObject({ status: 401 });
        expect(pictures.relayed).toEqual([]);
      });

      /** @scenario "A turned-off link's outside pictures stop loading at once" */
      it.each([
        ["the project", true, false],
        ["the organization", false, true],
      ])(
        "refuses the picture once %s switches sharing off, links kept paused",
        async (_who, organizationOn, projectOn) => {
          vi.mocked(repo.findById).mockResolvedValue(sharingOff(organizationOn, projectOn));

          await expect(ask()).rejects.toMatchObject({ status: 401 });
          expect(pictures.relayed).toEqual([]);
        },
      );

      /** @scenario "A turned-off link's outside pictures stop loading at once" */
      it("refuses the picture once the link's project is archived", async () => {
        vi.mocked(repo.findById).mockResolvedValue(buildShare());
        vi.mocked(projects.findById).mockResolvedValue(
          shareTestProject({ id: PROJECT_ID, archivedAt: new Date(0) }),
        );

        await expect(ask()).rejects.toMatchObject({ status: 401 });
        expect(projects.findById).toHaveBeenCalledWith(PROJECT_ID);
        expect(pictures.relayed).toEqual([]);
      });

      it("hands out no picture address for a link that is no longer live", async () => {
        vi.mocked(repo.findById).mockResolvedValue(sharingOff(true, false));

        const addresses = await service.getPictureAddresses({
          shareId: "share_1",
          projectId: PROJECT_ID,
          urls: [CAT],
        });

        expect(addresses).toEqual({});
        expect(pictures.sealed).toEqual([]);
      });
    });

    describe("given the link has expired", () => {
      /** @scenario "An expired link's outside pictures stop loading at once" */
      it("refuses the picture with 401 and relays nothing", async () => {
        vi.mocked(repo.findById).mockResolvedValue(
          buildShare({ expiresAt: new Date(Date.now() - 1000) }),
        );

        await expect(ask()).rejects.toMatchObject({ status: 401 });
        expect(pictures.relayed).toEqual([]);
      });

      /** @scenario "An expired link's outside pictures stop loading at once" */
      it("seals each picture address to lapse no later than the link", async () => {
        const expiresAt = new Date(Date.now() + 10 * 60_000);
        vi.mocked(repo.findById).mockResolvedValue(buildShare({ expiresAt }));

        const addresses = await service.getPictureAddresses({
          shareId: "share_1",
          projectId: PROJECT_ID,
          urls: [CAT],
        });

        expect(addresses).toEqual({ [CAT]: `/api/share/picture?sig=${encodeURIComponent(SEAL)}` });
        expect(pictures.sealed).toEqual([
          { shareId: "share_1", projectId: PROJECT_ID, notAfter: expiresAt },
        ]);
      });
    });
  });

  describe("unpinTrace()", () => {
    /** @scenario Active shares own their pin annotation */
    it("rejects manual unpinning while a share is active", async () => {
      vi.mocked(repo.countActiveForResource).mockResolvedValue(1);

      await expect(
        service.unpinTrace({ projectId: PROJECT_ID, traceId: "trace_a" }),
      ).rejects.toBeInstanceOf(PinnedToActiveShareError);

      expect(dataRetention.unpin).not.toHaveBeenCalled();
    });

    it("delegates the pin removal when the trace is not shared", async () => {
      vi.mocked(repo.countActiveForResource).mockResolvedValue(0);

      await service.unpinTrace({
        projectId: PROJECT_ID,
        traceId: "trace_a",
      });

      expect(dataRetention.unpin).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        traceId: "trace_a",
      });
    });
  });

  describe("given the shared payload cache", () => {
    const protections = {
      canSeeCosts: false,
      canSeeCapturedInput: false,
    };

    it("uses the same redaction-aware key for reads and writes", async () => {
      vi.mocked(cache.findPayload).mockResolvedValue({ trace: "cached" });

      await expect(service.findCachedPayload({ token: "token", protections })).resolves.toEqual({
        trace: "cached",
      });
      await service.cachePayload({
        token: "token",
        protections,
        payload: { trace: "fresh" },
      });

      const readKey = vi.mocked(cache.findPayload).mock.calls[0]?.[0];
      expect(cache.setPayload).toHaveBeenCalledWith(readKey, {
        trace: "fresh",
      });
    });
  });

  describe("revokeAllTraceShares()", () => {
    describe("given source=share pins must be cleared when bulk-revoking", () => {
      /**
       * Disabling trace sharing via project settings calls `revokeAllTraceShares`
       * which previously did a single bulk DELETE. The single-trace `unshare()`
       * runs `autoUnpin` first, so `source=share` pins disappeared with their
       * share — bulk did not, leaving orphaned share-sourced pins behind.
       */
      /** @scenario Disabling trace sharing for a project revokes all its links */
      it("auto-unpins every trace share before deleting them", async () => {
        vi.mocked(repo.findAllTraceShareResourceIds).mockResolvedValue([
          "trace_a",
          "trace_b",
          "trace_c",
        ]);

        await service.revokeAllTraceShares("project_1");

        expect(dataRetention.autoUnpin).toHaveBeenCalledTimes(3);
        expect(dataRetention.autoUnpin).toHaveBeenCalledWith({
          projectId: "project_1",
          traceId: "trace_a",
        });
        expect(dataRetention.autoUnpin).toHaveBeenCalledWith({
          projectId: "project_1",
          traceId: "trace_b",
        });
        expect(dataRetention.autoUnpin).toHaveBeenCalledWith({
          projectId: "project_1",
          traceId: "trace_c",
        });
        expect(repo.deleteAllTraceShares).toHaveBeenCalledWith("project_1");
      });

      it("continues with the remaining traces when one auto-unpin fails", async () => {
        vi.mocked(repo.findAllTraceShareResourceIds).mockResolvedValue(["trace_a", "trace_b"]);
        vi.mocked(dataRetention.autoUnpin)
          .mockRejectedValueOnce(new Error("boom"))
          .mockResolvedValueOnce(void 0);

        await service.revokeAllTraceShares("project_1");

        expect(dataRetention.autoUnpin).toHaveBeenCalledTimes(2);
        // Bulk delete still runs — one stuck pin must not block the revocation.
        expect(repo.deleteAllTraceShares).toHaveBeenCalledWith("project_1");
      });
    });

    describe("when there are no trace shares", () => {
      it("still calls the bulk delete (idempotent) without invoking autoUnpin", async () => {
        vi.mocked(repo.findAllTraceShareResourceIds).mockResolvedValue([]);

        await service.revokeAllTraceShares("project_1");

        expect(dataRetention.autoUnpin).not.toHaveBeenCalled();
        expect(repo.deleteAllTraceShares).toHaveBeenCalledWith("project_1");
      });
    });
  });
});
