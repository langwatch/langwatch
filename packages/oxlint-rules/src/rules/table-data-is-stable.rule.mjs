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

/** The initialiser of a local declared inside a function, the one each render runs again. */
function renderedInitOf({ context, identifier }) {
  let scope = context.sourceCode.getScope(identifier);
  while (scope && !scope.set.has(identifier.name)) scope = scope.upper;
  if (!scope || scope.type === "module" || scope.type === "global") return undefined;
  const declarator = scope.set.get(identifier.name)?.defs[0]?.node;
  if (declarator?.type !== "VariableDeclarator") return undefined;

  return declarator.id.type === "Identifier" ? declarator.init : undefined;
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
function buildsAnArray({ context, node }) {
  const value = resolved({ context, node });
  if (!value) return false;
  if (value.type === "ArrayExpression") return true;
  if (value.type === "CallExpression") return !HOOK_NAME.test(hookNameOf(value) ?? "");

  return (PARTS_OF[value.type]?.(value) ?? []).some((part) =>
    buildsAnArray({ context, node: part }),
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
