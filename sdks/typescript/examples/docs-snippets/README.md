# Docs snippets

Runs the code from the TypeScript docs pages against the SDK built from this
repository, with no network and no API key: spans go to an in-memory exporter.
It is a workspace package, so it installs from the repository's one lockfile,
and the SDK CI runs it after the build.

```bash
pnpm exec nx run langwatch:build   # from the repository root
pnpm --filter @langwatch/docs-snippets-example start
```

To check the same snippets against a published version, copy this folder
elsewhere, set `"langwatch"` in `package.json` to that version, replace each
`catalog:` with a version, and run `npm install && npm start`.
