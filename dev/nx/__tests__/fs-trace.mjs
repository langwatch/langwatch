import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

// Preloaded into an oxlint run: records every file the lint rules touch, and each top-level
// package.json field they read, as JSON in $LINT_TRACE_OUT (lint-inputs.unit.test.mjs).
const paths = new Set();
const fields = [];
const manifestOf = new Map();

for (const name of ["readFileSync", "existsSync", "statSync", "lstatSync", "readdirSync"]) {
  const original = fs[name];
  const traced = function traced(path, ...rest) {
    paths.add(String(path));
    const value = original.call(fs, path, ...rest);
    if (typeof value === "string" && String(path).endsWith("package.json")) {
      manifestOf.set(value, String(path));
    }
    return value;
  };
  fs[name] = Object.assign(traced, original);
}
syncBuiltinESMExports();

const parse = JSON.parse;
JSON.parse = (text, reviver) => {
  const value = parse(text, reviver);
  const path = manifestOf.get(text);
  if (path === undefined) return value;
  const record = (field) => fields.push([path, String(field)]);

  return new Proxy(value, {
    get: (target, field) => (record(field), target[field]),
    has: (target, field) => (record(field), field in target),
    getOwnPropertyDescriptor: (target, field) => (
      record(field),
      Reflect.getOwnPropertyDescriptor(target, field)
    ),
  });
};

process.on("exit", () => {
  fs.writeFileSync(process.env.LINT_TRACE_OUT, JSON.stringify({ paths: [...paths], fields }));
});
