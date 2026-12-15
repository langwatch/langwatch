// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type { Named } from "@langwatch/module";
import { CODING_AGENTS_PATH } from "@langwatch/user-contract";
import { z } from "zod";

export const governanceOrganizationIntentSchema = z.enum(["AGENT_GOVERNANCE", "LLM_OPS"]);
export type GovernanceOrganizationIntent = z.infer<typeof governanceOrganizationIntentSchema>;

export const personaSchema = z.enum(["personal_only", "mixed", "project_only", "governance_admin"]);
export type Persona = z.infer<typeof personaSchema>;

const personaResolverInputSchemaDefinition = z
  .object({
    organizationIntent: governanceOrganizationIntentSchema.nullable(),
    userLastHomePath: z.string().nullable(),
    setupState: z
      .object({
        hasPersonalVKs: z.boolean(),
        hasIngestionSources: z.boolean(),
        hasRecentActivity: z.boolean(),
      })
      .strict(),
    hasApplicationTraces: z.boolean(),
    hasOrganizationManagePermission: z.boolean(),
    isEnterprise: z.boolean(),
    hasGovernanceUi: z.boolean(),
    firstProjectSlug: z.string().nullable(),
    /** The plan page for a Billing-only member (ADR-205); null for everyone else. */
    planHome: z.enum(["/settings/subscription", "/settings/license"]).nullable(),
    /** Holds the paid Developer seat (ADR-171): the one seat Coding agents is the home of. */
    hasCodingAgentSeat: z.boolean(),
    /** Where a member who reaches no team waits for one; null when the caller offers none. */
    waitingRoom: z.string().nullable(),
  })
  .strict();
export interface PersonaResolverInputSchema extends Named<
  typeof personaResolverInputSchemaDefinition
> {}
export const personaResolverInputSchema: PersonaResolverInputSchema =
  personaResolverInputSchemaDefinition;
export type PersonaResolverInput = z.infer<typeof personaResolverInputSchema>;

const personaResolutionSchemaDefinition = z
  .object({
    persona: personaSchema,
    destination: z.string(),
    isOverride: z.boolean(),
    governanceUiEnabled: z.boolean(),
    intentPinned: z.boolean(),
    /**
     * The same filtered project the resolver would route to — never a
     * personal workspace (ADR-038 v6). Callers offering a "project home"
     * option (the picker) must use this rather than an unfiltered query.
     */
    firstProjectSlug: z.string().nullable(),
  })
  .strict();
export interface PersonaResolutionSchema extends Named<typeof personaResolutionSchemaDefinition> {}
export const personaResolutionSchema: PersonaResolutionSchema = personaResolutionSchemaDefinition;
export type PersonaResolution = z.infer<typeof personaResolutionSchema>;

/** Pure home-routing policy. All I/O is resolved before this class is called. */
export class PersonaHomeResolverService {
  static create(): PersonaHomeResolverService {
    return new PersonaHomeResolverService();
  }

  resolve(input: PersonaResolverInput): PersonaResolution {
    const persona = this.detectPersona(input);

    // A Billing-only member reaches nothing else (ADR-205): the plan page beats every other rule,
    // and the browser's remembered product, which is why it answers as an override.
    if (input.planHome) {
      return {
        persona,
        destination: input.planHome,
        isOverride: true,
        governanceUiEnabled: input.hasGovernanceUi,
        intentPinned: false,
        firstProjectSlug: input.firstProjectSlug,
      };
    }

    // A member who reaches no team has nothing to open: they wait for one, over intent and pin.
    if (this.waitsForTeam(input)) {
      return {
        persona,
        destination: input.waitingRoom,
        isOverride: true,
        governanceUiEnabled: input.hasGovernanceUi,
        intentPinned: false,
        firstProjectSlug: null,
      };
    }

    if (input.organizationIntent) {
      return {
        persona,
        destination: this.intentDestination(input),
        isOverride: false,
        governanceUiEnabled: input.hasGovernanceUi,
        intentPinned: true,
        firstProjectSlug: input.firstProjectSlug,
      };
    }

    if (input.userLastHomePath) {
      return {
        persona,
        destination: input.userLastHomePath,
        isOverride: true,
        governanceUiEnabled: input.hasGovernanceUi,
        intentPinned: false,
        firstProjectSlug: input.firstProjectSlug,
      };
    }

    return {
      persona,
      destination: this.mapPersonaToDestination(persona, input),
      isOverride: false,
      governanceUiEnabled: input.hasGovernanceUi,
      intentPinned: false,
      firstProjectSlug: input.firstProjectSlug,
    };
  }

  /** Fail-safe used at transport boundaries when upstream signals are partial. */
  resolveSafe(
    input: Partial<PersonaResolverInput> & { firstProjectSlug: string | null },
  ): PersonaResolution {
    try {
      return this.resolve({
        organizationIntent: input.organizationIntent ?? null,
        userLastHomePath: input.userLastHomePath ?? null,
        setupState: input.setupState ?? {
          hasPersonalVKs: false,
          hasIngestionSources: false,
          hasRecentActivity: false,
        },
        hasApplicationTraces: input.hasApplicationTraces ?? false,
        hasOrganizationManagePermission: input.hasOrganizationManagePermission ?? false,
        isEnterprise: input.isEnterprise ?? false,
        hasGovernanceUi: input.hasGovernanceUi ?? false,
        firstProjectSlug: input.firstProjectSlug,
        planHome: input.planHome ?? null,
        hasCodingAgentSeat: input.hasCodingAgentSeat ?? false,
        waitingRoom: input.waitingRoom ?? null,
      });
    } catch {
      return {
        persona: "project_only",
        destination: fallbackDestination(input),
        isOverride: false,
        governanceUiEnabled: input.hasGovernanceUi ?? false,
        intentPinned: false,
        firstProjectSlug: input.firstProjectSlug,
      };
    }
  }

  private detectPersona(input: PersonaResolverInput): Persona {
    if (
      input.hasOrganizationManagePermission &&
      input.isEnterprise &&
      input.setupState.hasIngestionSources
    ) {
      return "governance_admin";
    }
    if (input.setupState.hasPersonalVKs && input.firstProjectSlug) {
      return "mixed";
    }
    if (input.setupState.hasPersonalVKs) return "personal_only";
    return "project_only";
  }

  /** No plan page, no organization-wide reach, no Developer seat and no team's project. */
  private waitsForTeam(
    input: PersonaResolverInput,
  ): input is PersonaResolverInput & { waitingRoom: string } {
    return (
      input.waitingRoom !== null &&
      !input.hasOrganizationManagePermission &&
      !input.hasCodingAgentSeat &&
      input.firstProjectSlug === null
    );
  }

  /** Coding agents is the home of the Developer seat only, and only where its pages exist. */
  private landsOnCodingAgents(input: PersonaResolverInput): boolean {
    return input.hasCodingAgentSeat && input.hasGovernanceUi;
  }

  private intentDestination(input: PersonaResolverInput): string {
    if (this.landsOnCodingAgents(input)) return CODING_AGENTS_PATH;
    const isGovernanceOrganization =
      input.organizationIntent === "AGENT_GOVERNANCE" && input.hasGovernanceUi;
    if (isGovernanceOrganization && input.hasOrganizationManagePermission) return "/governance";
    return input.firstProjectSlug ? `/${input.firstProjectSlug}` : "/settings";
  }

  private mapPersonaToDestination(persona: Persona, input: PersonaResolverInput): string {
    const noProjectHome = this.landsOnCodingAgents(input)
      ? CODING_AGENTS_PATH
      : "/onboarding/welcome";
    const projectHome = input.firstProjectSlug ? `/${input.firstProjectSlug}` : noProjectHome;

    if (!input.hasGovernanceUi) return projectHome;
    switch (persona) {
      case "governance_admin":
        return "/governance";
      case "personal_only":
      case "mixed":
        return this.landsOnCodingAgents(input) ? CODING_AGENTS_PATH : projectHome;
      case "project_only":
        return projectHome;
    }
  }
}

/** Where a resolve that threw sends the person: their project, coding agents, or onboarding. */
function fallbackDestination(input: {
  firstProjectSlug: string | null;
  hasCodingAgentSeat?: boolean;
}): string {
  if (input.firstProjectSlug) return `/${input.firstProjectSlug}`;
  if (input.hasCodingAgentSeat) return CODING_AGENTS_PATH;
  return "/onboarding/welcome";
}
