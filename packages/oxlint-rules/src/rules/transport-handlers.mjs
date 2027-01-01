// Finding the handler a transport route declares, and reading the names in
// it, for `transport-declares`. Every helper takes the ESTree oxlint hands a
// rule; none parses or reads the disk.

const FUNCTION_EXPRESSIONS = new Set(["ArrowFunctionExpression", "FunctionExpression"]);
const TYPE_WRAPPERS = new Set(["TSAsExpression", "TSSatisfiesExpression", "TSTypeAssertion"]);
const FLUENT_ENDPOINT_METHODS = new Set([
  "withAuth",
  "withInput",
  "withOutput",
  "withPermission",
  "withPermissionWhenPresent",
  "withoutPermission",
  "withStatus",
  "withMiddlewareContext",
  "withRateLimit",
  "withoutRateLimit",
  "withResourceLimit",
  "withoutResourceLimit",
]);
const ROUTE_VERBS = new Set(["delete", "get", "patch", "post", "put", "register"]);
/** Where one route's own chain begins: its REST verb, or the tRPC procedure it names. */
const CHAIN_STARTS = new Set([...ROUTE_VERBS, "procedure"]);
const PRODUCED_BY_DECLARATION = new Map([
  ["withRawBody", ["raw"]],
  ["withMultipart", ["files"]],
  ["confirmsSpending", ["assertSpendingCovered"]],
]);
const REQUEST_READING_KINDS = new Set(["protocol", "forwarded"]);
const HANDLER_ARGUMENT = new Map([
  ["handle", 0],
  ["register", 2],
  ["registerRoute", 3],
]);

export function isFunctionExpression(node) {
  return FUNCTION_EXPRESSIONS.has(node?.type);
}

/** `x as T`, `x satisfies T` and `<T>x` all name the same value as `x`. */
export function unwrapTypeAssertions(node) {
  let current = node;
  while (TYPE_WRAPPERS.has(current?.type)) current = current.expression;

  return current;
}

/** `a.name`'s `name`; a computed member has none. */
export function propertyName(node) {
  if (node?.type !== "MemberExpression" || node.computed) return undefined;

  return node.property.name;
}

/** `a["key"]`'s `key`. */
export function stringKey(node) {
  if (node?.type !== "MemberExpression" || !node.computed) return undefined;
  const { value } = node.property;

  return typeof value === "string" ? value : undefined;
}

/** `ctx.app.traces` as `["ctx", "app", "traces"]`; any other shape has no path. */
export function propertyPath(node) {
  if (node?.type === "Identifier") return [node.name];
  if (node?.type === "ChainExpression") return propertyPath(node.expression);
  const name = propertyName(node);
  const parent = name === undefined ? undefined : propertyPath(node.object);

  return parent && [...parent, name];
}

/**
 * One destructured binding: `{ key: target }`, `{ key = fallback }` or `...rest`.
 * `name` is an identifier key; `key` also accepts a string-literal one.
 */
export function bindingElement(element) {
  if (element.type === "RestElement") {
    const { name } = element.argument;

    return { key: name, local: name, name, rest: true, target: element.argument };
  }
  const { value } = element;
  const target = value?.type === "AssignmentPattern" ? value.left : value;
  const key = element.computed ? undefined : element.key;
  const name = key?.type === "Identifier" ? key.name : undefined;
  const literal = typeof key?.value === "string" ? key.value : undefined;
  const local = target?.type === "Identifier" ? target.name : undefined;

  return { key: name ?? literal, local, name, rest: false, target };
}

/** The pattern a parameter binds, through a default value or a constructor property. */
export function parameterPattern(parameter) {
  if (parameter?.type === "AssignmentPattern") return parameter.left;
  if (parameter?.type === "TSParameterProperty") return parameter.parameter;

  return parameter;
}

function declarationOf(statement) {
  const exported = statement.type.startsWith("Export") && statement.declaration;

  return exported || statement;
}

/** The program's statements, with each `export` unwrapped to what it declares. */
export function topLevelStatements(program) {
  return program.body.map(declarationOf);
}

function methodKeyName(method) {
  if (method.computed) return undefined;
  const { key } = method;
  if (key.type === "Identifier") return key.name;

  return typeof key.value === "string" ? key.value : undefined;
}

function classMethods(declaration) {
  return declaration.body.body
    .filter((member) => member.type === "MethodDefinition" && member.kind === "method")
    .filter((method) => method.value.body && methodKeyName(method) !== undefined)
    .map((method) => [methodKeyName(method), method.value]);
}

function functionsDeclaredBy(statement) {
  if (statement.type === "FunctionDeclaration") {
    return statement.id && statement.body ? [[statement.id.name, statement]] : [];
  }
  if (statement.type === "VariableDeclaration") {
    return statement.declarations
      .filter((declaration) => declaration.id.type === "Identifier")
      .filter((declaration) => isFunctionExpression(declaration.init))
      .map((declaration) => [declaration.id.name, declaration.init]);
  }

  return statement.type === "ClassDeclaration" ? classMethods(statement) : [];
}

/** Every named top-level function and class method; a name declared twice resolves to none. */
export function localFunctions(program) {
  const functions = new Map();
  const ambiguous = new Set();
  for (const [name, declaration] of topLevelStatements(program).flatMap(functionsDeclaredBy)) {
    if (functions.has(name)) {
      functions.delete(name);
      ambiguous.add(name);
    } else if (!ambiguous.has(name)) {
      functions.set(name, declaration);
    }
  }

  return functions;
}

function boundMethodName(node) {
  if (node.type !== "CallExpression" || propertyName(node.callee) !== "bind") return undefined;

  return propertyName(node.callee.object);
}

/** The function a handler argument names: inline, a local function, or `this.method(.bind)`. */
export function resolveHandler(candidate, functions) {
  const node = unwrapTypeAssertions(candidate);
  if (!node) return undefined;
  if (isFunctionExpression(node)) return node;
  if (node.type === "Identifier") return functions.get(node.name);
  const name = propertyName(node) ?? boundMethodName(node);

  return name === undefined ? undefined : functions.get(name);
}

/** The handler argument of `.handle(h)`, `.register(_, _, h)` or `.registerRoute(_, _, _, h)`. */
export function endpointHandlerArgument(call) {
  const index = HANDLER_ARGUMENT.get(propertyName(call.callee));

  return index === undefined ? undefined : call.arguments[index];
}

function hasFluentReceiver(call) {
  let receiver = call.callee.object;
  while (receiver?.type === "CallExpression") {
    const name = propertyName(receiver.callee);
    if (name === undefined) return false;
    if (FLUENT_ENDPOINT_METHODS.has(name)) return true;
    receiver = receiver.callee.object;
  }

  return false;
}

function isRouteCallbackArgument(node) {
  const call = node.parent;
  if (call?.type !== "CallExpression") return false;

  return ROUTE_VERBS.has(propertyName(call.callee)) && call.arguments.includes(node);
}

function isInsideRouteCallback(call) {
  for (let node = call.parent; node; node = node.parent) {
    if (isFunctionExpression(node) && isRouteCallbackArgument(node)) return true;
  }

  return false;
}

/** `.handle(...)` closing a fluent endpoint chain, or inside a route verb's callback. */
function isFluentEndpointHandle(call) {
  return hasFluentReceiver(call) || isInsideRouteCallback(call);
}

/** What one link of a route chain hands its handler, as `@langwatch/api/rest` declares it. */
function fieldsProducedBy(link) {
  const name = propertyName(link.callee);
  if (name === "withPermission") return declaresPermissionTarget(link) ? ["target"] : [];
  if (name === "withCredential") return declaresKey(link) ? ["key"] : [];
  if (name === "withAccess") return declaresPublicRoute(link) ? ["recordKey"] : [];
  if (name === "withPermissionWhenPresent") {
    return declaresHandlerAsk(link) ? ["askFieldPermission"] : [];
  }
  if (name !== "withResponse") return PRODUCED_BY_DECLARATION.get(name) ?? [];
  const [kind] = link.arguments;
  const readsRequest = kind?.type === "Literal" && REQUEST_READING_KINDS.has(kind.value);

  return readsRequest ? ["response", "request"] : ["response"];
}

/** `.withCredential(door, { key: true })` hands the handler the key its door resolved (E5). */
function declaresKey(link) {
  const options = link.arguments[1];
  return (
    options?.type === "ObjectExpression" &&
    options.properties.some(
      (property) =>
        (property.key?.name === "key" || property.key?.value === "key") &&
        property.value?.type === "Literal" &&
        property.value.value === true,
    )
  );
}

/** `.withAccess(publicRoute(...))` hands the handler `recordKey`: no door names its key. */
function declaresPublicRoute(link) {
  const [access] = link.arguments;

  return access?.type === "CallExpression" && access.callee?.name === "publicRoute";
}

/** The literal an object argument gives one key, or nothing. */
function literalOption(options, name) {
  if (options?.type !== "ObjectExpression") return undefined;
  const found = options.properties.find(
    (property) => property.key?.name === name || property.key?.value === name,
  );

  return found?.value?.type === "Literal" ? found.value : undefined;
}

/** `.withPermissionWhenPresent({ askedBy: "handler" })` hands the handler the door's own ask. */
function declaresHandlerAsk(link) {
  return literalOption(link.arguments[0], "askedBy")?.value === "handler";
}

/** The fields whose permission a `.handle(h)` call's own route leaves to its handler. */
export function fieldsLeftToHandler(call) {
  const fields = [];
  let link = call.callee.object;
  while (link?.type === "CallExpression") {
    const name = propertyName(link.callee);
    if (name === undefined || CHAIN_STARTS.has(name)) break;
    if (name === "withPermissionWhenPresent" && declaresHandlerAsk(link)) {
      const field = literalOption(link.arguments[0], "field");
      if (field) fields.push(field);
    }
    link = link.callee.object;
  }

  return fields;
}

/** `.withPermission(perm, { at })` hands the handler the target its door authorised. */
function declaresPermissionTarget(link) {
  const options = link.arguments[1];

  return (
    options?.type === "ObjectExpression" &&
    options.properties.some(
      (property) => property.key?.name === "at" || property.key?.value === "at",
    )
  );
}

/** `.withCredential(door, { session })` hands the handler the session its schema types. */
function credentialSession(link) {
  if (propertyName(link.callee) !== "withCredential") return undefined;
  const options = link.arguments[1];
  const declares =
    options?.type === "ObjectExpression" &&
    options.properties.some(
      (property) => property.key?.name === "session" || property.key?.value === "session",
    );

  return declares;
}

/** The context fields a `.handle(h)` call's own route declared, read back to its verb. */
export function declaredProducerFields(call) {
  const fields = new Set();
  let link = call.callee.object;
  let routeCredential;
  let permissions = 0;
  while (link?.type === "CallExpression") {
    for (const field of fieldsProducedBy(link)) fields.add(field);
    routeCredential ??= credentialSession(link);
    const name = propertyName(link.callee);
    if (name === "withPermission") permissions += 1;
    if (name === undefined || CHAIN_STARTS.has(name)) break;
    link = link.callee.object;
  }
  if (routeCredential ?? routerSessionOf(link)) fields.add("session");
  // A route asking at several projects is handed each one's proof by field (ADR-201 §2).
  if (permissions > 1) fields.add("authorizations");

  return fields;
}

/** The router-level credential: any `withCredential` link before the first route verb. */
function routerSessionOf(verb) {
  let declared = false;
  for (
    let link = verb?.callee?.object;
    link?.type === "CallExpression";
    link = link.callee.object
  ) {
    const name = propertyName(link.callee);
    if (name === undefined) break;
    if (ROUTE_VERBS.has(name)) declared = false;
    else declared ||= credentialSession(link) === true;
  }

  return declared;
}

/** How a call registers a handler: fluent `.handle(h)`, legacy `.registerRoute(...)`, or not. */
export function handlerRegistration(call) {
  const name = propertyName(call.callee);
  const [first, , , fourth] = call.arguments;
  if (name === "handle" && first && isFluentEndpointHandle(call)) {
    return { candidate: first, fluent: true };
  }

  return name === "registerRoute" && fourth ? { candidate: fourth, fluent: false } : undefined;
}
