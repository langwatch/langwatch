import { AuthzScopeNotFoundError, type AuthzApi } from "@langwatch/authz-contract";
import type { Secret } from "@langwatch/secret-contract";
import {
  SecretDuplicateError,
  SecretLimitReachedError,
  SecretNotFoundError,
  SecretReservedNameError,
  SecretUnreadableError,
} from "@langwatch/secret-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { teamWithMembers } from "../../app/__tests__/secret.fixture.ts";
import { MemorySecretRepository } from "../../repositories/memory/memory.secret.repository.ts";
import type {
  CreateStoredSecretInput,
  NamedSecretsScope,
  SecretIdentity,
  OpenedSecretValue,
  SecretRepository,
  UpdateStoredSecretIfUnchangedInput,
  UpdateStoredSecretInput,
} from "../../repositories/secret.repository.ts";
import { SecretService } from "../secret.service.ts";

const NOW = new Date("2026-08-24T00:00:00.000Z");

function row(input: Partial<Secret> = {}): Secret {
  return {
    id: "secret-1",
    projectId: "project-1",
    name: "OPENAI_API_KEY",
    createdAt: NOW,
    updatedAt: NOW,
    createdBy: { name: "Alex" },
    updatedBy: { name: "Alex" },
    ...input,
  };
}

/** Records what the service asked persistence for, and answers from arrays. */
class RecordingSecretRepository implements SecretRepository {
  readonly rows: Secret[] = [];
  readonly values: OpenedSecretValue[] = [];
  readonly createCall = vi.fn();
  readonly updateCall = vi.fn();
  readonly deleteCall = vi.fn();
  countValue = 0;

  findAll(): Promise<Secret[]> {
    return Promise.resolve(this.rows);
  }

  findAllValues(): Promise<OpenedSecretValue[]> {
    return Promise.resolve(this.values);
  }

  readonly findValuesCall = vi.fn();

  findValuesByName(input: NamedSecretsScope): Promise<OpenedSecretValue[]> {
    this.findValuesCall(input);

    return Promise.resolve(this.values.filter((value) => input.names.includes(value.name)));
  }

  // Scoped like the real repository: a secret is addressed by project AND id,
  // so a lookup from the wrong project finds nothing.
  findById({ projectId, id }: SecretIdentity): Promise<Secret | undefined> {
    return Promise.resolve(
      this.rows.find((candidate) => candidate.id === id && candidate.projectId === projectId),
    );
  }

  count(): Promise<number> {
    return Promise.resolve(this.countValue);
  }

  create(input: CreateStoredSecretInput): Promise<Secret> {
    this.createCall(input);

    return Promise.resolve(row({ projectId: input.projectId, name: input.name }));
  }

  update(input: UpdateStoredSecretInput): Promise<Secret> {
    this.updateCall(input);

    return Promise.resolve(row({ id: input.id, projectId: input.projectId }));
  }

  updateIfUnchanged(input: UpdateStoredSecretIfUnchangedInput): Promise<boolean> {
    this.updateCall(input);

    return Promise.resolve(true);
  }

  delete({ projectId, id }: SecretIdentity): Promise<void> {
    this.deleteCall(projectId, id);

    return Promise.resolve();
  }
}

/**
 * A row as the live repository opens it; `corrupt` reads as a row sealed under another key,
 * and `misconfigured` as one the cipher refused for any other reason.
 */
function opened(name: string, value: string): OpenedSecretValue {
  if (value === "corrupt") {
    return { name, readable: false, reason: "authentication failed", keyMismatch: true };
  }
  if (value === "misconfigured") {
    return { name, readable: false, reason: "malformed iv", keyMismatch: false };
  }

  return { name, readable: true, value };
}

function createService(options?: {
  reservedNames?: readonly string[];
  maximumPerProject?: number;
  teamMembers?: readonly string[];
}) {
  const repository = new RecordingSecretRepository();
  const service = SecretService.create({
    repository,
    reservedNames: options?.reservedNames ?? ["LANGY_KEY"],
    maximumPerProject: options?.maximumPerProject,
    ...teamWithMembers(options?.teamMembers ?? []),
  });

  return { repository, service };
}

describe("SecretService", () => {
  /** @scenario "Product-owned secrets are hidden and immutable" */
  /** @scenario "The stored Langy virtual-key secret is hidden and immutable" */
  it("never lists product-owned secrets", async () => {
    const { repository, service } = createService();
    repository.rows.push(row(), row({ id: "reserved", name: "LANGY_KEY" }));

    await expect(service.list({ projectId: "project-1" })).resolves.toEqual([row()]);
  });

  it("reads every opened project secret for trusted server execution", async () => {
    const { repository, service } = createService();
    repository.values.push(opened("OPENAI_API_KEY", "openai"), opened("LANGY_KEY", "internal"));

    await expect(service.getValues({ projectId: "project-1" })).resolves.toEqual({
      OPENAI_API_KEY: "openai",
      LANGY_KEY: "internal",
    });
  });

  describe("when a process reads the secrets a config names", () => {
    function storedValues() {
      const { repository, service } = createService();
      repository.values.push(
        opened("OPENAI_API_KEY", "openai"),
        opened("OTHER_KEY", "other"),
        opened("BROKEN_KEY", "corrupt"),
        opened("LANGY_KEY", "internal"),
      );

      return { repository, service };
    }

    /** @scenario "A process reads only the secrets a config names" */
    it("decrypts only the named secrets", async () => {
      const { service } = storedValues();

      await expect(
        service.getValuesByName({ projectId: "project-1", names: ["OPENAI_API_KEY", "MISSING"] }),
      ).resolves.toEqual({ OPENAI_API_KEY: "openai" });
    });

    /** @scenario "A process reads only the secrets a config names" */
    it("answers a reserved name as one nothing is stored under", async () => {
      const { repository, service } = storedValues();

      await expect(
        service.getValuesByName({ projectId: "project-1", names: ["LANGY_KEY", "OTHER_KEY"] }),
      ).resolves.toEqual({ OTHER_KEY: "other" });
      expect(repository.findValuesCall).toHaveBeenCalledWith({
        projectId: "project-1",
        names: ["OTHER_KEY"],
      });
    });

    /** @scenario "A process reads only the secrets a config names" */
    it("reads nothing when the config names no secret", async () => {
      const { repository, service } = storedValues();

      await expect(service.getValuesByName({ projectId: "project-1", names: [] })).resolves.toEqual(
        {},
      );
      expect(repository.findValuesCall).not.toHaveBeenCalled();
    });

    /** @scenario "A secret the config does not name cannot fail the read" */
    it("is not failed by an unreadable secret the config does not name", async () => {
      const { service } = storedValues();

      await expect(
        service.getValuesByName({ projectId: "project-1", names: ["OPENAI_API_KEY"] }),
      ).resolves.toEqual({ OPENAI_API_KEY: "openai" });
    });

    /** @scenario "A secret the config does not name cannot fail the read" */
    it("refuses with a handled error naming an unreadable secret the config names", async () => {
      const { service } = storedValues();

      await expect(
        service.getValuesByName({ projectId: "project-1", names: ["BROKEN_KEY"] }),
      ).rejects.toBeInstanceOf(SecretUnreadableError);
      await expect(
        service.getValuesByName({ projectId: "project-1", names: ["BROKEN_KEY"] }),
      ).rejects.toMatchObject({ code: "secret_unreadable", meta: { name: "BROKEN_KEY" } });
    });
  });

  /** @scenario "The stored Langy virtual-key secret is hidden and immutable" */
  it("reports reserved and missing rows as not found", async () => {
    const { repository, service } = createService();
    repository.rows.push(row({ id: "reserved", name: "LANGY_KEY" }));

    await expect(service.get({ projectId: "project-1", id: "reserved" })).rejects.toBeInstanceOf(
      SecretNotFoundError,
    );
    await expect(service.delete({ projectId: "project-1", id: "missing" })).rejects.toBeInstanceOf(
      SecretNotFoundError,
    );
  });

  it("refuses a creatable reserved name before persistence", async () => {
    const { repository, service } = createService({ reservedNames: ["PRODUCT_KEY"] });

    await expect(
      service.create(
        {
          projectId: "project-1",
          name: "PRODUCT_KEY",
          value: "value",
        },
        { id: "user-1" },
      ),
    ).rejects.toBeInstanceOf(SecretReservedNameError);
    expect(repository.createCall).not.toHaveBeenCalled();
  });

  it("enforces the project limit before writing", async () => {
    const { repository, service } = createService({ maximumPerProject: 1 });
    repository.countValue = 1;

    await expect(
      service.create(
        {
          projectId: "project-1",
          name: "NEW_KEY",
          value: "value",
        },
        { id: "user-1" },
      ),
    ).rejects.toBeInstanceOf(SecretLimitReachedError);
    expect(repository.createCall).not.toHaveBeenCalled();
  });

  /** @scenario "Writes use the authenticated user actor" */
  it("writes the value and records the authenticated actor", async () => {
    const { repository, service } = createService();
    repository.rows.push(row());

    await service.update(
      { projectId: "project-1", id: "secret-1", value: "rotated" },
      { id: "user-2" },
    );

    expect(repository.updateCall).toHaveBeenCalledWith({
      projectId: "project-1",
      id: "secret-1",
      value: "rotated",
      actorId: "user-2",
    });
  });

  describe("when no caller is named, as for a legacy project key", () => {
    /** @scenario "A key bound to no user writes as the first member of the project's team" */
    it("attributes the create and the update to the first member of the project's team", async () => {
      const { repository, service } = createService({ teamMembers: ["user-first", "user-second"] });
      repository.rows.push(row());

      await service.create({ projectId: "project-1", name: "NEW_KEY", value: "value" });
      await service.update({ projectId: "project-1", id: "secret-1", value: "rotated" });

      expect(repository.createCall).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: "user-first" }),
      );
      expect(repository.updateCall).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: "user-first" }),
      );
    });

    /** @scenario "A key bound to no user is refused when the project's team has no member" */
    it("refuses by code and writes nothing when the team has no member", async () => {
      const { repository, service } = createService({ teamMembers: [] });
      repository.rows.push(row());

      await expect(
        service.create({ projectId: "project-1", name: "NEW_KEY", value: "value" }),
      ).rejects.toMatchObject({ code: "authenticated_actor_required" });
      await expect(
        service.update({ projectId: "project-1", id: "secret-1", value: "rotated" }),
      ).rejects.toMatchObject({ code: "authenticated_actor_required" });
      expect(repository.createCall).not.toHaveBeenCalled();
      expect(repository.updateCall).not.toHaveBeenCalled();
    });

    it("answers as not found and writes nothing when authz resolves no project scope", async () => {
      const repository = new RecordingSecretRepository();
      const service = SecretService.create({
        repository,
        reservedNames: [],
        permissions: createApiFixture<AuthzApi>({
          getScope: async ({ projectId }) => {
            throw new AuthzScopeNotFoundError({ projectId });
          },
          listTeamMemberBindings: async () => new Map(),
        }),
      });
      repository.rows.push(row());

      await expect(
        service.create({ projectId: "project-gone", name: "NEW_KEY", value: "value" }),
      ).rejects.toBeInstanceOf(SecretNotFoundError);
      await expect(
        service.update({ projectId: "project-1", id: "secret-1", value: "rotated" }),
      ).rejects.toMatchObject({ code: "secret_not_found" });
      expect(repository.createCall).not.toHaveBeenCalled();
      expect(repository.updateCall).not.toHaveBeenCalled();
    });
  });

  it("preserves an atomic duplicate error from persistence", async () => {
    const { repository, service } = createService();
    repository.create = () => Promise.reject(new SecretDuplicateError("KEY"));

    await expect(
      service.create(
        {
          projectId: "project-1",
          name: "KEY",
          value: "value",
        },
        { id: "user-1" },
      ),
    ).rejects.toBeInstanceOf(SecretDuplicateError);
  });

  describe("when the feature that owns a reserved name stores its credential", () => {
    function createReservedService() {
      const repository = MemorySecretRepository.create();
      const service = SecretService.create({
        repository,
        reservedNames: ["LANGY_KEY"],
        maximumPerProject: 0,
        ...teamWithMembers([]),
      });

      return { repository, service };
    }

    /** @scenario "The feature that owns a reserved name stores its credential once" */
    it("stores it outside the project limit and still hides it", async () => {
      const { repository, service } = createReservedService();

      await expect(
        service.createReserved({
          projectId: "project-1",
          name: "LANGY_KEY",
          value: "vk-first",
          actorId: "user-1",
        }),
      ).resolves.toEqual({ value: "vk-first" });
      await expect(repository.findAllValues({ projectId: "project-1" })).resolves.toEqual([
        { name: "LANGY_KEY", readable: true, value: "vk-first" },
      ]);
      await expect(service.list({ projectId: "project-1" })).resolves.toEqual([]);
    });

    /** @scenario "The feature that owns a reserved name stores its credential once" */
    it("attributes the write to the actor it names", async () => {
      const { repository, service } = createService();

      await service.createReserved({
        projectId: "project-1",
        name: "LANGY_KEY",
        value: "vk",
        actorId: "user-7",
      });

      expect(repository.createCall).toHaveBeenCalledWith({
        projectId: "project-1",
        name: "LANGY_KEY",
        value: "vk",
        actorId: "user-7",
      });
    });

    /** @scenario "The feature that owns a reserved name stores its credential once" */
    it("answers a racing writer with the value stored first", async () => {
      const { service } = createReservedService();
      const write = (value: string) =>
        service.createReserved({ projectId: "project-1", name: "LANGY_KEY", value, actorId: "u" });

      await write("vk-first");

      await expect(write("vk-second")).resolves.toEqual({ value: "vk-first" });
      await expect(service.getValues({ projectId: "project-1" })).resolves.toEqual({
        LANGY_KEY: "vk-first",
      });
    });

    /** @scenario "A credential this deployment's key cannot open is replaced by the version it was seen at" */
    it("refuses a duplicate write over a row it cannot open, rather than counting it present", async () => {
      const { repository, service } = createReservedService();
      const reserved = { projectId: "project-1", name: "LANGY_KEY" };
      await service.createReserved({ ...reserved, value: "vk-sealed", actorId: "u" });
      repository.makeUnreadable(reserved);

      await expect(
        service.createReserved({ ...reserved, value: "vk-second", actorId: "u" }),
      ).rejects.toBeInstanceOf(SecretUnreadableError);
    });

    /** @scenario "The feature that owns a reserved name stores its credential once" */
    it("refuses a name that is not reserved, writing nothing", async () => {
      const { repository, service } = createReservedService();

      await expect(
        service.createReserved({
          projectId: "project-1",
          name: "OPENAI_API_KEY",
          value: "sk",
          actorId: "user-1",
        }),
      ).rejects.toThrow("not a reserved project secret name");
      await expect(repository.count({ projectId: "project-1" })).resolves.toBe(0);
    });
  });

  describe("when the feature that owns a reserved name reads its credential", () => {
    function reservedReader() {
      const repository = MemorySecretRepository.create();
      const service = SecretService.create({
        repository,
        reservedNames: ["LANGY_KEY"],
        maximumPerProject: 0,
        ...teamWithMembers([]),
      });
      const read = () => service.getReserved({ projectId: "project-1", name: "LANGY_KEY" });

      return { repository, service, read };
    }

    /** @scenario "A feature reads its reserved credential alone, as absent, readable or unreadable" */
    it("answers absent when nothing is stored under the name", async () => {
      const { read } = reservedReader();

      await expect(read()).resolves.toEqual({ state: "absent" });
    });

    /** @scenario "A feature reads its reserved credential alone, as absent, readable or unreadable" */
    it("answers the stored value", async () => {
      const { service, read } = reservedReader();
      await service.createReserved({
        projectId: "project-1",
        name: "LANGY_KEY",
        value: "vk-1",
        actorId: "u",
      });

      await expect(read()).resolves.toEqual({ state: "readable", value: "vk-1" });
    });

    /** @scenario "A credential the cipher refuses for another reason is never replaced" */
    it("refuses, rather than answer unreadable, for a row the cipher refused for another reason", async () => {
      const { repository, service } = createService();
      repository.rows.push(row({ id: "reserved", name: "LANGY_KEY" }));
      repository.values.push(opened("LANGY_KEY", "misconfigured"));
      const reserved = { projectId: "project-1", name: "LANGY_KEY" };

      await expect(service.getReserved(reserved)).rejects.toBeInstanceOf(SecretUnreadableError);
      await expect(
        service.replaceReserved({ ...reserved, value: "vk-new", replacing: null, actorId: "u" }),
      ).rejects.toBeInstanceOf(SecretUnreadableError);
      expect(repository.updateCall).not.toHaveBeenCalled();
    });

    /** @scenario "A feature reads its reserved credential alone, as absent, readable or unreadable" */
    it("answers unreadable, without the reason, for a row the key cannot open", async () => {
      const { repository, service, read } = reservedReader();
      const reserved = { projectId: "project-1", name: "LANGY_KEY" };
      await service.createReserved({ ...reserved, value: "vk-1", actorId: "u" });
      repository.makeUnreadable(reserved);

      await expect(read()).resolves.toEqual({ state: "unreadable" });
    });

    /** @scenario "A feature reads its reserved credential alone, as absent, readable or unreadable" */
    it("is not failed by another secret that cannot be read", async () => {
      const { repository, service, read } = reservedReader();
      const other = { projectId: "project-1", name: "OTHER_KEY" };
      await repository.create({ ...other, value: "other", actorId: "u" });
      repository.makeUnreadable(other);
      await service.createReserved({
        projectId: "project-1",
        name: "LANGY_KEY",
        value: "vk-1",
        actorId: "u",
      });

      await expect(read()).resolves.toEqual({ state: "readable", value: "vk-1" });
    });

    /** @scenario "A feature reads its reserved credential alone, as absent, readable or unreadable" */
    it("refuses a name that is not reserved", async () => {
      const { service } = reservedReader();

      await expect(
        service.getReserved({ projectId: "project-1", name: "OPENAI_API_KEY" }),
      ).rejects.toThrow("not a reserved project secret name");
    });
  });

  describe("when the feature that owns a reserved name replaces its credential", () => {
    function replaceReservedService() {
      const repository = MemorySecretRepository.create();
      const service = SecretService.create({
        repository,
        reservedNames: ["LANGY_KEY"],
        maximumPerProject: 0,
        ...teamWithMembers([]),
      });
      const replace = (value: string, replacing: string | null = "vk-revoked") =>
        service.replaceReserved({
          projectId: "project-1",
          name: "LANGY_KEY",
          value,
          replacing,
          actorId: "u",
        });

      return { repository, service, replace };
    }

    /** @scenario "The feature that owns a reserved name replaces a credential that stopped working" */
    it("overwrites the stored value and still hides it", async () => {
      const { service, replace } = replaceReservedService();
      await service.createReserved({
        projectId: "project-1",
        name: "LANGY_KEY",
        value: "vk-revoked",
        actorId: "u",
      });

      await expect(replace("vk-fresh")).resolves.toEqual({ value: "vk-fresh" });

      await expect(service.getValues({ projectId: "project-1" })).resolves.toEqual({
        LANGY_KEY: "vk-fresh",
      });
      await expect(service.list({ projectId: "project-1" })).resolves.toEqual([]);
    });

    /** @scenario "The feature that owns a reserved name replaces a credential that stopped working" */
    it("stores the value when nothing is stored yet", async () => {
      const { service, replace } = replaceReservedService();

      await expect(replace("vk-fresh")).resolves.toEqual({ value: "vk-fresh" });

      await expect(service.getValues({ projectId: "project-1" })).resolves.toEqual({
        LANGY_KEY: "vk-fresh",
      });
    });

    /** @scenario "A replace over a credential another writer already replaced writes nothing" */
    it("answers the stored value without writing when it is no longer the one replaced", async () => {
      const { service, replace } = replaceReservedService();
      await service.createReserved({
        projectId: "project-1",
        name: "LANGY_KEY",
        value: "vk-other-writer",
        actorId: "u",
      });

      await expect(replace("vk-fresh")).resolves.toEqual({ value: "vk-other-writer" });

      await expect(service.getValues({ projectId: "project-1" })).resolves.toEqual({
        LANGY_KEY: "vk-other-writer",
      });
    });

    /** @scenario "A replace over a credential another writer already replaced writes nothing" */
    it("lets one of two concurrent replaces win and answers both with its value", async () => {
      const { service, replace } = replaceReservedService();
      await service.createReserved({
        projectId: "project-1",
        name: "LANGY_KEY",
        value: "vk-revoked",
        actorId: "u",
      });

      const [first, second] = await Promise.all([replace("vk-a"), replace("vk-b")]);

      const stored = (await service.getValues({ projectId: "project-1" })).LANGY_KEY;
      expect(["vk-a", "vk-b"]).toContain(stored);
      expect(first.value).toBe(stored);
      expect(second.value).toBe(stored);
    });

    /** @scenario "A replace over a credential another writer already replaced writes nothing" */
    it("answers the stored value when the row is deleted while it replaces", async () => {
      const { service, repository, replace } = replaceReservedService();
      await service.createReserved({
        projectId: "project-1",
        name: "LANGY_KEY",
        value: "vk-revoked",
        actorId: "u",
      });
      const [stored] = await repository.findAll({ projectId: "project-1" });

      const [answer] = await Promise.all([
        replace("vk-fresh"),
        repository.delete({ projectId: "project-1", id: stored!.id }),
      ]);

      expect(answer).toEqual({ value: "vk-fresh" });
      await expect(service.getValues({ projectId: "project-1" })).resolves.toEqual({
        LANGY_KEY: "vk-fresh",
      });
    });

    /** @scenario "The feature that owns a reserved name replaces a credential that stopped working" */
    it("attributes the write to the actor it names", async () => {
      const repository = MemorySecretRepository.create({
        userNames: { "user-1": "Alex", "user-7": "Sam" },
      });
      const service = SecretService.create({
        repository,
        reservedNames: ["LANGY_KEY"],
        maximumPerProject: 0,
        ...teamWithMembers([]),
      });
      const reserved = { projectId: "project-1", name: "LANGY_KEY" };
      await service.createReserved({ ...reserved, value: "vk-revoked", actorId: "user-1" });

      await service.replaceReserved({
        ...reserved,
        value: "vk-fresh",
        replacing: "vk-revoked",
        actorId: "user-7",
      });

      await expect(repository.findAll({ projectId: "project-1" })).resolves.toEqual([
        expect.objectContaining({
          name: "LANGY_KEY",
          createdBy: { name: "Alex" },
          updatedBy: { name: "Sam" },
        }),
      ]);
    });

    async function storeUnreadable() {
      const fixture = replaceReservedService();
      const reserved = { projectId: "project-1", name: "LANGY_KEY" };
      await fixture.service.createReserved({ ...reserved, value: "vk-sealed", actorId: "u" });
      fixture.repository.makeUnreadable(reserved);

      return fixture;
    }

    /** @scenario "A credential this deployment's key cannot open is replaced by the version it was seen at" */
    it("overwrites a row it saw unreadable", async () => {
      const { service, replace } = await storeUnreadable();

      await expect(replace("vk-fresh", null)).resolves.toEqual({ value: "vk-fresh" });

      await expect(
        service.getReserved({ projectId: "project-1", name: "LANGY_KEY" }),
      ).resolves.toEqual({ state: "readable", value: "vk-fresh" });
    });

    /** @scenario "A credential this deployment's key cannot open is replaced by the version it was seen at" */
    it("answers the other writer's value when it replaced the unreadable row first", async () => {
      const { service, replace } = await storeUnreadable();
      const first = await replace("vk-first", null);

      await expect(replace("vk-second", null)).resolves.toEqual({ value: "vk-first" });
      expect(first).toEqual({ value: "vk-first" });
      await expect(
        service.getReserved({ projectId: "project-1", name: "LANGY_KEY" }),
      ).resolves.toEqual({ state: "readable", value: "vk-first" });
    });

    /** @scenario "A credential this deployment's key cannot open is replaced by the version it was seen at" */
    it("lets one of two concurrent replaces over an unreadable row win", async () => {
      const { service, replace } = await storeUnreadable();

      const answers = await Promise.all([replace("vk-a", null), replace("vk-b", null)]);

      const reading = await service.getReserved({ projectId: "project-1", name: "LANGY_KEY" });
      expect(reading.state).toBe("readable");
      const stored = reading.state === "readable" ? reading.value : "";
      expect(["vk-a", "vk-b"]).toContain(stored);
      expect(answers).toEqual([{ value: stored }, { value: stored }]);
    });

    /** @scenario "A credential this deployment's key cannot open is replaced by the version it was seen at" */
    it("refuses a replace of a readable value over a row that has become unreadable", async () => {
      const { repository, replace } = await storeUnreadable();

      await expect(replace("vk-fresh", "vk-sealed")).rejects.toBeInstanceOf(SecretUnreadableError);
      await expect(repository.findAllValues({ projectId: "project-1" })).resolves.toEqual([
        expect.objectContaining({ readable: false }),
      ]);
    });

    /** @scenario "A credential this deployment's key cannot open is replaced by the version it was seen at" */
    it("rejects as unreadable when the winning row cannot be opened either", async () => {
      const { repository, replace } = replaceReservedService();
      const reserved = { projectId: "project-1", name: "LANGY_KEY" };
      await repository.create({ ...reserved, value: "vk-revoked", actorId: "u" });
      const original = repository.updateIfUnchanged.bind(repository);
      // The racer's write lands between this call's read and its guarded write, then seals.
      vi.spyOn(repository, "updateIfUnchanged").mockImplementationOnce(async (input) => {
        await repository.update({ ...input, value: "vk-racer" });
        repository.makeUnreadable(reserved);

        return original(input);
      });

      await expect(replace("vk-fresh")).rejects.toBeInstanceOf(SecretUnreadableError);
    });

    /** @scenario "The feature that owns a reserved name replaces a credential that stopped working" */
    it("refuses a name that is not reserved, writing nothing", async () => {
      const { repository, service } = replaceReservedService();

      await expect(
        service.replaceReserved({
          projectId: "project-1",
          name: "OPENAI_API_KEY",
          value: "sk",
          replacing: "old",
          actorId: "user-1",
        }),
      ).rejects.toThrow("not a reserved project secret name");
      await expect(repository.count({ projectId: "project-1" })).resolves.toBe(0);
    });
  });
});
