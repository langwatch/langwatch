import { defineRule } from "../define-rule.mjs";

// The logger removes customer text from an error it is given. It cannot see inside a string,
// so `error.message` put into a log line by hand carries that text straight through.

// Input that nothing has read yet, and a provider's answer, go out the same way.
const UNREAD_TEXT = /^(?:raw|upstream)(?:Body|Input|Message|Payload|Response|Text)?$/;
const SPAN_METHOD = /^(?:addEvent|setAttribute|setAttributes|setStatus)$/;
const SPAN_NAME = /(?:^s|S)pan(?:Ref)?$/;
// `child` and `setBindings` put their fields on every later line.
const LOG_METHOD = /^(?:fatal|error|warn|info|debug|trace|child|setBindings)$/;
// `logger`, `log`, `appLogger`, `request_log`, and a `diagnostics` sink in front of one;
// never `catalog` or `dialog`.
const LOGGER_NAME =
  /^diagnostics$|(?:^|_)(?:log|logger|Log|Logger|LOG|LOGGER)$|[\da-z](?:Log|Logger)$/;
const ERROR_NAME =
  /^(?:e|ex|err|error|cause|caught|exception|failure|raised|thrown)$|[\da-z](?:Err|Error|Exception|Failure)$/;
const ERROR_TEXT_FIELD = /^(?:message|stack)$/;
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
function isSpanCall({ context, node }) {
  const callee = unwrap(node.callee);
  if (callee.type !== "MemberExpression" || callee.computed) return false;

  return (
    SPAN_METHOD.test(callee.property.name) &&
    SPAN_NAME.test(lastName(callee.object) ?? "") &&
    !(
      callee.property.name === "setStatus" &&
      recordsItsError({ context, node, span: callee.object })
    )
  );
}

/** Beside `recordException` on one span the exporter withholds a status that is not ours. */
function recordsItsError({ context, node, span }) {
  let scope = node.parent;
  while (scope.parent && !isFunction(scope)) scope = scope.parent;
  const textOf = (each) => context.sourceCode.getText(unwrap(each));

  return callsUnder(scope.body).some((call) => {
    const callee = unwrap(call.callee);
    const isRecording =
      callee.type === "MemberExpression" && callee.property.name === "recordException";

    return isRecording && textOf(callee.object) === textOf(span);
  });
}

function isFunction(node) {
  return /Function/.test(node.type);
}

/** Every call under `node`, without those of the functions inside it. */
function callsUnder(node) {
  if (Array.isArray(node)) return node.flatMap(callsUnder);
  if (typeof node?.type !== "string" || isFunction(node)) return [];
  const inside = Object.entries(node)
    .filter(([key]) => key !== "parent")
    .flatMap(([, child]) => callsUnder(child));

  return node.type === "CallExpression" ? [node, ...inside] : inside;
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

/** `const { message } = error`, also under another name, and `catch ({ message })`. */
function isErrorTextTakenApart({ trail, node }) {
  const definition = definitionOf({ context: trail.context, identifier: node });
  const isCaught = definition?.type === "CatchClause";
  const pattern = isCaught ? definition.node.param : definition?.node.id;
  if (pattern?.type !== "ObjectPattern") return false;
  const taken = pattern.properties.find(({ value }) => (value?.left ?? value) === definition.name);

  return (
    ERROR_TEXT_FIELD.test(taken?.key.name ?? "") &&
    (isCaught || isForeignError({ trail, node: definition.node.init }))
  );
}

/** An error this code did not build itself: a catch binding, or a value named like one. */
function isForeignError({ trail, node }) {
  const { context } = trail;
  const inner = unwrap(node);
  // `result.errors[0]`
  if (inner?.type === "MemberExpression" && inner.computed) {
    return ERROR_LIST_NAME.test(lastName(inner.object) ?? "");
  }
  const name = lastName(inner);
  if (name === undefined) return false;
  if (inner.type !== "Identifier") return ERROR_NAME.test(name);

  const definition = definitionOf({ context, identifier: inner });
  if (definition?.type === "CatchClause") return definition.node.param === definition.name;
  if (trail.errorParameters.includes(definition?.name)) return true;
  if (trail.builtParameters.includes(definition?.name)) return false;

  return (
    ERROR_NAME.test(name) && constantValue({ context, identifier: inner })?.type !== "NewExpression"
  );
}

/** An error made with `new` here, or given to this helper by the code that made it. */
function isBuiltHere({ trail, node }) {
  const inner = unwrap(node);
  if (inner?.type !== "Identifier") return inner?.type === "NewExpression";
  const { context } = trail;
  const definition = definitionOf({ context, identifier: inner });

  return (
    trail.builtParameters.includes(definition?.name) ||
    constantValue({ context, identifier: inner })?.type === "NewExpression"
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
function helperGivesErrorText({ trail, call }) {
  const { context } = trail;
  const callee = unwrap(call.callee);
  const definition = definitionOf({ context, identifier: callee });
  const helper =
    definition?.type === "FunctionName"
      ? definition.node
      : constantValue({ context, identifier: callee });
  if (!helper?.body) return false;
  const returned = helper.body.type === "BlockStatement" ? returnedBy(helper.body) : [helper.body];

  // The helper may name its parameter anything; what it is given here decides.
  const parametersThat = (test) =>
    helper.params.filter((_parameter, index) => test({ trail, node: call.arguments[index] }));
  const inHelper = {
    ...deeper({ trail }),
    errorParameters: parametersThat(isForeignError),
    builtParameters: parametersThat(isBuiltHere),
  };

  return returned.some((node) => holdsErrorText({ trail: inHelper, node }));
}

/** `String(error)`, `error.toString()`, a shortened `error.message.slice(0, 200)` or a helper. */
function callGivesErrorText({ trail, node }) {
  const callee = unwrap(node.callee);
  if (callee.type === "Identifier") {
    return callee.name === "String"
      ? isForeignError({ trail, node: node.arguments[0] })
      : helperGivesErrorText({ trail, call: node });
  }
  if (callee.type !== "MemberExpression" || callee.computed) return false;
  if (callee.property.name === "toString") return isForeignError({ trail, node: callee.object });

  return (
    TEXT_KEEPING_METHOD.test(callee.property.name) &&
    holdsErrorText({ trail: deeper({ trail }), node: callee.object })
  );
}

/** `error.message` or `error.stack`, also of the `reason` a promise was rejected with. */
function isErrorMessage({ trail, node }) {
  if (node.computed || !ERROR_TEXT_FIELD.test(node.property.name)) return false;

  return lastName(node.object) === "reason" || isForeignError({ trail, node: node.object });
}

/** A constant is followed to what it was made from, a string or the fields of an object. */
function constantHoldsErrorText({ trail, node }) {
  if (isErrorTextTakenApart({ trail, node })) return true;
  const value = constantValue({ context: trail.context, identifier: node });

  return value !== undefined && holdsErrorText({ trail: deeper({ trail }), node: value });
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

/** One step further from the log call. */
function deeper({ trail }) {
  return { ...trail, depth: trail.depth + 1 };
}

/** Whether this value puts an error's own words into a string. */
function holdsErrorText({ trail, node }) {
  const inner = unwrap(node);
  if (!inner || trail.depth > 6) return false;
  if (inner.type === "CallExpression") return callGivesErrorText({ trail, node: inner });
  if (inner.type === "MemberExpression") return isErrorMessage({ trail, node: inner });
  if (inner.type === "Identifier") return constantHoldsErrorText({ trail, node: inner });

  const isTemplate = inner.type === "TemplateLiteral";
  return partsOf(inner).some(
    (part) =>
      (isTemplate && isForeignError({ trail, node: part })) ||
      holdsErrorText({ trail: deeper({ trail }), node: part }),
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
      fix: 'Call `span.recordException(error)`, or set the type: `span.setAttribute("error.type", error.name)`. See the `platform-primitives` skill.',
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
        if (!isLog && !isSpanCall({ context, node })) return;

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
  const trail = { context, depth: 0, errorParameters: [], builtParameters: [] };
  if (holdsErrorText({ trail, node: value })) return isLog ? "errorText" : "spanErrorText";

  return isLog && holdsUnreadText({ field, value }) ? "unreadText" : undefined;
}
