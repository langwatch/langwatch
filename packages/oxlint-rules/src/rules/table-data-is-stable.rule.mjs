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

function buildsAnArray(node) {
  if (!node) return false;
  if (node.type === "ArrayExpression") return true;
  if (node.type === "CallExpression") return !HOOK_NAME.test(hookNameOf(node) ?? "");

  return (PARTS_OF[node.type]?.(node) ?? []).some(buildsAnArray);
}

/** The initialiser of a `const` declared inside a function, the one render runs again. */
function renderedInitOf({ context, identifier }) {
  let scope = context.sourceCode.getScope(identifier);
  while (scope && !scope.set.has(identifier.name)) scope = scope.upper;
  if (!scope || scope.type === "module" || scope.type === "global") return undefined;
  const declarator = scope.set.get(identifier.name)?.defs[0]?.node;
  if (declarator?.type !== "VariableDeclarator") return undefined;

  return declarator.id.type === "Identifier" ? declarator.init : undefined;
}

export const tableDataIsStableRule = defineRule({
  name: "table-data-is-stable",
  kind: "problem",
  applies: isBrowserCode,
  messages: {
    dataBuiltInRender: {
      what: "`useReactTable` is given `data` that this component builds anew on every render.",
      why: "A new array resets the table, the reset renders it again, and the page never rests.",
      fix: "Build it in `useMemo` (the React Compiler skips a component that calls `useReactTable`), or name an empty fallback as a module constant.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (hookNameOf(node) !== "useReactTable") return;
        const [options] = node.arguments;
        if (options?.type !== "ObjectExpression") return;
        const property = options.properties.find(({ key }) => key?.name === "data");
        const data = property?.value;
        if (!data) return;
        const built =
          data.type === "Identifier" ? renderedInitOf({ context, identifier: data }) : data;
        if (buildsAnArray(built))
          context.report({ node: property, messageId: "dataBuiltInRender" });
      },
    };
  },
});
