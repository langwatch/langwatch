/**
 * The self-hosted compose stack publishes only the app to the network.
 * Spec: specs/self-hosting/compose-network-exposure.feature.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

function readFromRoot(relative: string): string {
  return readFileSync(fileURLToPath(new URL(`../../../../${relative}`, import.meta.url)), "utf8");
}

/** The service block of a compose file: its lines up to the next top-level service. */
function composeService({ text, name }: { text: string; name: string }): string {
  const lines = text.split("\n");
  const start = lines.indexOf(`  ${name}:`);
  if (start === -1) throw new Error(`no service ${name}`);
  const end = lines.findIndex((line, index) => index > start && /^ {2}\S/.test(line));
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
}

/** Every entry of the service's `ports:` list, comments dropped. */
function publishedPorts({ text, name }: { text: string; name: string }): string[] {
  const lines = composeService({ text, name }).split("\n");
  const start = lines.findIndex((line) => /^ {4}ports:/.test(line));
  if (start === -1) return [];
  const inline = lines[start]!.match(/ports:\s*\[(.*)\]/);
  if (inline) return inline[1]!.split(",").map((entry) => entry.trim().replace(/^"|"$/g, ""));
  const ports: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    if (!/^ {6}/.test(line)) break;
    const entry = line.match(/^ {6}- (?:"([^"]+)"|'([^']+)'|([^\s#]+))\s*(#.*)?$/);
    if (!entry) throw new Error(`unsupported ports entry in ${name}: ${line}`);
    ports.push((entry[1] ?? entry[2] ?? entry[3])!);
  }
  return ports;
}

const SELF_HOST = "infra/compose.yml";

describe("the self-hosted compose stack", () => {
  describe("given the self-hosted compose file", () => {
    const text = readFromRoot(SELF_HOST);

    /** @scenario "Only the app is published on every interface" */
    it("publishes only the app on every interface, and the datastores on loopback", () => {
      expect(publishedPorts({ text, name: "app" })).toEqual(["5560:5560"]);
      expect(publishedPorts({ text, name: "postgres" })).toEqual(["127.0.0.1:5432:5432"]);
      expect(publishedPorts({ text, name: "clickhouse" })).toEqual(["127.0.0.1:8123:8123"]);
      for (const name of ["langwatch_nlp", "redis", "workers"]) {
        expect({ name, ports: publishedPorts({ text, name }) }).toEqual({ name, ports: [] });
      }
    });

    /** @scenario "The stack runs no langevals" */
    it("starts no langevals and sets no address for it", () => {
      expect(text.toLowerCase()).not.toContain("langevals");
    });

    /** @scenario "The Postgres password comes from POSTGRES_PASSWORD" */
    it("takes the Postgres password from POSTGRES_PASSWORD on both sides", () => {
      expect(composeService({ text, name: "postgres" })).toMatch(
        /^ {6}POSTGRES_PASSWORD: \$\{POSTGRES_PASSWORD:-prisma\}$/m,
      );
      for (const name of ["app", "workers"]) {
        expect(composeService({ text, name })).toContain(
          "DATABASE_URL: postgresql://prisma:${POSTGRES_PASSWORD:-prisma}@postgres:5432/",
        );
      }
      expect(text).not.toContain("prisma:prisma@");
      const nlp = composeService({ text, name: "langwatch_nlp" });
      expect(nlp).toMatch(/^ {6}- POSTGRES_PASSWORD=$/m);
      expect(nlp).toMatch(/^ {6}- CLICKHOUSE_PASSWORD=$/m);
    });
  });

  describe("given the development and agentic e2e compose files", () => {
    /** @scenario "Development and test compose files publish datastores on loopback only" */
    it("publishes every datastore and internal service on loopback", () => {
      const files: Record<string, string[]> = {
        "dev/compose.dev.yml": ["redis"],
        "dev/compose.dev.migration.yml": ["postgres", "clickhouse"],
        "dev/tests/agentic-e2e/compose.yml": [
          "langwatch_nlp",
          "langevals",
          "postgres",
          "redis",
          "opensearch",
        ],
      };
      for (const [file, services] of Object.entries(files)) {
        const text = readFromRoot(file);
        for (const name of services) {
          const ports = publishedPorts({ text, name });
          expect({ file, name, count: ports.length > 0 }).toEqual({ file, name, count: true });
          for (const port of ports) {
            expect({ file, name, port }).toEqual({
              file,
              name,
              port: expect.stringMatching(/^127\.0\.0\.1:/),
            });
          }
        }
      }
    });
  });
});
