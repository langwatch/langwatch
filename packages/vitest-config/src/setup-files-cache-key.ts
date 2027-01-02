import type { Plugin } from "vitest/config";

/**
 * Keeps a setup file's cached transform apart per pool. A vm pool stores the file under its path,
 * the others under its URL. Given the path, a worker that shares modules finds the setup already
 * run and skips it for every file after the first. See test-isolation-in-vm-contexts.feature.
 */
export function setupFilesCacheKey(): Plugin {
  return {
    name: "langwatch:setup-files-cache-key",
    configureVitest({ project, defineCacheKeyGenerator }) {
      const { pool, setupFiles } = project.config;
      const files = new Set(setupFiles);
      defineCacheKeyGenerator(({ id }) => (files.has(id) ? `setup file on ${pool}` : undefined));
    },
  };
}
