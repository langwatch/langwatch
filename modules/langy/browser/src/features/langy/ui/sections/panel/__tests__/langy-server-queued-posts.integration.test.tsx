/**
 * Members' posts queued on the server show at the end of the thread, marked Queued, under the
 * name of the member who posted each.
 * @vitest-environment jsdom
 * @see modules/langy/specs/langy-post-as-member.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { LangyServerQueuedPosts } from "../langy-server-queued-posts.tsx";

const members = [
  { userId: "user-sam", name: "Sam", image: null },
  { userId: "user-ada", name: "Ada", image: null },
];

afterEach(cleanup);

describe("given a team conversation with a post queued on the server", () => {
  /** @scenario "A queued post shows as Queued under its author in the thread" */
  it("shows the post marked Queued, naming the member who posted it", () => {
    render(
      <DesignSystemProvider forcedTheme="light">
        <LangyServerQueuedPosts
          members={members}
          posts={[
            {
              turnId: "turn-1",
              authorUserId: "user-sam",
              parts: [{ type: "text", text: "Fix the broken graph" }],
            },
          ]}
        />
      </DesignSystemProvider>,
    );

    expect(screen.getByText("Sam · Queued")).toBeTruthy();
    expect(screen.getByText("Fix the broken graph")).toBeTruthy();
  });

  it("shows nothing while the scrubber shows the past", () => {
    render(
      <DesignSystemProvider forcedTheme="light">
        <LangyServerQueuedPosts
          live={false}
          members={members}
          posts={[{ turnId: "turn-1", authorUserId: "user-sam", parts: [] }]}
        />
      </DesignSystemProvider>,
    );

    expect(screen.queryByTestId("langy-server-queued-post")).toBeNull();
  });
});
