/**
 * @vitest-environment jsdom
 * The owner's notice that the project's own old key was refused: what it says, its way to a
 * personal key, and closing it for good.
 * @see modules/project/specs/legacy-key-refusal-notice.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const server = {
  due: new Set(["project-ada", "project-ben"]),
  closed: [] as string[],
  cached: [] as unknown[],
};

vi.mock("../../../behavior/home-api.ts", async () => {
  const { useState } = await import("react");
  return {
    homeApi: {
      useUtils: () => ({
        project: {
          legacyKeyNotice: {
            setData: (input: unknown, data: unknown) => void server.cached.push([input, data]),
          },
        },
      }),
      project: {
        legacyKeyNotice: {
          useQuery: ({ projectId }: { projectId: string }) => ({
            data: { due: server.due.has(projectId) },
          }),
        },
        closeLegacyKeyNotice: {
          useMutation: (options: {
            onSuccess: (data: unknown, variables: { projectId: string }) => void;
          }) => {
            const [variables, setVariables] = useState<{ projectId: string } | undefined>();
            return {
              isPending: false,
              isSuccess: variables !== undefined,
              variables,
              mutate: (input: { projectId: string }) => {
                server.closed.push(input.projectId);
                setVariables(input);
                options.onSuccess({ closed: true }, input);
              },
            };
          },
        },
      },
    },
  };
});

import { LegacyKeyRefusalNotice } from "../legacy-key-refusal-notice.tsx";

function notice(projectId: string, onCreateKey = () => {}) {
  return (
    <DesignSystemProvider>
      <LegacyKeyRefusalNotice projectId={projectId} onCreateKey={onCreateKey} />
    </DesignSystemProvider>
  );
}

function draw(onCreateKey = () => {}) {
  return render(notice("project-ada", onCreateKey));
}

afterEach(() => {
  cleanup();
  server.due = new Set(["project-ada", "project-ben"]);
  server.closed = [];
  server.cached = [];
});

describe("given Ada is shown the notice", () => {
  /** @scenario "The notice says what stopped working and how to replace the key" */
  it("says what the key cannot send, offers a personal key, and is gone once closed", () => {
    const onCreateKey = vi.fn();
    draw(onCreateKey);

    const notice = screen.getByTestId("legacy-key-refusal-notice");
    expect(notice.textContent).toContain(
      "Anything else sent with it, such as scenario runs, experiments and prompts, is refused.",
    );
    // It says what the key cannot do, never that anything was lost: the refusal may be a listing.
    expect(notice.textContent).not.toContain("were refused");
    expect(notice.textContent).not.toContain("not in LangWatch");

    fireEvent.click(screen.getByRole("button", { name: "Create a personal key" }));
    expect(onCreateKey).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: /close|dismiss/i }));
    expect(server.closed).toEqual(["project-ada"]);
    expect(screen.queryByTestId("legacy-key-refusal-notice")).toBeNull();
  });
});

describe("given Ada closed one project's notice and the page moves to another project", () => {
  it("still shows the other project's notice", () => {
    const view = draw();
    fireEvent.click(screen.getByRole("button", { name: /close|dismiss/i }));
    expect(screen.queryByTestId("legacy-key-refusal-notice")).toBeNull();

    view.rerender(notice("project-ben"));
    expect(screen.getByTestId("legacy-key-refusal-notice")).toBeTruthy();
    expect(server.cached).toEqual([[{ projectId: "project-ada" }, { due: false }]]);
  });
});

describe("given the server does not answer due", () => {
  it("draws nothing", () => {
    server.due = new Set();
    draw();

    expect(screen.queryByTestId("legacy-key-refusal-notice")).toBeNull();
  });
});
