/**
 * @vitest-environment node
 * Run parameter resolution and secret protection before scheduling.
 */

import type {
  ScenarioRunConfig,
  RunParameterValues,
  ScenarioParameterDefinition,
} from "@langwatch/scenario-contract";
import { describe, expect, it } from "vitest";

import { resolveRunParameters } from "../features/run/run-parameters.ts";

const SECRET_VALUE = "tok-live-abc123";

function scenario(overrides: Partial<ScenarioRunConfig> = {}): ScenarioRunConfig {
  return {
    id: "scen_1",
    name: "Refund flow",
    version: 1,
    situation: "A customer asks for a refund",
    criteria: ["Answers the question"],
    parameters: null,
    ...overrides,
  };
}

function resolve(params: { scenarios: ScenarioRunConfig[]; values?: RunParameterValues }) {
  return resolveRunParameters(params);
}

describe("resolveRunParameters", () => {
  describe("given a scenario declaring a secret parameter", () => {
    const declaring = scenario({
      parameters: [
        { name: "api_token", secret: true },
        { name: "region", defaultValue: "eu-central" },
      ],
    });

    describe("when the run supplies its value", () => {
      it("keeps the value out of the plain record and returns it as a secret", async () => {
        const resolved = await resolve({
          scenarios: [declaring],
          values: { api_token: SECRET_VALUE },
        });

        expect(resolved.get("scen_1")?.parameters).toEqual({
          region: "eu-central",
        });
        expect(resolved.get("scen_1")?.secretParameters).toEqual({
          api_token: SECRET_VALUE,
        });
      });
    });

    describe("when the run supplies no value for it", () => {
      /** @scenario "A secret parameter value must be supplied when the run starts" */
      it("rejects the run naming the parameter", async () => {
        await expect(resolve({ scenarios: [declaring] })).rejects.toMatchObject({
          code: "scenario_secret_parameter_missing",
          meta: { names: ["api_token"] },
        });
      });

      /** @scenario "Error messages never contain a secret value" */
      it("rejects a value that is not text the same way", async () => {
        await expect(
          resolve({ scenarios: [declaring], values: { api_token: 42 } }),
        ).rejects.toMatchObject({
          code: "scenario_secret_parameter_missing",
        });
      });

      // The run dialog cannot send an empty field, but a caller that goes
      // straight to the API can, and a credential of no length is not one.
      /** @scenario "A secret parameter value must be supplied when the run starts" */
      it("rejects an empty value the same way", async () => {
        await expect(
          resolve({ scenarios: [declaring], values: { api_token: "" } }),
        ).rejects.toMatchObject({
          code: "scenario_secret_parameter_missing",
          meta: { names: ["api_token"] },
        });
      });
    });

    describe("when the rejection is read back", () => {
      /** @scenario "Error messages never contain a secret value" */
      it("names the parameter without carrying any value", async () => {
        const scenarios = [
          scenario({
            situation: "A {{ params.api_token }} customer asks for a refund",
            parameters: [{ name: "api_token", secret: true }],
          }),
        ];

        const error = await resolve({
          scenarios,
          values: { api_token: SECRET_VALUE },
        }).catch((thrown: unknown) => thrown);

        expect(JSON.stringify(error)).not.toContain(SECRET_VALUE);
        expect((error as Error).message).not.toContain(SECRET_VALUE);
        expect((error as Error).message).toContain("api_token");
      });
    });
  });

  describe("given a scenario whose own text reads a secret parameter", () => {
    describe("when the run is started", () => {
      /** @scenario "Scenario text cannot read a secret parameter" */
      it("rejects the run with the dedicated error", async () => {
        await expect(
          resolve({
            scenarios: [
              scenario({
                situation: "Use {{ params.api_token }} to call the API",
                parameters: [{ name: "api_token", secret: true }],
              }),
            ],
            values: { api_token: SECRET_VALUE },
          }),
        ).rejects.toMatchObject({
          code: "scenario_secret_parameter_in_text",
          meta: { names: ["api_token"], field: "situation" },
        });
      });

      /** @scenario "Scenario text cannot read a secret parameter" */
      it("names the criterion that reads it", async () => {
        await expect(
          resolve({
            scenarios: [
              scenario({
                criteria: ["Answers", "Sends {{ params.api_token }}"],
                parameters: [{ name: "api_token", secret: true }],
              }),
            ],
            values: { api_token: SECRET_VALUE },
          }),
        ).rejects.toMatchObject({
          code: "scenario_secret_parameter_in_text",
          meta: { field: "criteria[1]" },
        });
      });
    });

    describe("when the missing name is a plain one", () => {
      it("still reports it as a plain missing name", async () => {
        await expect(
          resolve({
            scenarios: [
              scenario({
                situation: "A {{ params.account_tier }} customer",
                parameters: [{ name: "account_tier" }],
              }),
            ],
          }),
        ).rejects.toMatchObject({ code: "scenario_parameter_missing" });
      });
    });
  });

  describe("given two scenarios in one run declaring the same name", () => {
    describe("when one calls it secret and the other plain", () => {
      /** @scenario "A name declared secret in one scenario and plain in another rejects the run" */
      it("rejects the run", async () => {
        await expect(
          resolve({
            scenarios: [
              scenario({
                id: "scen_secret",
                parameters: [{ name: "api_token", secret: true }],
              }),
              scenario({
                id: "scen_plain",
                parameters: [{ name: "api_token", defaultValue: "public" }],
              }),
            ],
            values: { api_token: SECRET_VALUE },
          }),
        ).rejects.toMatchObject({
          code: "scenario_secret_parameter_conflict",
          meta: { names: ["api_token"] },
        });
      });
    });

    describe("when only one scenario declares it secret", () => {
      it("resolves the secret only for the scenario that declares it", async () => {
        const resolved = await resolve({
          scenarios: [
            scenario({
              id: "scen_secret",
              parameters: [{ name: "api_token", secret: true }],
            }),
            scenario({ id: "scen_none", parameters: [] }),
          ],
          values: { api_token: SECRET_VALUE },
        });

        expect(resolved.get("scen_secret")?.secretParameters).toEqual({
          api_token: SECRET_VALUE,
        });
        expect(resolved.get("scen_none")?.secretParameters).toEqual({});
        expect(resolved.get("scen_none")?.parameters).toEqual({});
      });
    });
  });

  describe("given a scenario defaulting a parameter outside its own options", () => {
    describe("when the run supplies no value for it", () => {
      /** @scenario "A scenario's own default outside its own options still runs" */
      it("resolves the default, as on main", async () => {
        const resolved = await resolveRunParameters({
          scenarios: [
            scenario({
              parameters: [{ name: "world", options: ["busy-project"], defaultValue: "empty" }],
            }),
          ],
        });

        expect(resolved.get("scen_1")?.parameters).toEqual({ world: "empty" });
      });
    });
  });

  describe("given a scenario defaulting a parameter outside the target's options", () => {
    describe("when the run supplies no value for it", () => {
      it("rejects the run naming the parameter and the default", async () => {
        await expect(
          resolveRunParameters({
            scenarios: [scenario({ parameters: [{ name: "world", defaultValue: "empty" }] })],
            targetDefinitions: [{ name: "world", options: ["busy-project"] }],
          }),
        ).rejects.toMatchObject({
          code: "scenario_parameter_option_invalid",
          meta: { name: "world", value: "empty" },
        });
      });
    });
  });

  describe("given a target defaulting a parameter outside the scenario's options", () => {
    describe("when the run supplies no value for it", () => {
      /** @scenario "A default outside the options another source declares is refused" */
      it("rejects the run naming the parameter and the default", async () => {
        await expect(
          resolveRunParameters({
            scenarios: [
              scenario({ parameters: [{ name: "world", options: ["no-recent-traces"] }] }),
            ],
            targetDefinitions: [{ name: "world", defaultValue: "busy-project" }],
          }),
        ).rejects.toMatchObject({
          code: "scenario_parameter_option_invalid",
          meta: { name: "world", value: "busy-project" },
        });
      });
    });
  });

  describe("given a target declaring a required parameter with no default", () => {
    const targetDefinitions: ScenarioParameterDefinition[] = [
      { name: "plan", required: true },
      { name: "model", defaultValue: "gpt-5-mini" },
    ];

    describe("when the run supplies no value for it", () => {
      /** @scenario "A required parameter with no value is refused before scheduling" */
      it("rejects the run naming the parameter", async () => {
        await expect(
          resolveRunParameters({
            scenarios: [scenario({ parameters: [] })],
            targetDefinitions,
          }),
        ).rejects.toMatchObject({
          code: "scenario_parameter_required",
          meta: { names: ["plan"] },
        });
      });
    });

    describe("when the run supplies its value", () => {
      it("resolves it beside the target's other defaults", async () => {
        const resolved = await resolveRunParameters({
          scenarios: [scenario({ parameters: [] })],
          targetDefinitions,
          values: { plan: "enterprise" },
        });

        expect(resolved.get("scen_1")?.parameters).toEqual({
          plan: "enterprise",
          model: "gpt-5-mini",
        });
      });
    });

    describe("when the scenario declares a default for the same name", () => {
      it("accepts the run and resolves the scenario's default", async () => {
        const resolved = await resolveRunParameters({
          scenarios: [scenario({ parameters: [{ name: "plan", defaultValue: "free" }] })],
          targetDefinitions,
        });

        expect(resolved.get("scen_1")?.parameters).toMatchObject({
          plan: "free",
        });
      });
    });
  });

  describe("given a run supplying a name no scenario declares", () => {
    describe("when the run is started", () => {
      it("still rejects with the unknown-name error", async () => {
        await expect(
          resolve({
            scenarios: [scenario({ parameters: [{ name: "region" }] })],
            values: { regoin: "us-east" },
          }),
        ).rejects.toMatchObject({ code: "scenario_parameter_unknown" });
      });
    });
  });

  describe("given a target declaring a closed option list", () => {
    const targetDefinitions: ScenarioParameterDefinition[] = [
      { name: "model", options: ["gpt-5-mini", "gpt-5"] },
    ];

    /** @scenario "A value outside a closed option list is refused before scheduling" */
    it("refuses a value outside the list and names the options", async () => {
      await expect(
        resolveRunParameters({
          scenarios: [scenario({ parameters: [] })],
          targetDefinitions,
          values: { model: "not-an-option" },
        }),
      ).rejects.toMatchObject({
        code: "scenario_parameter_option_invalid",
        meta: { name: "model", options: ["gpt-5-mini", "gpt-5"] },
      });
    });

    it("accepts a value inside the list", async () => {
      const resolved = await resolveRunParameters({
        scenarios: [scenario({ parameters: [] })],
        targetDefinitions,
        values: { model: "gpt-5" },
      });

      expect(resolved.get("scen_1")?.parameters).toEqual({ model: "gpt-5" });
    });
  });

  describe("given the scenario and the target each listing other options for one name", () => {
    describe("when the run supplies a value only the scenario lists", () => {
      /** @scenario "A supplied value outside any option list declared for its name is refused" */
      it("refuses it against the agent's options", async () => {
        await expect(
          resolveRunParameters({
            scenarios: [scenario({ parameters: [{ name: "world", options: ["empty"] }] })],
            targetDefinitions: [{ name: "world", options: ["busy"] }],
            values: { world: "empty" },
          }),
        ).rejects.toMatchObject({
          code: "scenario_parameter_option_invalid",
          meta: { name: "world", value: "empty", options: ["busy"] },
        });
      });
    });
  });

  describe("given the scenario and the target declare different names", () => {
    const targetDefinitions: ScenarioParameterDefinition[] = [{ name: "model" }];
    const scenarios = [scenario({ parameters: [{ name: "tenant", defaultValue: "acme" }] })];

    /** @scenario "Unknown parameter names are checked per target against its agent" */
    it("accepts the target's name and refuses one neither declares", async () => {
      const resolved = await resolveRunParameters({
        scenarios,
        targetDefinitions,
        values: { model: "gpt-5-mini" },
      });
      expect(resolved.get("scen_1")?.parameters).toEqual({
        tenant: "acme",
        model: "gpt-5-mini",
      });

      await expect(
        resolveRunParameters({
          scenarios,
          targetDefinitions,
          values: { region: "eu" },
        }),
      ).rejects.toMatchObject({
        code: "scenario_parameter_unknown",
        meta: { unknownKeys: ["region"] },
      });
    });

    /** @scenario "The refusal names the target it was resolved for" */
    it("names the target the values were resolved for", async () => {
      await expect(
        resolveRunParameters({
          scenarios,
          targetDefinitions,
          targetLabel: "support-agent · production",
          values: { region: "eu" },
        }),
      ).rejects.toMatchObject({
        meta: { targetLabel: "support-agent · production" },
      });
    });
  });

  describe("given the scenario and the target both default one name", () => {
    /** @scenario "Scenario defaults win over agent defaults" */
    it("reads the scenario's default", async () => {
      const resolved = await resolveRunParameters({
        scenarios: [scenario({ parameters: [{ name: "model", defaultValue: "gpt-5" }] })],
        targetDefinitions: [{ name: "model", defaultValue: "gpt-5-mini" }],
      });

      expect(resolved.get("scen_1")?.parameters).toEqual({ model: "gpt-5" });
    });
  });
});
