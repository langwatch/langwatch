import { defineRule } from "../define-rule.mjs";

// The logger removes customer text from an error it is given. It cannot see inside a string,
// so `error.message` put into a log line by hand carries that text straight through.

// Input that nothing has read yet, and a provider's answer, go out the same way.
const UNREAD_TEXT = /^(?:raw|upstream)(?:Body|Input|Message|Payload|Response|Text)?$/;
const SPAN_METHOD = /^(?:addEvent|setAttribute|setAttributes)$/;
const SPAN_NAME = /(?:^s|S)pan(?:Ref)?$/;
// `child` and `setBindings` put their fields on every later line.
const LOG_METHOD = /^(?:fatal|error|warn|info|debug|trace|child|setBindings)$/;
// `logger`, `log`, `appLogger`, `request_log`; never `catalog` or `dialog`.
const LOGGER_NAME = /(?:^|_)(?:log|logger|Log|Logger|LOG|LOGGER)$|[\da-z](?:Log|Logger)$/;
const ERROR_NAME =
  /^(?:e|ex|err|error|cause|caught|exception|failure|raised|thrown)$|[\da-z](?:Err|Error|Exception|Failure)$/;
const ERROR_LIST_NAME = /(?:^e|E)rrors$/;
const TEXT_KEEPING_METHOD = /^(?:replace|replaceAll|slice|substring|trim)$/;
const WRAPPERS = new Set([
  "ChainExpression",
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);

function applies(file) {
  return (
    file.isProduction && /^(?:enterprise\/)?(?:apps|modules|packages)\//.test(file.workspacePath)
  );
}

function unwrap(node) {
  let inner = node;
  while (inner && WRAPPERS.has(inner.type)) inner = inner.expression;

  return inner;
}

/** The last name in `logger`, `this.logger` or `deps.logger`. */
function lastName(node) {
  const inner = unwrap(node);
  if (inner?.type === "Identifier") return inner.name;
  if (inner?.type === "MemberExpression" && !inner.computed) return inner.property.name;

  return undefined;
}

function isLogCall(node) {
  const callee = unwrap(node.callee);
  if (callee.type !== "MemberExpression" || callee.computed) return false;

  return LOG_METHOD.test(callee.property.name) && LOGGER_NAME.test(lastName(callee.object) ?? "");
}

/** A trace is stored and shown like a log line. */
function isSpanCall(node) {
  const callee = unwrap(node.callee);
  if (callee.type !== "MemberExpression" || callee.computed) return false;

  return SPAN_METHOD.test(callee.property.name) && SPAN_NAME.test(lastName(callee.object) ?? "");
}

/** `{ raw }` and `{ upstreamMessage: message }`, never `{ length: raw.length }`. */
function holdsUnreadText({ field, value }) {
  const name = lastName(value);
  if (name === undefined || name === "length") return false;

  return UNREAD_TEXT.test(name) || UNREAD_TEXT.test(field.key?.name ?? "");
}

function definitionOf({ context, identifier }) {
  let scope = context.sourceCode.getScope(identifier);
  while (scope) {
    const variable = scope.set.get(identifier.name);
    if (variable) return variable.defs[0];
    scope = scope.upper;
  }

  return undefined;
}

/** What a `const` was given; undefined for a parameter, an import or a `let`. */
function constantValue({ context, identifier }) {
  const definition = definitionOf({ context, identifier });
  if (definition?.type !== "Variable" || definition.parent?.kind !== "const") return undefined;

  return definition.node.id.type === "Identifier" ? unwrap(definition.node.init) : undefined;
}

/** An error this code did not build itself: a catch binding, or a value named like one. */
function isForeignError({ context, node }) {
  const inner = unwrap(node);
  // `result.errors[0]`
  if (inner?.type === "MemberExpression" && inner.computed) {
    return ERROR_LIST_NAME.test(lastName(inner.object) ?? "");
  }
  const name = lastName(inner);
  if (name === undefined) return false;
  if (inner.type !== "Identifier") return ERROR_NAME.test(name);

  const definition = definitionOf({ context, identifier: inner });
  if (definition?.type === "CatchClause") return true;

  return (
    ERROR_NAME.test(name) && constantValue({ context, identifier: inner })?.type !== "NewExpression"
  );
}

/** What the statements under `node` return, without those of the functions inside it. */
function returnedBy(node) {
  if (!node) return [];
  if (node.type === "ReturnStatement") return [node.argument];
  if (node.type === "IfStatement") {
    return [...returnedBy(node.consequent), ...returnedBy(node.alternate)];
  }
  if (node.type === "SwitchStatement") {
    return node.cases.flatMap((each) => each.consequent.flatMap(returnedBy));
  }
  if (node.type === "TryStatement") {
    return [node.block, node.handler?.body, node.finalizer].flatMap(returnedBy);
  }

  return node.type === "BlockStatement" ? node.body.flatMap(returnedBy) : [];
}

/** A function of this file that turns an error into text: `errorText(error)`. */
function helperGivesErrorText({ context, depth, callee }) {
  const definition = definitionOf({ context, identifier: callee });
  const helper =
    definition?.type === "FunctionName"
      ? definition.node
      : constantValue({ context, identifier: callee });
  if (!helper?.body) return false;
  const returned = helper.body.type === "BlockStatement" ? returnedBy(helper.body) : [helper.body];

  return returned.some((value) => holdsErrorText({ context, node: value, depth: depth + 1 }));
}

/** `String(error)`, `error.toString()`, a shortened `error.message.slice(0, 200)` or a helper. */
function callGivesErrorText({ context, depth, node }) {
  const callee = unwrap(node.callee);
  if (callee.type === "Identifier") {
    return callee.name === "String"
      ? isForeignError({ context, node: node.arguments[0] })
      : helperGivesErrorText({ context, depth, callee });
  }
  if (callee.type !== "MemberExpression" || callee.computed) return false;
  if (callee.property.name === "toString") return isForeignError({ context, node: callee.object });

  return (
    TEXT_KEEPING_METHOD.test(callee.property.name) &&
    holdsErrorText({ context, node: callee.object, depth: depth + 1 })
  );
}

/** `error.message` or `error.stack`, also of the `reason` a promise was rejected with. */
function isErrorMessage({ context, node }) {
  if (node.computed || !/^(?:message|stack)$/.test(node.property.name)) return false;

  return lastName(node.object) === "reason" || isForeignError({ context, node: node.object });
}

/** A constant is followed to what it was made from, a string or the fields of an object. */
function constantHoldsErrorText({ context, depth, node }) {
  const value = constantValue({ context, identifier: node });

  return value !== undefined && holdsErrorText({ context, node: value, depth: depth + 1 });
}

function partsOf(node) {
  if (node.type === "ConditionalExpression") return [node.consequent, node.alternate];
  // A comparison logs a boolean; only `+` keeps the text.
  if (node.type === "LogicalExpression" || node.operator === "+") return [node.left, node.right];
  if (node.type === "ArrayExpression") return node.elements;
  if (node.type === "ObjectExpression") {
    return node.properties.map((property) => property.value ?? property.argument);
  }

  return node.type === "TemplateLiteral" ? node.expressions : [];
}

/** Whether this value puts an error's own words into a string. */
function holdsErrorText({ context, node, depth = 0 }) {
  const inner = unwrap(node);
  if (!inner || depth > 6) return false;
  if (inner.type === "CallExpression") return callGivesErrorText({ context, depth, node: inner });
  if (inner.type === "MemberExpression") return isErrorMessage({ context, node: inner });
  if (inner.type === "Identifier") return constantHoldsErrorText({ context, depth, node: inner });

  const isTemplate = inner.type === "TemplateLiteral";
  return partsOf(inner).some(
    (part) =>
      (isTemplate && isForeignError({ context, node: part })) ||
      holdsErrorText({ context, node: part, depth: depth + 1 }),
  );
}

function fieldsOf(argument) {
  const inner = unwrap(argument);

  return inner?.type === "ObjectExpression" ? inner.properties : [argument];
}

export const loggedErrorIsTheObjectRule = defineRule({
  name: "logged-error-is-the-object",
  kind: "problem",
  applies,
  messages: {
    errorText: {
      what: "This log line holds an error's message as text.",
      why: "The logger removes customer text only from an error object; a string goes out unchanged.",
      fix: 'Pass the error itself: `logger.warn({ error }, "what failed")`. See the `platform-primitives` skill.',
    },
    spanErrorText: {
      what: "This span holds an error's message as text.",
      why: "A span is stored and shown like a log line, and the message can quote customer text.",
      fix: 'Set the error\'s type: `span.setAttribute("error.type", error.name)`. See the `platform-primitives` skill.',
    },
    unreadText: {
      what: "This log line holds input or a provider's answer as it arrived.",
      why: "It is customer text, and the logger cannot see inside a string.",
      fix: "Log its length and the ids beside it: `{ projectId, length: raw.length }`. See the `platform-primitives` skill.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const isLog = isLogCall(node);
        if (!isLog && !isSpanCall(node)) return;

        for (const field of node.arguments.flatMap(fieldsOf)) {
          const messageId = findingOf({ context, field, isLog });
          if (messageId) context.report({ node: field, messageId });
        }
      },
    };
  },
});

/** Which text a field of the call holds, if any. */
function findingOf({ context, field, isLog }) {
  const value = field.type === "Property" ? field.value : (field.argument ?? field);
  if (holdsErrorText({ context, node: value })) return isLog ? "errorText" : "spanErrorText";

  return isLog && holdsUnreadText({ field, value }) ? "unreadText" : undefined;
}
