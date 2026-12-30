/**
 * user's memory database with its people and sign-in methods on Better Auth's memory tables, as
 * user and auth share one Postgres: what user's real adoption deletes is what a sign-in reads.
 * Only the storage moves; every rule stays in user's real repositories and services.
 */
import { fromDate, nowInstant, Temporal, toDate, type Instant } from "@langwatch/time";
import { userNotificationChoiceSchema } from "@langwatch/user-contract";
import { z } from "zod";

import type { MemoryUserDatabase } from "../../repositories/memory/memory.user.database.ts";

type StoredRow = Record<string, unknown>;

/** Better Auth's tables by auth's model names; a commit replaces an array, so read one per call. */
export type BetterAuthTables = {
  User: StoredRow[];
  Account: StoredRow[];
  passkey: StoredRow[];
  twoFactor: StoredRow[];
};

type UserRow = ReturnType<MemoryUserDatabase["rows"]>[number];
type AccountRow = ReturnType<MemoryUserDatabase["accountsOf"]>[number];

const preferencesSchema = z.record(z.string(), userNotificationChoiceSchema).catch({});
const domainsSchema = z.array(z.string()).catch([]);

/** A row as the adapter stores it: dates, never `Instant` (a transaction structuredClones it). */
const stored = (row: object): StoredRow =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      value instanceof Temporal.Instant ? toDate(value) : value,
    ]),
  );

/** A Better Auth `User` row as user's repositories read it; unwritten columns take defaults. */
function userRowOf(row: StoredRow): UserRow {
  const at = (key: string): Instant | null => {
    const value = row[key];
    return value instanceof Date ? fromDate(value) : null;
  };
  const text = (key: string): string | null => {
    const value = row[key];
    return typeof value === "string" ? value : null;
  };
  return {
    id: String(row.id),
    name: text("name"),
    email: text("email"),
    emailVerified: row.emailVerified === true,
    signupConfirmationPending: row.signupConfirmationPending === true,
    image: text("image"),
    pendingSsoSetup: row.pendingSsoSetup === true,
    createdAt: at("createdAt") ?? nowInstant(),
    updatedAt: at("updatedAt") ?? nowInstant(),
    lastLoginAt: at("lastLoginAt"),
    deactivatedAt: at("deactivatedAt"),
    suspensionHeldAt: at("suspensionHeldAt"),
    suspensionHeldBy: text("suspensionHeldBy"),
    createdBy: text("createdBy"),
    lastHomePath: text("lastHomePath"),
    tracesExplorerTourDismissedAt: at("tracesExplorerTourDismissedAt"),
    langyCodeAccessPreference: text("langyCodeAccessPreference"),
    passkeyNudgeDismissedAt: at("passkeyNudgeDismissedAt"),
    twoFactorEnabled: row.twoFactorEnabled === true,
    joinOfferDismissedDomains: domainsSchema.parse(row.joinOfferDismissedDomains),
    notificationPreferences: preferencesSchema.parse(row.notificationPreferences),
    passwordResetRequiredAt: at("passwordResetRequiredAt"),
  };
}

const accountRowOf = (row: StoredRow): AccountRow => ({
  id: String(row.id),
  userId: String(row.userId),
  type: typeof row.type === "string" ? row.type : "credential",
  provider: String(row.provider),
  issuer: typeof row.issuer === "string" ? row.issuer : String(row.provider),
  providerAccountId: String(row.providerAccountId),
  password: typeof row.password === "string" ? row.password : null,
});

/** Inserts or merges by id, keeping the columns only Better Auth writes. */
function upsert({ table, row }: { table: StoredRow[]; row: StoredRow }): StoredRow[] {
  const held = table.find((existing) => existing.id === row.id);
  const now = new Date();
  const merged = { createdAt: now, ...held, ...row, updatedAt: now };
  return held
    ? table.map((existing) => (existing === held ? merged : existing))
    : [...table, merged];
}

/** `database` with its users, accounts, passkeys and two-step rows kept on `tables`. */
export function userDatabaseOverTables({
  database,
  tables,
}: {
  database: MemoryUserDatabase;
  tables: BetterAuthTables;
}): MemoryUserDatabase {
  const ofUser = (userId: string) => (row: StoredRow) => row.userId === userId;
  const notOfUser = (userId: string) => (row: StoredRow) => row.userId !== userId;
  const shared: Partial<MemoryUserDatabase> = {
    rows: () => tables.User.map(userRowOf),
    usersWithEmail: (email) => tables.User.filter((row) => row.email === email).map(userRowOf),
    usersById: (ids) => tables.User.filter((row) => ids.includes(String(row.id))).map(userRowOf),
    writeUser: (row) => void (tables.User = upsert({ table: tables.User, row: stored(row) })),
    deleteUser: (id) => {
      tables.User = tables.User.filter((row) => row.id !== id);
      tables.Account = tables.Account.filter(notOfUser(id));
      tables.passkey = tables.passkey.filter(notOfUser(id));
      tables.twoFactor = tables.twoFactor.filter(notOfUser(id));
    },
    accountsOf: (userId) => tables.Account.filter(ofUser(userId)).map(accountRowOf),
    accountsById: (ids) =>
      tables.Account.filter((row) => ids.includes(String(row.id))).map(accountRowOf),
    writeAccount: (row) => void (tables.Account = upsert({ table: tables.Account, row })),
    deleteAccount: (id) => void (tables.Account = tables.Account.filter((row) => row.id !== id)),
    passkeyCount: (userId) => tables.passkey.filter(ofUser(userId)).length,
    writePasskey: (row) => void (tables.passkey = upsert({ table: tables.passkey, row })),
    deletePasskeysOf: (userId) => void (tables.passkey = tables.passkey.filter(notOfUser(userId))),
    twoFactorCount: (userId) => tables.twoFactor.filter(ofUser(userId)).length,
    writeTwoFactor: (row) => void (tables.twoFactor = upsert({ table: tables.twoFactor, row })),
    deleteTwoFactorsOf: (userId) =>
      void (tables.twoFactor = tables.twoFactor.filter(notOfUser(userId))),
  };
  return new Proxy(database, {
    get(target, property) {
      const own: unknown = Reflect.get(shared, property);
      if (own !== undefined) return own;
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
