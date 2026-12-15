# Design system and styling

Owner area: **Design system** (`src/design-system/*`, `scripts/build-tokens.mjs`). Everyone uses it.

The PBJ Design System lives as a Claude artifact ("PBJ Design System", https://claude.ai/artifact/HpZfMPzFQjMByRvhuKgezp). `src/design-system/` is a port of it: `tokens.json` copied from the artifact, `components.jsx`/`components.css` ported from its bundle. When the two disagree, the artifact is the reference for brand decisions; this repo is the reference for code.

**Palette: "Crust & Jam"** (December 2026, from `pbjSamplePalette.pdf`). Four 11-step scales pulled from the sandwich: **jelly** (accent), **jello** (highlight), **crust** (depth) and **crumb** (neutrals). The old sky-blue palette is gone; the token *names* (`sky`, `cloud`, `butter`…) were kept so no page had to change, but they now map to the new colours:

| Token | Light | Dark | Palette role |
| --- | --- | --- | --- |
| `sky` | #fffbf7 | #16100b | bg |
| `surface` | #fbead8 | #2f251c | surface-alt (crumb-100) |
| `cloud` | #ffffff | #221a13 | surface |
| `ink` / `ink-muted` | crumb-950 / crumb-800 | crumb-50 / crumb-300 | text |
| `jelly` / `on-jelly` / `jelly-text` | jelly-700 / white / jelly-800 | jelly-400 / jelly-950 / jelly-300 | accent |
| `butter` / `on-butter` / `butter-text` | jello-300 / crumb-950 / jello-800 | jello-300 / crumb-950 / jello-300 | highlight |
| `inverse` / `on-inverse` | crust-800 / white | crust-300 / crust-950 | deep (finale panel, emphasis cards, current day) |
| `footer` / `on-footer` | crust-800 / white | crumb-950 / crumb-50 | footer and the crust layer above it (stays dark in dark mode) |
| `line` / `line-strong` | crumb-200 / crumb-600 | #3d3127 / crumb-500 | border |

`gain` stays a muted blue for positive statuses (paid, open). Price rises on the Exchange use `rise` (green, light #14552d / dark #7fd49b, AAA on every surface), always alongside a + sign or an upward line, so up and down never rely on colour alone. The raw scales are also available as `--jelly-50` … `--crumb-950`; prefer the themed tokens. Never put white text on jello: use `--on-butter`.

## Tokens

- Source: `src/design-system/tokens.json`. Generated: `tokens.css` (by `npm run tokens`, which `dev`/`build` run first). **Never edit `tokens.css`.**
- Colours (each has light and dark values): `sky` (page background), `surface`, `cloud` (cards), `line`, `line-strong`, `ink`, `ink-muted`, `jelly` (accent, primary buttons), `on-jelly`, `jelly-text` (jelly for text), `jelly-soft`, `butter` (jello), `on-butter`, `butter-soft`, `butter-text`, `gain`, `gain-soft`, `rise`, `rise-soft` (green: prices going up on the Exchange only, always with a + sign or an upward line), `inverse` (crust), `on-inverse`, `on-inverse-accent`, `focus`, plus the raw scales `jelly-*`, `Jello-*`, `crust-*`, `crumb-*`.
- Also spacing (`--space-1, -2, -3, -4, -6, -8, -12, -16, -24` only: there is no `--space-5` or `--space-10`), radius (`--radius-sm/md/lg/pill`), shadow (`--shadow-cloud`), fonts (`--font-display` Archivo, `--font-sans` Instrument Sans). Archivo is set wide with `font-variation-settings: "wdth" 118` on `body` (125 on the hero title, letters and 404); use `font-variation-settings`, not `font-stretch`, because the `font` shorthand resets the latter.
- Use as `var(--name)`. Every text pairing in the palette meets WCAG AAA; `jelly-text` is safe at any size.
- Labels and eyebrows are sentence case (no `text-transform: uppercase`), 15px bold, `jelly-text`. Use the `.eyebrow` class.

## Theme

`<html data-theme="light|dark">` is set before paint from the OS preference (script in `src/app/layout.jsx`). `tokens.css` defines both themes. Don't use `@media (prefers-color-scheme)` for colours in new CSS; just use tokens.

## Components (`src/design-system/components.jsx`, `'use client'`)

| Component | Key props | Notes |
| --- | --- | --- |
| `Button` | `variant` primary/secondary/ghost, `size` md/lg, `href` (renders `<a>`), rest → element | Primary = jelly; hover darkens |
| `Badge` | `tone` soft/jelly/jello/cloud/butter/gain | Small sentence-case pill; `jello` is the highlight badge |
| `NavBar` | `links`, `cta {label, href}`, `actions` (node after CTA), `homeHref`, `logo {src, alt}` | Collapses to Menu below 760px |
| `Footer` | `logos`, `note`, `columns [{title, links}]` | |
| `JellyDrip` | `height`, `className` | Decorative top drip; use once per page, at the top |
| `Clouds` | `variant` | Legacy sky motif, no longer used on any page |
| `SandwichLayers` | `className` | Peanut butter, jelly (dripping), crumb and crust waves. `SiteFooter` renders it above the footer on every page; don't add another |
| `Card` | `eyebrow`, `title`, `tone`, `footer` | |
| `FAQ` | `items [{q, a}]`, `openFirst` | |
| `DayTimeline` | `days`, `current` | Schedule |
| `StatTile` | `value`, `label`, `tone` | |
| `Countdown` | `to` (ISO), `label`, `doneLabel` | Renders `--` until mounted (hydration-safe) |
| `Field` | `label`, `hint`, `error`, `id` | Wires `aria-invalid`/`aria-describedby` onto its child |
| `Input` | `as` input/select/textarea, `options` | Class `pbj-input` |
| `JelloAmount` | `value`, `size` sm/md/lg, `signed`, `unit` | The currency display (a jar of jelly, then the number); always use it for jellos |
| `RegistrationForm` | | **Legacy, unused.** The live form is `src/components/RegistrationForm.jsx`. Don't build on this one. |

Changing components: add new components or new optional props. Don't change existing defaults or prop meanings: the landing, login, register, dashboard and 404 pages all depend on them.

Shared CSS classes worth reusing: `.pbj-reg` (the cloud card used for forms and dashboard cards), `.pbj-reg-head`, `.pbj-field`, `.pbj-input`, `.pbj-check`, `.pbj-btn*`.

## Page CSS

- `src/app/layout.jsx` imports, in order: `tokens.css`, `components.css`, `src/styles.css`.
- `src/styles.css` holds page-level styles in commented sections: base, Top bar, Story (landing), After the story (bands, schedule, countdown), Simple pages (`.page-plain`, `.plain-main`, `.plain-inner`: the shared layout for register/login/dashboard/404), registration form (`.reg-*`), Login (`.signin-*`), Dashboard (`.dash-*`), 404 (`.nf-*`), responsive blocks.
- **New pages/areas:** put styles in a CSS file beside the route and import it from the page (e.g. `import './shop.css'` in `src/app/shop/page.jsx`). Prefix classes with the area (`.shop-…`). This keeps `styles.css` from becoming a merge hotspot.
- Reuse the simple-page skeleton for new pages:

```jsx
<div className="page page-plain">
  <JellyDrip className="page-drip" />
  <SiteHeader />
  <main className="plain-main">
    <div className="plain-inner">…</div>
  </main>
  <SiteFooter />
</div>
```

## Layout rules

- Works at 390px with a 16px gutter and no horizontal scroll; check 1024 and 1440 too.
- Wide screens shouldn't leave a narrow column stranded on one side: centre it or use a two-column split (see `.signin-page`).
- Breakpoints in use: 1100px (tablet), 960px (login split), 860, 760 (phone/nav collapse), 640, 480.
- Respect `prefers-reduced-motion` for animation.
