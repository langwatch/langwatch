import { bindTrpcMiddlewareContext, defineMiddlewareContext } from "@langwatch/api/trpc";
import { z } from "zod";

/** The process binds the signed-in person by this name for every namespace; a suite does too. */
const sessionPerson = defineMiddlewareContext(
  "organizationSessionPerson",
  z.object({ name: z.string().nullable(), email: z.string().nullable() }).nullable(),
);

type SessionPerson = z.input<typeof sessionPerson.schema>;

/** The mount's answer for the session person: the one a suite names, or nobody's name. */
export function sessionPersonBinding(person: SessionPerson = null) {
  return bindTrpcMiddlewareContext(sessionPerson, (_ctx: unknown) => person);
}
