import { defineRule } from "../define-rule.mjs";
import { hookNameOf, isBrowserCode } from "../react-state.mjs";

// TanStack Table resets its state when `data` is a new array, and the reset renders the table
// again. The React Compiler skips a component that calls `useReactTable`, so an array built in
// its render is new each time and the table renders for ever.

const HOOK_NAME = /^use[A-Z]/;

const PARTS_OF = {
  ConditionalExpression: (node) => [node.consequent, node.alternate],
  LogicalExpression: (node) => [node.left, node.right],
  TSAsExpression: (node) => [node.expression],
  TSNonNullExpression: (node) => [node.expression],
  TSSatisfiesExpression: (node) => [node.expression],
};

/** The default `name` takes inside a destructuring pattern, or nothing. */
function defaultIn({ pattern, name }) {
  if (pattern?.type === "AssignmentPattern") {
    return pattern.left.name === name ? pattern.right : defaultIn({ pattern: pattern.left, name });
  }
  if (pattern?.type !== "ObjectPattern") return undefined;

  for (const property of pattern.properties) {
    const found = defaultIn({ pattern: property.value, name });
    if (found) return found;
  }

  return undefined;
}

/** What a name in a function is set from each render: its initialiser, or its default value. */
function renderedInitOf({ context, identifier }) {
  let scope = context.sourceCode.getScope(identifier);
  while (scope && !scope.set.has(identifier.name)) scope = scope.upper;
  if (!scope || scope.type === "module" || scope.type === "global") return undefined;
  const { name } = identifier;
  const definition = scope.set.get(name)?.defs[0];
  if (definition?.type === "Parameter") {
    return definition.node.params
      ?.map((pattern) => defaultIn({ pattern, name }))
      .find((found) => found !== undefined);
  }
  if (definition?.node?.type !== "VariableDeclarator") return undefined;
  const { id, init } = definition.node;

  return id.type === "Identifier" ? init : defaultIn({ pattern: id, name });
}

/** What a node stands for once its local names are followed; a prop or module name stays itself. */
function resolved({ context, node }) {
  const seen = new Set();
  let current = node;
  while (current?.type === "Identifier" && !seen.has(current.name)) {
    seen.add(current.name);
    const init = renderedInitOf({ context, identifier: current });
    if (!init) return current;
    current = init;
  }

  return current;
}

/** Any call but a hook's counts: what it returns cannot be read here, and a mapper builds anew. */
function buildsAnArray({ context, node, visited = new Set() }) {
  const value = resolved({ context, node });
  if (!value || visited.has(value)) return false;
  visited.add(value);
  if (value.type === "ArrayExpression") return true;
  if (value.type === "CallExpression") return !HOOK_NAME.test(hookNameOf(value) ?? "");

  return (PARTS_OF[value.type]?.(value) ?? []).some((part) =>
    buildsAnArray({ context, node: part, visited }),
  );
}

export const tableDataIsStableRule = defineRule({
  name: "table-data-is-stable",
  kind: "problem",
  applies: isBrowserCode,
  messages: {
    dataBuiltInRender: {
      what: "`useReactTable` is given `data` that this component builds anew on every render.",
      why: "A new array resets the table, the reset renders it again, and the page never rests.",
      fix: "Build it in `useMemo` (the React Compiler skips a component that calls `useReactTable`), or name an empty fallback as a module constant. Read the `browser-module` skill.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (hookNameOf(node) !== "useReactTable") return;
        const options = resolved({ context, node: node.arguments[0] });
        if (options?.type !== "ObjectExpression") return;
        const property = options.properties.find(({ key }) => key?.name === "data");
        if (!property || !buildsAnArray({ context, node: property.value })) return;
        context.report({ node: property, messageId: "dataBuiltInRender" });
      },
    };
  },
});
