/**
 * @vitest-environment jsdom
 * The studio evaluator panel opens and saves an old PII check with the switches its checks run
 * with, so saving it never turns Aadhaar detection off.
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { Evaluator } from "@langwatch/workflow-contract";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import type { Node } from "@xyflow/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

/** The entities a PII check saved before the br_cpf switch carried: Aadhaar off by that default. */
const OLD_SAVED_ENTITIES = { email_address: true, in_aadhaar: false, in_pan: false };

const { mockMutate, footerHolder } = vi.hoisted(() => ({
  mockMutate: vi.fn(),
  footerHolder: { content: null as ReactNode },
}));

vi.mock("@langwatch/evaluator-client", () => ({
  evaluatorClient: {
    evaluators: {
      getById: {
        useQuery: () => ({
          data: {
            id: "evaluator-1",
            name: "Old PII check",
            type: "evaluator",
            updatedAt: 1,
            config: {
              evaluatorType: "presidio/pii_detection",
              settings: { entities: OLD_SAVED_ENTITIES, min_threshold: 0.5 },
            },
          },
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
      update: { useMutation: () => ({ mutate: mockMutate, isPending: false }) },
    },
  },
}));
vi.mock("../../../../../behavior/studio-host/use-organization-team-project.ts", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "proj-1", slug: "proj-1" } }),
}));
vi.mock("../../../../../behavior/use-workflow-store.ts", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useWorkflowStore: (selector: (state: unknown) => unknown) =>
    selector({
      setNode: vi.fn(),
      setEdges: vi.fn(),
      deselectAllNodes: vi.fn(),
      getWorkflow: () => ({ nodes: [], edges: [] }),
    }),
}));
vi.mock("../../../../elements/studio-drawer-footer.tsx", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRegisterDrawerFooter: (content: ReactNode) => {
    footerHolder.content = content;
  },
}));
vi.mock("@xyflow/react", () => ({ useUpdateNodeInternals: () => vi.fn() }));
vi.mock("../../../../../behavior/lent-evaluator.tsx", () => ({
  EvaluatorSettingsForm: () => null,
  StudioEvaluatorEditor: ({
    initialValues,
  }: {
    initialValues: { settings: { entities?: Record<string, boolean> } };
  }) => <pre data-testid="editor-entities">{JSON.stringify(initialValues.settings.entities)}</pre>,
}));

const { EvaluatorPropertiesPanel } = await import("../evaluator-properties-panel.tsx");

function evaluatorNode(localSettings?: Record<string, unknown>): Node<Evaluator> {
  return {
    id: "node-1",
    type: "evaluator",
    position: { x: 0, y: 0 },
    data: {
      cls: "Evaluator",
      name: "Old PII check",
      evaluator: "evaluators/evaluator-1",
      inputs: [],
      outputs: [],
      ...(localSettings && { localConfig: { name: "Old PII check", settings: localSettings } }),
    },
  };
}

function shownEntities(): Record<string, boolean> {
  return JSON.parse(screen.getByTestId("editor-entities").textContent ?? "{}");
}

describe("EvaluatorPropertiesPanel", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    footerHolder.content = null;
  });

  describe("when a PII evaluator saved before the CPF switch is opened", () => {
    /** @scenario "The workflow studio opens a check saved before the CPF switch as it runs" */
    it("hands the editor Aadhaar, CPF and the national IDs on, and saves them on", () => {
      renderWithDesignSystem(<EvaluatorPropertiesPanel node={evaluatorNode()} />);

      expect(shownEntities()).toMatchObject({
        in_aadhaar: true,
        br_cpf: true,
        es_nif: true,
        in_pan: false,
      });

      fireEvent.click(
        renderWithDesignSystem(footerHolder.content).getByTestId("evaluator-save-button"),
      );

      const saved = mockMutate.mock.calls.at(-1)?.[0] as {
        config: { settings: { entities: Record<string, boolean> } };
      };
      expect(saved.config.settings.entities).toMatchObject({ in_aadhaar: true, br_cpf: true });
    });
  });

  describe("when the node holds an unsaved draft from before the CPF switch", () => {
    /** @scenario "The workflow studio opens a check saved before the CPF switch as it runs" */
    it("hands the editor the draft with Aadhaar and CPF on", () => {
      renderWithDesignSystem(
        <EvaluatorPropertiesPanel node={evaluatorNode({ entities: OLD_SAVED_ENTITIES })} />,
      );

      expect(shownEntities()).toMatchObject({ in_aadhaar: true, br_cpf: true, in_pan: false });
    });
  });
});
