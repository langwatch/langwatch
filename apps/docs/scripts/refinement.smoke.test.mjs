import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { it } from "node:test";
import { parseArgs } from "node:util";

import { copyAndRead, withPreviewBrowser } from "./browser-fixture.mjs";

const { values } = parseArgs({
  options: { "out-dir": { type: "string" }, screenshots: { type: "string" } },
});
const outDir = path.resolve(values["out-dir"] ?? "dist");
const screenshots = path.resolve(
  values.screenshots ?? process.env.TMPDIR ?? "node_modules/.cache/docs-ui-shots",
);
await mkdir(screenshots, { recursive: true });

/** @scenario "Open search only on explicit activation" */
await it("keeps focus on Search until activation and synchronizes destination metadata", async () => {
  await withPreviewBrowser({
    outDir,
    run: async ({ browser, base }) => {
      const page = await browser.newPage({
        reducedMotion: "reduce",
        permissions: ["clipboard-read", "clipboard-write"],
      });
      try {
        await page.goto(base + "introduction");
        const search = page.locator("[data-docs-search]:visible").first();
        await search.focus();
        assert.equal(await page.getByRole("searchbox").count(), 0);
        assert.equal(await search.evaluate((node) => node === document.activeElement), true);
        await page.keyboard.press("Control+k");
        await page.getByRole("searchbox").waitFor();
        await page.keyboard.press("Escape");
        await page.locator('#content a[href="/integration/quick-start"]').first().click();
        await page.waitForURL("**/integration/quick-start");
        const url = "https://langwatch.ai/docs/integration/quick-start";
        assert.equal(await page.locator('link[rel="canonical"]').getAttribute("href"), url);
        assert.equal(await page.locator('meta[property="og:url"]').getAttribute("content"), url);
        assert.equal(
          await page.locator('link[rel="alternate"][type="text/markdown"]').getAttribute("href"),
          "/integration/quick-start.md",
        );
        const metadata = JSON.parse(
          await page.locator("script[data-docs-metadata]").first().textContent(),
        );
        assert.equal(metadata.url, url);
        await page.goto(base + "ai-governance/ingestion-sources");
        await page.keyboard.press("Control+k");
        await page.getByRole("searchbox").waitFor();
        await page.locator("#docs-search-results button").filter({ hasText: "Copy page" }).click();
        await page.getByText("Page copied", { exact: true }).waitFor();
        assert.equal(
          await page.evaluate(() => navigator.clipboard.readText()),
          await readFile(path.join(outDir, "ai-governance/ingestion-sources/index.md"), "utf8"),
        );
      } finally {
        await page.close();
      }
    },
  });
});

/** @scenario "Discover page exports and crawlable documentation" */
await it("serves identical page exports and discovery metadata", async () => {
  await withPreviewBrowser({
    outDir,
    run: async ({ browser, base }) => {
      const context = await browser.newContext();
      try {
        for (const slug of ["index", "coding-agents/overview", "api-reference/traces/get-trace"]) {
          const markdown = await readFile(path.join(outDir, `${slug}.md`), "utf8");
          for (const extension of ["md", "claude", "agent"]) {
            const response = await context.request.get(`${base}${slug}.${extension}`);
            assert.equal(response.status(), 200);
            assert.match(response.headers()["content-type"], /text\/markdown/);
            assert.equal(await response.text(), markdown);
          }
        }
        for (const name of ["robots.txt", "humans.txt", "agents.txt", "sitemap.xml", "llms.txt"]) {
          assert.equal((await context.request.get(base + name)).status(), 200, name);
        }
      } finally {
        await context.close();
      }
    },
  });
});

/** @scenario "Copy a supported coding-agent command where tracing is the subject" */
await it("copies supported agent commands on Observability and Coding Agents pages", async () => {
  await withPreviewBrowser({
    outDir,
    run: async ({ browser, base }) => {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 1000 },
        reducedMotion: "reduce",
        permissions: ["clipboard-read", "clipboard-write"],
      });
      try {
        const page = await context.newPage();
        for (const slug of ["integration/quick-start", "coding-agents/overview"]) {
          await page.goto(base + slug);
          const launcher = page.locator(".docs-layout .docs-agent-launcher");
          for (const agent of ["claude", "codex", "copilot", "gemini", "opencode"]) {
            await launcher.getByLabel("Coding agent").selectOption(agent);
            assert.equal(
              await copyAndRead(page, launcher.getByRole("button")),
              `npx langwatch ${agent}`,
            );
          }
          const report = page.getByRole("link", { name: "Report a problem" });
          const issue = new URL(await report.getAttribute("href"));
          assert.match(issue.searchParams.get("body"), new RegExp(slug));
        }
      } finally {
        await context.close();
      }
    },
  });
});

/** @scenario "Copy a page with the keyboard" */
await it("copies Markdown with Alt Shift C and leaves editable controls alone", async () => {
  await withPreviewBrowser({
    outDir,
    run: async ({ browser, base }) => {
      const context = await browser.newContext({
        permissions: ["clipboard-read", "clipboard-write"],
        reducedMotion: "reduce",
      });
      try {
        const page = await context.newPage();
        await page.goto(base + "coding-agents/overview");
        // The shortcut's listener ships in the toc island: wait until it has loaded,
        // not just started.
        await page.waitForFunction(() =>
          Boolean(document.querySelector("script[data-island=toc][data-loaded]")),
        );
        const markdown = await readFile(path.join(outDir, "coding-agents/overview.md"), "utf8");
        const pageCopy = page.locator("[data-docs-page-copy]").first();
        assert.equal(
          await copyAndRead(page, pageCopy, () => page.keyboard.press("Alt+Shift+c")),
          markdown,
        );
        await page.locator(".docs-layout .docs-agent-launcher select").focus();
        await page.evaluate(() => navigator.clipboard.writeText("keep me"));
        await page.keyboard.press("Alt+Shift+c");
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "keep me");
      } finally {
        await context.close();
      }
    },
  });
});

/** @scenario "Reveal an overflowing tab without moving the document" */
await it("reveals the final setup tab horizontally while preserving vertical scroll", async () => {
  await withPreviewBrowser({
    outDir,
    run: async ({ browser, base }) => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        reducedMotion: "reduce",
      });
      try {
        const page = await context.newPage();
        await page.goto(base + "coding-agents/overview");
        // Keys reach the tabs only once their island has run; it loads at the first idle moment.
        await page
          .locator('script[data-island="tabs"][data-loaded]')
          .waitFor({ state: "attached" });
        const tabs = page.locator('#content [role="tablist"]').first();
        await tabs.scrollIntoViewIfNeeded();
        await tabs.getByRole("tab").first().focus();
        const top = await page.evaluate(() => scrollY);
        await page.keyboard.press("End");
        const last = tabs.getByRole("tab").last();
        assert.equal(await last.getAttribute("aria-selected"), "true");
        const bounds = await tabs.boundingBox();
        const item = await last.boundingBox();
        assert.ok(item.x >= bounds.x - 1 && item.x + item.width <= bounds.x + bounds.width + 1);
        assert.equal(await page.evaluate(() => scrollY), top);
        await tabs.getByRole("tab", { name: "Codex", exact: true }).click();
        assert.match(
          await page.locator('#content [role="tabpanel"]:not([hidden])').first().textContent(),
          /npx langwatch codex/,
        );
      } finally {
        await context.close();
      }
    },
  });
});

const FACETS = "api-reference/traces/discover-what-the-trace-filter-fields-hold";

/** @scenario "Show tab number keys without moving the tabs" */
await it("shows each tab's number key in its corner without moving any tab", async () => {
  await withPreviewBrowser({
    outDir,
    run: async ({ browser, base }) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      try {
        const page = await context.newPage();
        await page.goto(base + FACETS);
        const tabs = page.locator('[data-docs-preference="api-language"] [role="tab"]');
        const boxes = () =>
          tabs.evaluateAll((all) => all.map((tab) => tab.getBoundingClientRect().toJSON()));
        const before = await boxes();
        assert.ok(before.length >= 2);
        await tabs.first().hover();
        await page.waitForTimeout(250);
        assert.deepEqual(await boxes(), before);
        const hints = await tabs.evaluateAll((all) =>
          all.map((tab) => {
            const hint = getComputedStyle(tab, "::after");
            return { content: hint.content, position: hint.position };
          }),
        );
        for (const hint of hints.slice(0, 9)) {
          assert.equal(hint.content, "counter(docs-tab)");
          assert.equal(hint.position, "absolute");
        }
      } finally {
        await context.close();
      }
    },
  });
});

/** @scenario "Keep the response example panel brief" */
await it("captions each response example briefly and keeps the full description in the reference", async () => {
  await withPreviewBrowser({
    outDir,
    run: async ({ browser, base }) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      try {
        const page = await context.newPage();
        await page.goto(base + FACETS);
        const panel = page.locator("[data-response-status]:not([hidden])");
        for (const status of ["200", "400"]) {
          await page.getByRole("tab", { name: status, exact: true }).click();
          // The tabs island loads on the first click and replays it once it arrives.
          await page.locator(`[data-response-status="${status}"]:not([hidden])`).waitFor();
          assert.equal(await panel.getAttribute("data-response-status"), status);
          const caption = await panel.evaluate((node) => {
            const [description, meta] = node.querySelectorAll(":scope > div > p");
            return {
              lines: description
                ? Math.round(
                    description.getBoundingClientRect().height /
                      parseFloat(getComputedStyle(description).lineHeight),
                  )
                : 0,
              full: description?.getAttribute("title") ?? "",
              meta: meta?.textContent ?? description?.textContent ?? "",
            };
          });
          assert.ok(caption.lines <= 2, `${status} caption has ${caption.lines} lines`);
          assert.match(caption.meta, /application\/json · (Example|Generated from schema)/);
          if (caption.full) {
            const words = caption.full.slice(0, 40);
            const inReference = await page.evaluate((text) => {
              const page = document.body.cloneNode(true);
              for (const panel of page.querySelectorAll("[data-response-status]")) panel.remove();
              return page.textContent.replace(/\s+/g, " ").includes(text);
            }, words);
            assert.ok(inReference, `${status} description is in the reference`);
          }
        }
      } finally {
        await context.close();
      }
    },
  });
});

/** @scenario "Open a nested disclosure in the browser" */
await it("names a disclosure's next action and hangs its children from a left rule, in the API reference and in authored pages", async () => {
  await withPreviewBrowser({
    outDir,
    run: async ({ browser, base }) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      try {
        const page = await context.newPage();
        for (const slug of [FACETS, "integration/python/reference"]) {
          await page.goto(base + slug);
          const trigger = await page
            .locator('.docs-expandable [data-part="item-trigger"]:not([data-state="open"])')
            .first()
            .elementHandle();
          await trigger.scrollIntoViewIfNeeded();
          assert.match(await trigger.innerText(), /^Show /);
          await trigger.click();
          await page.waitForFunction((node) => node.dataset.state === "open", trigger);
          const open = await trigger.evaluate((node) => {
            const content = node
              .closest('[data-part="item"]')
              .querySelector('[data-part="item-content"] > *');
            return {
              label: node.innerText.trim(),
              rule: content ? parseFloat(getComputedStyle(content).borderInlineStartWidth) : 0,
            };
          });
          assert.match(open.label, /^Hide /);
          assert.ok(open.rule >= 1, `${slug}: the open disclosure has a ${open.rule}px left rule`);
        }
      } finally {
        await context.close();
      }
    },
  });
});

/** @scenario "Show product imagery and the footer cleanly in either theme at any width" */
await it("renders responsive product imagery and a solid footer across themes and screen sizes", async () => {
  await withPreviewBrowser({
    outDir,
    run: async ({ browser, base }) => {
      for (const mode of ["light", "dark"])
        for (const width of [390, 1440]) {
          const context = await browser.newContext({
            viewport: { width, height: 1000 },
            colorScheme: mode,
            reducedMotion: "reduce",
          });
          try {
            const page = await context.newPage();
            const errors = [];
            page.on("pageerror", (error) => errors.push(error.message));
            await page.goto(base + "coding-agents/overview", { waitUntil: "networkidle" });
            await page.evaluate(() => document.fonts.ready);
            const image = page.locator(".docs-product-shot");
            assert.ok(await image.evaluate((node) => node.complete && node.naturalWidth > 0));
            assert.match(await image.evaluate((node) => node.currentSrc), /\.webp$/);
            assert.equal(
              await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
              false,
            );
            await page.screenshot({ path: path.join(screenshots, `coding-${width}-${mode}.png`) });
            await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
            const bottom = await page.evaluate(() => {
              const footer = document.querySelector(".docs-site-footer");
              return {
                edge: footer.getBoundingClientRect().bottom,
                paper: getComputedStyle(footer).backgroundColor,
                body: getComputedStyle(document.body).backgroundColor,
                overscroll: getComputedStyle(document.body).overscrollBehaviorY,
              };
            });
            assert.ok(Math.abs(bottom.edge - 1000) < 2);
            assert.equal(bottom.paper, bottom.body);
            assert.equal(bottom.overscroll, "none");
            await page.screenshot({ path: path.join(screenshots, `footer-${width}-${mode}.png`) });
            assert.deepEqual(errors, []);
          } finally {
            await context.close();
          }
        }
    },
  });
});

/** @scenario "Choose a page action from a compact menu" */
await it("shows each page action on an icon chip with the copy shortcut", async () => {
  await withPreviewBrowser({
    outDir,
    run: async ({ browser, base }) => {
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        await page.goto(base + "integration/quick-start");
        await page.getByRole("button", { name: "More page actions" }).click();
        const menu = page.getByRole("menu", { name: "Page actions" });
        await menu.waitFor();
        const items = menu.getByRole("menuitem");
        const count = await items.count();
        assert.ok(count > 2);
        assert.equal(await menu.locator("[role=menuitem] > .docs-menu-icon").count(), count);
        const shortcut = menu.locator(".docs-menu-shortcut");
        assert.equal(await shortcut.textContent(), "Alt+Shift+C");
        assert.ok(await shortcut.isVisible());
      } finally {
        await context.close();
      }
    },
  });
});

/** @scenario "Trace the way to the current page through the navigation tree" */
await it("colours every group above the current page, and no other", async () => {
  await withPreviewBrowser({
    outDir,
    run: async ({ browser, base }) => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      try {
        await page.goto(base + "integration/python/tutorials/capturing-mapping-input-output");
        const tree = page.locator('.docs-left-rail nav[aria-label="Page navigation"]');
        const current = tree.locator('[aria-current="page"]');
        const accent = await current.evaluate((node) => getComputedStyle(node).color);
        const groups = await tree.evaluate((root) =>
          [...root.querySelectorAll("li:has(> [data-docs-panel]) > a")].map((link) => ({
            title: link.textContent.trim(),
            holds: Boolean(
              link.parentElement.querySelector('[data-docs-panel] [aria-current="page"]'),
            ),
            color: getComputedStyle(link).color,
          })),
        );
        const trail = groups.filter((group) => group.holds);
        assert.ok(trail.length >= 2, `expected nested groups, got ${JSON.stringify(trail)}`);
        for (const group of trail) assert.equal(group.color, accent, group.title);
        for (const group of groups.filter((entry) => !entry.holds))
          assert.notEqual(group.color, accent, group.title);
      } finally {
        await page.close();
      }
    },
  });
});

/** @scenario "Keep the agent launcher to the pages about tracing" */
await it("shows the launcher only on tracing pages, and its wheel stays put", async () => {
  await withPreviewBrowser({
    outDir,
    run: async ({ browser, base }) => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      try {
        for (const slug of [
          "introduction",
          "api-reference/traces/get-trace",
          "api-reference/coding-agents/overview",
          "self-hosting/overview",
        ]) {
          const response = await page.goto(base + slug);
          assert.equal(response?.status(), 200, `${slug} must be a real page`);
          assert.equal(await page.locator(".docs-left-rail .docs-agent-launcher").count(), 0, slug);
        }
        await page.goto(base + "integration/quick-start");
        const launcher = page.locator(".docs-left-rail .docs-agent-launcher");
        assert.equal(await launcher.count(), 1);
        await page.waitForFunction(() => document.querySelector(".docs-agent-pick[data-reel]"));
        const centre = () =>
          launcher.locator('.docs-agent-name[data-distance="0"]').getAttribute("data-agent");
        const first = await centre();
        assert.ok((await launcher.locator(".docs-agent-name").count()) > 1);
        await page.waitForTimeout(4000);
        assert.equal(await centre(), first);
      } finally {
        await page.close();
      }
    },
  });
});

/** @scenario "Keep the page list in view down to the footer" */
await it("keeps the page list pinned beside the footer at the bottom of a page", async () => {
  await withPreviewBrowser({
    outDir,
    run: async ({ browser, base }) => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      try {
        await page.goto(base + "introduction");
        /* Images and fonts arriving after a scroll can grow the page and push the footer back
           out of view, so scroll again on each frame until it is on screen. */
        await page.waitForFunction(() => {
          scrollTo({ top: document.body.scrollHeight, behavior: "instant" });
          const footer = document.querySelector("footer.docs-site-footer");
          return Boolean(footer && footer.getBoundingClientRect().top < innerHeight);
        });
        const footer = await page.locator("footer.docs-site-footer").boundingBox();
        const rail = await page.locator(".docs-left-rail").boundingBox();
        assert.ok(footer.y < 900, "the footer is in view");
        assert.ok(footer.x >= rail.x + rail.width, "the footer starts after the sidebar");
        assert.ok(rail.y >= 0 && rail.y + rail.height > footer.y, "the page list is still pinned");
      } finally {
        await page.close();
      }
    },
  });
});
