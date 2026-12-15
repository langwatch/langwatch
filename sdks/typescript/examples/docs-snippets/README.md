# Docs snippets

Runs the code from the TypeScript docs pages against the SDK built from this
repository, with no network and no API key: spans go to an in-memory exporter.
Each page runs in its own process, so one page that fails to load does not hide
the others.

```bash
pnpm exec nx run langwatch:build   # from the repository root
cd sdks/typescript/examples/docs-snippets
npm install
npm start
```

To check the same snippets against a published version, copy this folder
elsewhere, set `"langwatch"` in `package.json` to that version, and run
`npm install && npm start`.
