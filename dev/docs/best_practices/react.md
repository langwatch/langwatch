# React

`apps/ui` is a Vite single-page app routed with `react-router`, not Next.js —
there is no `src/pages/` file-based routing, and no server components.

## Page vs Component Separation

- **Screens**: a module's routable page content lives in its own browser
  package (`modules/<name>/browser`), as `ui/sections/` components that the
  module declares with `defineBrowserModule`. A screen renders UI; it does not
  know its own URL, guard, or chrome.
- **Routes and chrome**: `apps/ui` (`src/{main.tsx, shell/, styles/}`) owns
  routing, permission guards and chrome, built from the modules' declarations.
  A screen names the grant it `requires` and the release `flags` it sits behind;
  the shell wraps it, so a module never imports the router or hand-rolls a guard.
- **Components**: reusable UI belongs in the design system
  (`@langwatch/design-system`) or beside the screen that owns it, in that
  browser package's `ui/` folders. Nothing is shared between browser packages
  except through the design system, a contract, or a `<name>-client` package.

## Memoisation

The React Compiler (Oxc's Rust implementation, enabled in
`apps/ui/vite.config.ts`) memoises components and hooks automatically. Don't
write `useMemo`, `useCallback` or `React.memo`, and remove them from code you
touch. The dev server logs each component the compiler skipped and why (a ref
read during render, a suppressed `react-hooks` rule); fix the cause instead of
memoising by hand.

One exception: the compiler skips a component that calls `useReactTable`, so nothing
in it is memoised. Keep the table's `data` and `columns` the same between renders
there with `useMemo`, or name an empty fallback as a module constant. A new `data`
array resets the table and the reset renders it again, without end
(`langwatch/table-data-is-stable`).

## File Organization

A browser package layers `model/` (pure) → `behavior/` (hooks, API bindings,
stores) → `ui/elements|blocks|sections` (ARCHITECTURE.md §3.4).

- `behavior/` for hooks
- `ui/elements/` and `ui/blocks/` for components (they never fetch)
- `ui/sections/` for a module's screens and the sections they compose
- `apps/ui/src/shell/` for the app's routing and chrome

## Hooks

- **Never return JSX from hooks.** Hooks manage state and logic; components render UI. A hook that returns JSX couples rendering to logic, hides the component tree, and makes both harder to test. Instead, return state/callbacks and let the consumer render the dialog/component explicitly.
- Use `.ts` for hooks, `.tsx` for components. If a hook file needs `.tsx`, that's a smell — the JSX should be in the consumer.

## Page headings

- **Page titles use `<PageLayout.Heading>` with no size.** Every page, account pages included, draws the same title size (Alex 2026-10-09, reversing the 2026-10-02 large account title). A page never sets a heading size, never a `fontSize`, and never hand-rolls a title with `<Text fontSize="lg">`. `PageLayout.Heading` omits `size` and `fontSize` at the type level, so the typechecker rejects an override.
- A reusable component that renders its own title (for example the dataset editor) uses the Chakra `<Heading>` component at its default size, not a sized `<Text>`.
- `size` on a raw Chakra `<Heading>` is fine for _sub_-headings: drawer and dialog titles, card and section labels. The rule above is specifically about top-level page titles, not every heading on the page.
