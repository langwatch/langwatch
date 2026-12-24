import { z } from "zod";
import { moduleApi } from "@langwatch/module";
import { defineRestRouter } from "../src/rest/declaration.ts";
import { defineMiddlewareContext } from "../src/rest/request.ts";
const api = moduleApi<object>()("annotation");
const callerContext = defineMiddlewareContext("caller", z.object({ userId: z.string() }));
const route = () => defineRestRouter(api).withNamespace("annotations").withVersion("2026-09-08")
  .get("/", "read").withPermission("annotations:view")
  .withOutput(z.object({ id: z.string() })).withMiddlewareContext(callerContext);
route().handle((_args, caller) => ({ id: caller.userId }));
route().handle((_args, caller) => ({ id: caller.token }));
route().handle(() => ({ id: 42 }));
route().handle(() => new Response());
const payload = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string() }),
  z.object({ kind: z.literal("count"), count: z.number() }),
]);
const unionRoute = () => defineRestRouter(api).withNamespace("annotations").withVersion("2026-09-08")
  .post("/:id", "write").withParams(z.object({ id: z.string() }))
  .keepsRecords()
  .withInput(payload).withPermission("annotations:view").withOutput(z.object({ id: z.string() }));
unionRoute().withoutAudit("test route").handle(({ input }) => ({ id: input.kind === "text" ? input.text : String(input.count) }));
unionRoute().handle(({ input }) => ({ id: input.text }));
const conflict = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), id: z.string() }),
  z.object({ kind: z.literal("count"), count: z.number() }),
]);
defineRestRouter(api).withNamespace("annotations").withVersion("2026-09-08")
  .post("/:id", "conflict").withParams(z.object({ id: z.string() })).withInput(conflict)
  .keepsRecords();
defineRestRouter(api).withNamespace("annotations").withVersion("2026-09-08")
  .get("/", "shapes").withPermission("annotations:view")
  .withOutput(z.union([z.object({ a: z.string() }), z.object({ b: z.string() })]));
