---
name: ansiplot
description: Render streaming terminal visualizations, Observable Plot–inspired <Plot> charts (ANSI or hd:true Retina Kitty Graphics), diagrams, tables, and interactive useState controls inline using the `ui` tool. Load before calling `ui` for data charts, dashboards, multi-series curves, histograms, boxplots, heatmaps, small multiples, or interactive widgets.
license: MIT
---

# ansiplot (`ui` tool)

Call `ui({ jsx, title?, hd? })` to render progressive JSX inline inside the terminal (Yoga Flexbox + 2D ANSI cell buffer, or Retina vector Kitty Graphics when `hd: true`).

- Pass **`hd: true`** for `<Plot>` data charts when anti-aliased curves, translucent confidence bands, rounded bars, or smooth gradient colorbars help. It streams in ANSI while tokens arrive, upgrades to Retina HD Kitty Graphics when settled (in Ghostty/Herdr/Kitty/WezTerm), and auto-falls back to ANSI elsewhere.
- When `<Plot>` is wrapped inside a `<Card>` with sibling KPIs (`<Metric>`), `<Switch>`, `<Slider>`, or `<Divider>`, `hd: true` renders a **hybrid layout**: crisp ANSI cards/controls above and below + Retina HD Kitty `<Plot>` embedded in the middle.

## Visual Taste
- Prefer `<Card title="...">` over loud colored wireframe boxes.
- **Restraint:** 85% neutral `text` / `muted` / `dim` + subtle `border`; use **at most 1 accent color** (plus `success` / `error` only for semantic positive/negative deltas).
- **Compact density:** Default editorial width is 72 cols. Use `<Row justifyContent="space-between">` for key-value pairs and selective `marginTop={1}` instead of blanket `gap={1}`.

## Grammar of Graphics (`<Plot>`)

One `<Plot>` container owns shared scales, ticks, legends, and `fx`/`fy` small-multiple facets. Child marks inherit `data` from `<Plot>` (or override via `data={...}`).

```jsx
<Plot
  data={rows}
  title="Chart Title"
  height={12}
  grid
  x={{ type: "linear|log|symlog|time|band|point", domain, label, prefix, unit, percent, zero }}
  y={{ type: "linear|log|symlog|time|band|point", domain, label, prefix, unit, percent, zero }}
  color={{ type: "categorical|sequential|diverging|threshold", scheme, domain, range, legend }}
  fx="facetCol"
  fy="facetRow"
>
  {/* Composable marks */}
</Plot>
```

- **Auto-inferred scales:** numeric → `linear`, ISO dates (`"2026-03-15"`) → UTC `time` (auto calendar ticks + literal ISO strings work on `<RuleX x="2026-03-15" />` & `<Rect x1="..." x2="..." tint />`), strings → `band`/`point`.
- **Color schemes:** `viridis`, `blues`, `greens`, `reds`, `warm`, `greys`, `rdbu`, `burd`, `rdylgn`, `redgreen`, `puor`.
- **Marks:**
  - `<LineY x="col" y="col" stroke="seriesCol|color" window={5} marker mode="auto|box|braille" name="Legend" />`
  - `<AreaY x="col" y="col" y1="lo" y2="hi" fill="seriesCol|color" stack offset="zero|normalize|center" opacity={0.22} />`
  - `<BarX x="col" y="col" fill="col|color" stack grouped sort={{ y: "-x" }} label />` & `<BarY x="col" y="col" fill="col|color" stack grouped sort={{ x: "-y" }} />`
  - `<RectY x="col" binX thresholds={8} fill="col|color" />` (histograms), `<RectX x1="s" x2="e" y="cat" />`, `<Rect x1={...} x2={...} tint fill="teal" />`
  - `<Dot x="col" y="col" stroke="col|color" r="sizeCol" symbol="catCol" mode="glyph|braille" />`
  - `<BoxX x="val" y="cat" fill="color" />` & `<BoxY x="cat" y="val" fill="color" />` (Tukey IQR + median + whiskers + outliers from raw observations)
  - `<Cell x="col" y="col" fill="valCol" label />` (2D heatmap with top-right colorbar & contrast-checked values)
  - `<RuleY y={0} label="Target" solid />` & `<RuleX x={0} label="Launch" solid />`
  - `<TickX x="col" y="cat" />` & `<TickY y="col" x="cat" />` (bullet target markers & rug plots)
  - `<Link x1="a" x2="b" y="cat" stroke="color" />` (dumbbells & slope charts)
  - `<TextMark x={...} y={...} text="col" dx={1} dy={0}>callout</TextMark>`

## Layout, Diagrams & Shapes
- **Flexbox:** `<Card title>`, `<Box>`, `<Row>`, `<Stack>`, `<Spacer />`, `<Divider title="..." />`, `<Newline />`. Props: `flexDirection`, `gap`, `padding`, `paddingX`, `paddingY`, `marginTop`, `flexGrow`, `width`, `justifyContent`, `alignItems`, `borderStyle`, `borderColor`, `backgroundColor`.
- **Semantic colors:** `accent`, `text`, `muted`, `dim`, `border`, `surface`, `success`, `warning`, `error`, `blue`, `teal`, `purple`, or `#rrggbb`.
- **Data/UI primitives:** `<Text bold dimColor italic underline color>`, `<Metric label value sub color />`, `<Badge color>`, `<Progress value max label />`, `<Sparkline data />`, `<Table><Tr><Th>...</Th></Tr><Tr><Td>...</Td></Tr></Table>`.
- **Engineering diagrams:**
  - `<Flow steps={[{ title, sub?, color? }]} />`
  - `<Timeline unit="ms" max={100} lanes={[{ label, start, end, color?, note? }]} />`
  - `<Tree nodes={[{ label, note?, color?, children? }]} />`
- **Custom canvases:**
  - `<Canvas width={50} height={10}>` (2×4 Braille coords `0..(w*2-1)` × `0..(h*4-1)`): `<Line>`, `<Circle>`, `<Ellipse>`, `<Rect>`, `<Arc>`, `<Polyline>`, `<Dot>`, `<Label>`.
  - `<PixelCanvas width={32} height={8}>` (1×2 RGB): `<Rect>`, `<Circle>`, `<Label>`.

## Reactive State & Sandbox Expressions
Put `const [x, setX] = useState(init)` and derived `const` lines (including helper arrow functions, `.map()`, `.filter()`, `.slice()`, spread `...`, `Math.*`, `range()`, `sum()`, `mean()`, `median()`, template literals) before JSX:

- `<Slider label="..." value={x} min={0} max={100} step={5} unit="k" onChange={setX} />`
- `<Switch label="Show °C" checked={b} onChange={setB} />` / `<Checkbox label="..." checked={b} onChange={setB} />`
- `<Button onClick={() => setX(x + 1)}>Increment</Button>`
- `<Tabs value={t} onChange={setT}><Tab value="a" label="A">...</Tab></Tabs>`

Users interact via `/ui` or `Alt+U` (press `g` to toggle ANSI ↔ HD Kitty, `r` for raw JSX, `[` / `]` to switch cards).
