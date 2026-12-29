# ModelRoute Design System

## Direction

ModelRoute is a precise control plane printed on warm paper: calm, clear, high-contrast, and operational. The interface uses warm neutral surfaces, generous whitespace, hairline borders, restrained elevation, and vermilion for what is active. It should feel like trusted infrastructure software, not a generic AI dashboard.

The signature element is the **routing receipt**: a paper slip with a torn lower edge that states which model answered, on what evidence, and which checks passed. It appears in the playground and on the landing page. Keep everything around it quiet, and do not use the torn edge for anything else.

## Foundations

Values live in `src/app/globals.css`: light on `:root`, dark on `[data-theme="dark"]`. Components use the Tailwind names (`bg-surface`, `text-ink-muted`, `border-line`), never raw hex.

- Canvas `#F6F4EF`, surface `#FFFFFF`, sunken `#EFEBE4`.
- Ink `#16130F`, muted `#5E5A52`, faint `#6F6A60`. All three pass AA on every surface, so faint ink is safe for small text.
- Accent: vermilion `#FF4A1C` for marks, focus rings and the active state. It is too light for text, so use `signal-ink` for text and `signal-fill` for filled buttons.
- Provider hues: Groq `#2F54EB`, Gemini `#0E9F8E`, OpenRouter `#7C3AED`, Cloudflare `#B7791F`, NVIDIA `#4D8A10`, OVHcloud `#C7327A`, each with a lighter dark-theme step. Several are hard to tell apart with a colour vision deficiency, so a provider dot always sits beside a name and never carries meaning alone. Do not use these hues as chart series.
- Status: success, warning and danger, each with a soft tint. Always paired with words or an icon.
- Radius 8, 12, 16 and 24px. Spacing on a 4px grid.
- Elevation: rest, raised and floating, warm-tinted.

## Type

Bricolage Grotesque for headings and display. Geist for interface and body text. Geist Mono only for code, IDs, and numbers in columns. Sizes in the dashboard are 12, 13, 14, 16, 20 and 28px. Public pages add 15 and 18px body text and display sizes from 40 to 68px. Sentence case everywhere.

## Words

Say what a thing does in plain language: "Best answer", "Save quota", "Answered by a backup". Button labels name the action and keep that name in the confirmation. Errors say what happened and what to do next. Example numbers are labelled as examples.

## Layout

The sidebar is 264px on desktop and a sheet below 1024px. Dashboard content is capped at 1360px and public pages at 1200px. Page padding is 32, 24 and 16px. Wide tables scroll inside their own card, so the page never scrolls sideways.

## Motion

Transform and opacity only, 120 to 420ms, with `cubic-bezier(0.2, 0, 0, 1)` or the emphasised `cubic-bezier(0.16, 1, 0.3, 1)`. A receipt rises 8px as it prints, bars grow once, sheets slide 24px, and streaming text has a blinking caret. All of it stops under reduced motion.

Snow falls behind every page, slower than the limits above because it is scenery. It stays under the content, never over text or cards, and uses `--snow` for its colour. It settles as a cap on the top edge of cards (`snow-top`), a low bank at their foot (`snow-foot`) and a drift where the page ends, all white, with `--snow-edge` outlining them on light paper. The pointer and trackpad swipes push the flakes along, and the pointer brushes settled snow away; it grows back after a few seconds. A card with snow must not clip its overflow; clip an element inside it instead. The snowflake button next to the theme button (in the footer of public pages on phones) turns it off and the choice is remembered.

## Charts

Charts are plain HTML in the page's own components. One hue (`--chart`) for amounts, danger for failures, and one hue from light to strong (`--scale`) for pass rates. Cells and bars show their value on hover, and every chart has its numbers as text or a table.

## Shared primitives

`src/components/design-system` holds Button, IconButton, CopyButton, SegmentedControl, Switch, Field, Card, Stat, Chip, Meter, Notice, EmptyState, LoadError, Page, Sheet, ConfirmButton and the rest. Dialogs and tooltips are built on Base UI. Use `buttonClass` from `button-class.ts` for links that look like buttons, including in server components.

## Product surfaces

- **Public:** landing page (`/`) and observatory (`/observatory`).
- **Dashboard:** Playground, Models, Night Shift, Requests, Analytics, Routing policy, API keys. `Alt` or `⌥` with 1 to 7 opens them in that order. There is no sign-in. Visitors to a hosted copy do not get Requests or API keys, and controls they cannot use are left out rather than disabled.

Every view has real loading, empty, error and narrow-screen states. Data that comes from nowhere is never shown.

## Accessibility

Semantic controls, keyboard access to everything, visible 2px focus rings, WCAG AA contrast in both themes, live regions for results, and a skip link. The theme follows the system until someone picks one.
