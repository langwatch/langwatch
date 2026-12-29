/**
 * A route marked as removing something asks the confirmation gate before its handler runs, for a
 * Langy session key only. The gate here is a recording double: what it keeps is the Langy
 * module's business, and its own suite proves that.
 * @vitest-environment node
 * @see specs/langy/langy-delete-confirmation.feature
 */
import type {
  RestKeyDoorPrincipal,
  RestResolvedOrganizationCredential,
  RestResolvedProjectCredential,
} from "@langwatch/authorization";
import { HandledError } from "@langwatch/handled-error";
import { moduleApi } from "@langwatch/module";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { authorizationPort } from "../../__tests__/api-double.ts";
import { ConfirmationRequiredError } from "../../errors.ts";
import type { RestCaller, RestIdentity } from "../../hosting/api-door.ts";
import {
  gerund,
  type RestConfirmationGate,
  type RestConfirmationRequest,
  type RestSpendingStart,
} from "../confirmation.ts";
import {
  recordKeyCredential,
  recordOrganizationCredential,
  recordProjectCredential,
} from "../credential.ts";
import { defineRestRouter } from "../declaration.ts";
import { RestHost } from "../host.ts";
import { bindMiddlewareContext, defineMiddlewareContext } from "../request.ts";
import { canonicalErrorResponse } from "../response.ts";
import { createRestRuntime } from "../runtime.ts";

const VERSION = "2026-10-05";

class EvaluatorInUseError extends HandledError {
  constructor() {
    super("evaluator_in_use", "in use", { httpStatus: 409 });
  }
}

class RecordsNotReleasedError extends HandledError {
  constructor() {
    super("records_not_released", "Not found", { httpStatus: 404 });
  }
}

/** A context that refuses while the records feature is switched off for the project. */
const recordsReleased = defineMiddlewareContext("recordsReleased", z.literal(true));

interface RecordsApi {
  remove(input: unknown): Promise<unknown>;
  removeMany(input: unknown): Promise<unknown>;
  toggle(input: unknown): Promise<unknown>;
  nameOf(id: string): Promise<string | null>;
}

const RecordsApi = moduleApi<RecordsApi>()("evaluator");

const PROJECT = { id: "project-1", slug: "p", teamId: "team-1" } as never;
const CALLER: RestCaller = {
  actor: { type: "api_key", id: "key" },
  scope: { tier: "project", id: "project-1" },
};

const KEYS: Record<string, RestResolvedProjectCredential> = {
  langy: {
    type: "apiKey",
    apiKeyId: "langy-key",
    userId: "user-1",
    organizationId: "org-1",
    ingestSourceType: null,
    ingestionTemplateId: null,
    isLangySessionKey: true,
    project: PROJECT,
  },
  personal: {
    type: "apiKey",
    apiKeyId: "personal-key",
    userId: "user-1",
    organizationId: "org-1",
    ingestSourceType: null,
    ingestionTemplateId: null,
    project: PROJECT,
  },
  team: ownerlessKey("team-key", { isLangyTeamKey: true }),
  service: ownerlessKey("service-key"),
};

/** A key no person owns: a team conversation's, or a project's own. */
function ownerlessKey(
  apiKeyId: string,
  marks: { isLangyTeamKey?: true } = {},
): RestResolvedProjectCredential {
  return {
    type: "apiKey",
    apiKeyId,
    userId: null,
    organizationId: "org-1",
    ingestSourceType: null,
    ingestionTemplateId: null,
    ...marks,
    project: PROJECT,
  };
}

const door: RestIdentity = {
  authenticate: ({ request }) => {
    const resolved = KEYS[request.headers.get("x-auth-token") ?? ""];
    if (!resolved) throw new Error("unknown test key");
    recordProjectCredential(request, resolved);
    return CALLER;
  },
};

/** What the key door resolves per token: "silent" stands for a door that records nothing. */
const KEY_DOOR_KEYS: Record<string, RestKeyDoorPrincipal | null> = {
  langy: {
    kind: "apiKey",
    apiKeyId: "langy-key",
    userId: "user-1",
    organizationId: "org-1",
    resolvedProject: { id: "project-1", teamId: "team-1" },
    isLangySessionKey: true,
  },
  team: {
    kind: "apiKey",
    apiKeyId: "team-key",
    userId: null,
    organizationId: "org-1",
    resolvedProject: { id: "project-1", teamId: "team-1" },
    isLangyTeamKey: true,
  },
  personal: {
    kind: "apiKey",
    apiKeyId: "personal-key",
    userId: "user-1",
    organizationId: "org-1",
    resolvedProject: { id: "project-1", teamId: "team-1" },
  },
  silent: null,
};

const keyDoor: RestIdentity = {
  authenticate: ({ request }) => {
    const token = request.headers.get("x-auth-token") ?? "";
    const principal = KEY_DOOR_KEYS[token];
    if (principal === undefined) throw new Error("unknown test key");
    if (principal) recordKeyCredential(request, principal);
    return { actor: { type: "api_key", id: "key" }, scope: { tier: "organization", id: "org-1" } };
  },
};

const ORGANIZATION_LANGY_KEY: RestResolvedOrganizationCredential = {
  type: "apiKey-org",
  apiKeyId: "langy-key",
  userId: "user-1",
  organizationId: "org-1",
  isLangySessionKey: true,
};

const organizationDoor: RestIdentity = {
  authenticate: ({ request }) => {
    recordOrganizationCredential(request, ORGANIZATION_LANGY_KEY);
    return { actor: { type: "api_key", id: "key" }, scope: { tier: "organization", id: "org-1" } };
  },
};

const router = defineRestRouter(RecordsApi)
  .withNamespace("records")
  .withVersion(VERSION)
  .delete("/:id", "remove")
  .withAudit("records.delete")
  .withParams(z.object({ id: z.string() }))
  .withPermission("evaluations:manage")
  .withConfirmation({
    resource: "evaluator",
    action: "delete",
    idParam: "id",
    name: ({ app, id, ownerUserId, input }) => {
      namedFor.push(ownerUserId);
      namedWith.push(input);
      return app.nameOf(id);
    },
  })
  .withOutput(z.object({ removed: z.string() }))
  .handle(async ({ app, input }) => {
    await app.remove(input);
    return { removed: input.id };
  })
  .post("/bulk-delete", "removeMany")
  .withAudit("records.deleteMany")
  .withInput(z.object({ ids: z.array(z.string()) }))
  .withPermission("evaluations:manage")
  .withConfirmation({
    resource: "dataset row",
    action: "delete",
    idsField: "ids",
    name: ({ app, id }) => app.nameOf(id),
  })
  .withOutput(z.object({ removed: z.number() }))
  .handle(async ({ app, input }) => {
    await app.removeMany(input);
    return { removed: input.ids.length };
  })
  .post("/:id/toggle", "toggle")
  .withAudit("records.toggle")
  .withParams(z.object({ id: z.string() }))
  .withInput(z.object({ enabled: z.boolean() }))
  .withPermission("evaluations:update")
  .withConfirmation({
    resource: "monitor",
    action: "disable",
    idParam: "id",
    when: (input) => input.enabled === false,
    name: ({ app, id }) => app.nameOf(id),
  })
  .withOutput(z.object({ enabled: z.boolean() }))
  .handle(async ({ app, input }) => {
    await app.toggle(input);
    return { enabled: input.enabled };
  })
  .post("/:id/revoke", "revokeOne")
  .withAudit("records.revoke")
  .withCredential("api_key")
  .withParams(z.object({ id: z.string() }))
  .withPermission("virtualKeys:delete", { at: "grants" })
  .withConfirmation({
    resource: "virtual key",
    action: "revoke",
    idParam: "id",
    name: ({ app, id }) => app.nameOf(id),
  })
  .withOutput(z.object({ removed: z.string() }))
  .handle(async ({ app, input }) => {
    await app.remove(input);
    return { removed: input.id };
  })
  .post("/:id/archive", "archiveOne")
  .withAudit("records.archive")
  .withCredential("organization")
  .withParams(z.object({ id: z.string() }))
  .withPermission("evaluations:manage")
  .withConfirmation({
    resource: "evaluator",
    action: "archive",
    idParam: "id",
    name: ({ app, id }) => app.nameOf(id),
  })
  .withOutput(z.object({ removed: z.string() }))
  .handle(async ({ app, input }) => {
    await app.remove(input);
    return { removed: input.id };
  })
  .build()
  .router();

let ran: string[];
let refunded: number;
let failWith: Error | undefined;
let refundFailures: { refundError: unknown; routeError: unknown }[] = [];
let asked: { request: RestConfirmationRequest; names: (string | null | undefined)[] }[];
/** Whom each name was read for: the key's owner, so a record only they see still gets a card. */
let namedFor: (string | null)[];
/** The route input each name was read with. */
let namedWith: Readonly<Record<string, unknown>>[];

const app: RecordsApi = {
  remove: async () => {
    if (failWith) throw failWith;
    ran.push("remove");
  },
  removeMany: async () => void ran.push("removeMany"),
  toggle: async () => void ran.push("toggle"),
  nameOf: async (id) => `Record ${id}`,
};

/** A gate holding a click for exactly the ids in `confirmed`; it reads every name it is shown. */
function gateFor(confirmed: readonly string[]): RestConfirmationGate {
  return {
    confirm: async (request) => {
      const names = await Promise.all(request.targets.map((target) => target.name()));
      asked.push({ request, names });
      if (request.targets.every((target) => confirmed.includes(target.id))) {
        return { refund: async () => void (refunded += 1) };
      }
      throw new ConfirmationRequiredError({
        message: "Deleting needs a confirmation click.",
        resource: request.resource,
        action: request.action,
      });
    },
  };
}

/** Served, as RestHost runs it, unless the call says the runtime fakes its identity. */
function mount(gate: RestConfirmationGate | undefined, servedDoors = true) {
  return createRestRuntime({
    authorization: authorizationPort,
    identity: door,
    doors: { api_key: keyDoor, organization: organizationDoor },
    audit: { record: async () => {} },
    ...(gate ? { confirmations: gate } : {}),
    ...(servedDoors ? { servedDoors: true as const } : {}),
    confirmationLog: { refundFailed: (failure) => void refundFailures.push(failure) },
    // The envelope every REST family answers with, so the refusal reads as Langy reads it.
  }).mount(router, { app: () => app, onError: canonicalErrorResponse });
}

async function call({
  gate,
  token,
  method,
  path,
  body,
  servedDoors,
}: {
  gate: RestConfirmationGate | undefined;
  servedDoors?: boolean;
  token: string;
  method: string;
  path: string;
  body?: unknown;
}) {
  const response = await mount(gate, servedDoors).request(`/api/records/${VERSION}${path}`, {
    method,
    headers: { "content-type": "application/json", "x-auth-token": token },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return {
    status: response.status,
    body: (await response.json()) as { code?: string; message?: string },
  };
}

beforeEach(() => {
  ran = [];
  refunded = 0;
  failWith = undefined;
  refundFailures = [];
  asked = [];
  namedFor = [];
  namedWith = [];
});

describe("a route marked as removing something", () => {
  describe("when a Langy session key calls it with no click", () => {
    /** @scenario "A Langy key's delete card names the key owner's own Only me records" */
    it("refuses with langy_confirmation_required before the handler runs", async () => {
      const answer = await call({
        gate: gateFor([]),
        token: "langy",
        method: "DELETE",
        path: "/ev-1",
      });

      expect(answer).toMatchObject({ status: 409, body: { code: "langy_confirmation_required" } });
      expect(ran).toEqual([]);
      expect(asked).toEqual([
        {
          request: expect.objectContaining({
            apiKeyId: "langy-key",
            ownerUserId: "user-1",
            projectId: "project-1",
            resource: "evaluator",
            action: "delete",
          }),
          names: ["Record ev-1"],
        },
      ]);
      expect(namedFor).toEqual(["user-1"]);
      expect(namedWith).toEqual([{ id: "ev-1" }]);
    });
  });

  describe("when the gate holds a click for the record", () => {
    it("runs the handler", async () => {
      const answer = await call({
        gate: gateFor(["ev-1"]),
        token: "langy",
        method: "DELETE",
        path: "/ev-1",
      });

      expect(answer).toMatchObject({ status: 200, body: { removed: "ev-1" } });
      expect(ran).toEqual(["remove"]);
    });
  });

  describe("when a person's own API key calls it", () => {
    /** @scenario "Other keys are not asked for a click" */
    it("runs without asking the gate", async () => {
      const answer = await call({
        gate: gateFor([]),
        token: "personal",
        method: "DELETE",
        path: "/ev-1",
      });

      expect(answer.status).toBe(200);
      expect(ran).toEqual(["remove"]);
      expect(asked).toEqual([]);
    });
  });

  describe("when a key no person owns deletes a record", () => {
    it("asks the gate for the key of a team conversation, and not for any other", async () => {
      const remove = (token: string) =>
        call({ gate: gateFor([]), token, method: "DELETE", path: "/ev-1" });

      await expect(remove("team")).resolves.toMatchObject({
        status: 409,
        body: { code: "langy_confirmation_required" },
      });
      expect(ran).toEqual([]);
      await expect(remove("service")).resolves.toMatchObject({ status: 200 });
      expect(ran).toEqual(["remove"]);
      expect(asked.map(({ request }) => request.apiKeyId)).toEqual(["team-key"]);
    });
  });

  describe("when no module bound a gate", () => {
    it("refuses a team conversation's key too, and a project's own key still runs", async () => {
      const remove = (token: string) =>
        call({ gate: undefined, token, method: "DELETE", path: "/x" });

      await expect(remove("team")).resolves.toMatchObject({
        status: 409,
        body: { code: "langy_confirmation_required" },
      });
      await expect(remove("service")).resolves.toMatchObject({ status: 200 });
    });

    it("refuses a Langy key rather than run unconfirmed", async () => {
      const answer = await call({ gate: undefined, token: "langy", method: "DELETE", path: "/x" });

      expect(answer).toMatchObject({ status: 409, body: { code: "langy_confirmation_required" } });
      expect(ran).toEqual([]);
    });

    it("names the route's own action in the refusal", async () => {
      const answer = await call({
        gate: undefined,
        token: "langy",
        method: "POST",
        path: "/x/toggle",
        body: { enabled: false },
      });

      expect(answer.status).toBe(409);
      expect(answer.body.message).toMatch(/^Disabling needs a confirmation click/);
    });
  });

  describe("when a bulk route names several ids", () => {
    it("asks the gate about every id at once and runs only when all hold a click", async () => {
      const refused = await call({
        gate: gateFor(["row-1"]),
        token: "langy",
        method: "POST",
        path: "/bulk-delete",
        body: { ids: ["row-1", "row-2", "row-1"] },
      });

      expect(refused.status).toBe(409);
      expect(asked[0]?.request.targets.map((target) => target.id)).toEqual(["row-1", "row-2"]);
      expect(ran).toEqual([]);

      const allowed = await call({
        gate: gateFor(["row-1", "row-2"]),
        token: "langy",
        method: "POST",
        path: "/bulk-delete",
        body: { ids: ["row-1", "row-2"] },
      });
      expect(allowed.status).toBe(200);
      expect(ran).toEqual(["removeMany"]);
    });
  });

  describe("when a bulk route names more ids than one request may ask clicks for", () => {
    /** @scenario "A request naming more than ten items is refused with no card" */
    it("refuses in plain words, asking for batches of ten, and never asks the gate", async () => {
      const ids = Array.from({ length: 11 }, (_, index) => `row-${index}`);

      const answer = await call({
        gate: gateFor(ids),
        token: "langy",
        method: "POST",
        path: "/bulk-delete",
        body: { ids },
      });

      expect(answer).toMatchObject({ status: 409, body: { code: "langy_confirmation_required" } });
      expect(answer.body.message).toContain("batches of 10");
      expect(asked).toEqual([]);
      expect(ran).toEqual([]);
    });

    it("still asks the gate for exactly ten", async () => {
      const ids = Array.from({ length: 10 }, (_, index) => `row-${index}`);

      const answer = await call({
        gate: gateFor(ids),
        token: "langy",
        method: "POST",
        path: "/bulk-delete",
        body: { ids },
      });

      expect(answer.status).toBe(200);
      expect(asked).toHaveLength(1);
    });
  });

  describe("when a Langy key comes in through the key door", () => {
    /** @scenario "A Langy key needs the click on every door that lets a key in" */
    it("asks the gate in the project the key belongs to", async () => {
      const answer = await call({
        gate: gateFor([]),
        token: "langy",
        method: "POST",
        path: "/vk-1/revoke",
      });

      expect(answer).toMatchObject({ status: 409, body: { code: "langy_confirmation_required" } });
      expect(ran).toEqual([]);
      expect(asked.map(({ request }) => [request.apiKeyId, request.projectId])).toEqual([
        ["langy-key", "project-1"],
      ]);
    });

    /** @scenario "A Langy key needs the click on every door that lets a key in" */
    it("asks for a team conversation's key too", async () => {
      const answer = await call({
        gate: gateFor([]),
        token: "team",
        method: "POST",
        path: "/vk-1/revoke",
      });

      expect(answer).toMatchObject({ status: 409, body: { code: "langy_confirmation_required" } });
      expect(ran).toEqual([]);
    });

    it("lets a person's own key through without asking", async () => {
      const answer = await call({
        gate: gateFor([]),
        token: "personal",
        method: "POST",
        path: "/vk-1/revoke",
      });

      expect(answer.status).toBe(200);
      expect(asked).toEqual([]);
    });

    it("refuses when the door recorded no key, rather than run unasked", async () => {
      const answer = await call({
        gate: gateFor([]),
        token: "silent",
        method: "POST",
        path: "/vk-1/revoke",
      });

      expect(answer.status).toBe(500);
      expect(ran).toEqual([]);
    });

    it("refuses with no gate bound too, so a process without Langy is no way around it", async () => {
      const answer = await call({
        gate: undefined,
        token: "silent",
        method: "POST",
        path: "/vk-1/revoke",
      });

      expect(answer.status).toBe(500);
      expect(ran).toEqual([]);
    });

    it("goes on only in a runtime that fakes its identity, as a test's does", async () => {
      const answer = await call({
        gate: gateFor([]),
        servedDoors: false,
        token: "silent",
        method: "POST",
        path: "/vk-1/revoke",
      });

      expect(answer.status).toBe(200);
    });
  });

  describe("when a Langy key comes in through the organization door", () => {
    /** @scenario "A Langy key needs the click on every door that lets a key in" */
    it("refuses, since no project names where a card could show", async () => {
      const answer = await call({
        gate: gateFor(["ev-1"]),
        token: "langy",
        method: "POST",
        path: "/ev-1/archive",
      });

      expect(answer).toMatchObject({ status: 409, body: { code: "langy_confirmation_required" } });
      expect(ran).toEqual([]);
    });
  });

  describe("when a toggle only sometimes disables", () => {
    it("asks only for the call that disables", async () => {
      const enabling = await call({
        gate: gateFor([]),
        token: "langy",
        method: "POST",
        path: "/mon-1/toggle",
        body: { enabled: true },
      });
      const disabling = await call({
        gate: gateFor([]),
        token: "langy",
        method: "POST",
        path: "/mon-1/toggle",
        body: { enabled: false },
      });

      expect([enabling.status, disabling.status]).toEqual([200, 409]);
      expect(asked.map(({ request }) => request.action)).toEqual(["disable"]);
    });
  });
});

describe("when a marked route declares a context that refuses", () => {
  const gatedRouter = defineRestRouter(RecordsApi)
    .withNamespace("gated-records")
    .withVersion(VERSION)
    .delete("/:id", "remove")
    .withAudit("records.delete")
    .withParams(z.object({ id: z.string() }))
    .withPermission("evaluations:manage")
    .withConfirmation({
      resource: "evaluator",
      action: "delete",
      idParam: "id",
      name: ({ app, id }) => {
        namedFor.push(null);
        return app.nameOf(id);
      },
    })
    .withMiddlewareContext(recordsReleased)
    .withOutput(z.object({ removed: z.string() }))
    .handle(async ({ app, input }) => {
      await app.remove(input);
      return { removed: input.id };
    })
    .build()
    .router();

  async function callGated({
    released,
    gate = gateFor([]),
  }: {
    released: boolean;
    gate?: RestConfirmationGate;
  }) {
    const response = await createRestRuntime({
      authorization: authorizationPort,
      identity: door,
      audit: { record: async () => {} },
      confirmations: gate,
      servedDoors: true,
    })
      .mount(gatedRouter, {
        app: () => app,
        middlewareContext: [
          bindMiddlewareContext(recordsReleased, () => {
            if (!released) throw new RecordsNotReleasedError();
            return true as const;
          }),
        ],
        onError: canonicalErrorResponse,
      })
      .request(`/api/gated-records/${VERSION}/ev-1`, {
        method: "DELETE",
        headers: { "x-auth-token": "langy" },
      });
    return { status: response.status, body: (await response.json()) as { code?: string } };
  }

  /** @scenario "A route the project cannot reach refuses a Langy key before any card" */
  it("answers with that refusal, and shows no card and reads no name", async () => {
    const answer = await callGated({ released: false });

    expect(answer).toMatchObject({ status: 404, body: { code: "records_not_released" } });
    expect({ asked, namedFor, ran }).toEqual({ asked: [], namedFor: [], ran: [] });
  });

  it("asks for the click as before once the context resolves", async () => {
    const answer = await callGated({ released: true });

    expect(answer).toMatchObject({ status: 409, body: { code: "langy_confirmation_required" } });
    expect(asked).toHaveLength(1);
  });

  /** A store of granted clicks: confirming spends one, a refund puts it back. */
  function clickStore(granted: readonly string[]) {
    const held = new Set(granted);
    const gate: RestConfirmationGate = {
      confirm: async ({ targets, resource, action }) => {
        if (!targets.every((target) => held.has(target.id))) {
          throw new ConfirmationRequiredError({ message: "Click first.", resource, action });
        }
        for (const target of targets) held.delete(target.id);
        return {
          refund: async () => {
            refunded += 1;
            for (const target of targets) held.add(target.id);
          },
        };
      },
    };
    return { gate, held };
  }

  /** @scenario "A retry after the click keeps the click when the route refuses before it runs" */
  it("keeps a granted click when the context refuses the retry", async () => {
    const store = clickStore(["ev-1"]);

    const answer = await callGated({ released: false, gate: store.gate });

    expect(answer).toMatchObject({ status: 404, body: { code: "records_not_released" } });
    expect({ held: [...store.held], refunded, ran }).toEqual({
      held: ["ev-1"],
      refunded: 0,
      ran: [],
    });
  });

  it("spends the click once the context resolves", async () => {
    const store = clickStore(["ev-1"]);

    const answer = await callGated({ released: true, gate: store.gate });

    expect(answer.status).toBe(200);
    expect({ held: [...store.held], ran }).toEqual({ held: [], ran: ["remove"] });
  });
});

describe("when the route fails after the click was spent", () => {
  it("gives the click back for a fault on our side", async () => {
    failWith = new Error("database went away");

    const answer = await call({
      gate: gateFor(["ev-1"]),
      token: "langy",
      method: "DELETE",
      path: "/ev-1",
    });

    expect(answer.status).toBe(500);
    expect(refunded).toBe(1);
  });

  it("keeps the route's own answer when giving the click back fails too", async () => {
    failWith = new Error("database went away");
    const gate: RestConfirmationGate = {
      confirm: async () => ({
        refund: async () => {
          throw new Error("redis went away");
        },
      }),
    };

    const answer = await call({ gate, token: "langy", method: "DELETE", path: "/ev-1" });

    expect(answer.status).toBe(500);
    expect(refundFailures).toEqual([
      { refundError: new Error("redis went away"), routeError: new Error("database went away") },
    ]);
  });

  it("keeps the click spent for a refusal the caller caused", async () => {
    failWith = new EvaluatorInUseError();

    const answer = await call({
      gate: gateFor(["ev-1"]),
      token: "langy",
      method: "DELETE",
      path: "/ev-1",
    });

    expect(answer.status).toBe(409);
    expect(refunded).toBe(0);
  });
});

describe("naming the action in a refusal", () => {
  it.each([
    ["delete", "Deleting"],
    ["disable", "Disabling"],
    ["remove", "Removing"],
    ["revoke", "Revoking"],
    ["archive", "Archiving"],
    ["edit", "Editing"],
  ])("reads %s as %s", (action, word) => {
    expect(gerund(action)).toBe(word);
  });
});

describe("declaring the mark", () => {
  /** @scenario "Every route that removes or disables something asks for the click" */
  it("refuses any write route that says nothing, whatever its audit is named", () => {
    const family = () => defineRestRouter(RecordsApi).withNamespace("bad").withVersion(VERSION);

    expect(() =>
      family()
        .patch("/:id", "toggle")
        .withAudit("records.update")
        .withParams(z.object({ id: z.string() }))
        .withInput(z.object({ enabled: z.boolean() }))
        .withPermission("evaluations:manage")
        .withOutput(z.object({ enabled: z.boolean() }))
        .handle(async ({ input }) => ({ enabled: input.enabled })),
    ).toThrow(/is a write route: declare withConfirmation/);
    expect(() =>
      family()
        .post("/purge", "removeMany")
        .withoutAudit("the test records nothing")
        .withInput(z.object({ ids: z.array(z.string()) }))
        .withPermission("evaluations:manage")
        .withOutput(z.object({ removed: z.number() }))
        .handle(async ({ input }) => ({ removed: input.ids.length })),
    ).toThrow(/is a write route: declare withConfirmation/);
    expect(() =>
      family()
        .patch("/:id", "toggle")
        .keepsRecords()
        .withAudit("records.update")
        .withParams(z.object({ id: z.string() }))
        .withInput(z.object({ enabled: z.boolean() }))
        .withPermission("evaluations:manage")
        .withOutput(z.object({ enabled: z.boolean() }))
        .handle(async ({ input }) => ({ enabled: input.enabled })),
    ).not.toThrow();
  });

  it("refuses a DELETE that claims it keeps records", () => {
    expect(() =>
      defineRestRouter(RecordsApi)
        .withNamespace("bad")
        .withVersion(VERSION)
        .delete("/:id", "remove")
        .keepsRecords()
        .withAudit("records.delete")
        .withParams(z.object({ id: z.string() }))
        .withPermission("evaluations:manage")
        .withOutput(z.object({ removed: z.string() }))
        .handle(async ({ input }) => ({ removed: input.id })),
    ).toThrow(/cannot declare keepsRecords/);
  });

  it("refuses a mark that names no id, or both", () => {
    const route = () =>
      defineRestRouter(RecordsApi)
        .withNamespace("bad")
        .withVersion(VERSION)
        .delete("/:id", "remove");

    expect(() =>
      route().withConfirmation({ resource: "evaluator", action: "delete", name: async () => null }),
    ).toThrow(/exactly one of idParam and idsField/);
    expect(() =>
      route().withConfirmation({
        resource: "evaluator",
        action: "delete",
        idParam: "id",
        idsField: "ids",
        name: async () => null,
      }),
    ).toThrow(/exactly one of idParam and idsField/);
  });
});

describe("declaring the click before spending", () => {
  const route = () =>
    defineRestRouter(RecordsApi)
      .withNamespace("spending")
      .withVersion(VERSION)
      .post("/", "make")
      .keepsRecords();
  const spending = {
    resource: "monitor",
    action: "create",
    starts: async () => ({ name: "Record" }),
  };

  /** @scenario "Only a route that spends can ask this question" */
  it("refuses a route that does not say it spends", () => {
    expect(() =>
      route()
        .confirmsSpending(spending)
        .withAudit("records.create")
        .withPermission("evaluations:create")
        .withOutput(z.object({ made: z.boolean() }))
        .handle(async () => ({ made: true })),
    ).toThrow(/declares confirmsSpending\(\), so it declares spends\(\) too/);
  });

  it("refuses words a card could not read", () => {
    expect(() => route().confirmsSpending({ ...spending, action: "turn on" })).toThrow(
      /must be one lowercase word/,
    );
  });
});

describe("a handler that says what it is about to start", () => {
  const FREE = null;
  const PAID = { name: "Record", cost: "It stops at USD 1.", runsOn: { version: 1 } };
  const CHANGED = { ...PAID, runsOn: { version: 2 } };

  /** Reads one start for the card and another in the handler, as a change between them does. */
  async function start({
    token,
    onCard,
    onRun,
  }: {
    token: string;
    onCard: RestSpendingStart | null;
    onRun: RestSpendingStart | null;
  }) {
    const spending = defineRestRouter(RecordsApi)
      .withNamespace("spending")
      .withVersion(VERSION)
      .post("/", "make")
      .withAudit("records.make")
      .withPermission("evaluations:manage")
      .keepsRecords()
      .spends()
      .confirmsSpending({ resource: "monitor", action: "test", starts: async () => onCard })
      .withOutput(z.object({ made: z.boolean() }))
      .handle(async ({ assertSpendingCovered }) => {
        assertSpendingCovered(onRun);
        ran.push("make");
        return { made: true };
      })
      .build()
      .router();
    const response = await createRestRuntime({
      authorization: authorizationPort,
      identity: door,
      audit: { record: async () => {} },
      // Every card asked about has its Yes, so only the handler's own check can refuse.
      confirmations: { confirm: async () => {} },
      servedDoors: true,
    })
      .mount(spending, { app: () => app, onError: canonicalErrorResponse })
      .request(`/api/spending/${VERSION}`, {
        method: "POST",
        headers: { "x-auth-token": token },
      });
    return { status: response.status, body: (await response.json()) as { code?: string } };
  }

  /** @scenario "A handler can refuse a start its key was not asked about" */
  it.each([
    ["a free start that is now paid", FREE, PAID],
    ["a paid start that differs", PAID, CHANGED],
  ])("refuses %s, before it runs", async (_change, onCard, onRun) => {
    const answer = await start({ token: "langy", onCard, onRun });

    expect(answer).toMatchObject({ status: 409, body: { code: "langy_confirmation_required" } });
    expect(ran).toEqual([]);
  });

  it.each([
    ["the start it was asked about", "langy", PAID, PAID],
    ["one that differs only in its estimate", "langy", PAID, { ...PAID, estimate: "USD 0.1." }],
    ["one that now starts nothing", "langy", PAID, FREE],
    ["a changed one of a person's own key", "personal", PAID, CHANGED],
  ])("runs %s", async (_which, token, onCard, onRun) => {
    const answer = await start({ token, onCard, onRun });

    expect(answer.status).toBe(200);
    expect(ran).toEqual(["make"]);
  });
});

describe("the REST host that serves the real doors", () => {
  /** @scenario "A Langy key needs the click on every door that lets a key in" */
  it("refuses a marked route whose door recorded no key, with no gate bound", async () => {
    const silent: RestIdentity = { authenticate: () => CALLER, identify: () => CALLER };
    const host = RestHost.create({
      authz: authorizationPort.forRequest(),
      identities: {
        project: silent,
        organization: silent,
        api_key: silent,
        instance_admin: silent,
        browser: silent,
      },
      audit: { record: async () => {} },
    });
    host.mount(router, () => app);

    const response = await host.app.request(`/api/records/${VERSION}/ev-1`, { method: "DELETE" });

    expect(response.status).toBe(500);
    expect(ran).toEqual([]);
  });
});
