# ansiplot

**Observable Plot–inspired Grammar of Graphics, streaming JSX, and Yoga Flexbox for terminals.**

Zero React. Zero browser. **One runtime dependency (`yoga-layout`)**. Works as a standalone TypeScript/Node library, a CLI, and a drop-in [Pi](https://pi.dev) package.

<p align="center">
  <img src="https://raw.githubusercontent.com/sepehr500/ansiplot/main/docs/gallery/confidence-band.svg" alt="ARR Forecast Band" width="49%" />
  <img src="https://raw.githubusercontent.com/sepehr500/ansiplot/main/docs/gallery/stacked-100.svg" alt="100% Stacked Revenue Mix" width="49%" />
  <img src="https://raw.githubusercontent.com/sepehr500/ansiplot/main/docs/gallery/heatmap-rdbu.svg" alt="RdBu Diverging Heatmap" width="49%" />
  <img src="https://raw.githubusercontent.com/sepehr500/ansiplot/main/docs/gallery/tukey-box-x.svg" alt="Tukey Box-and-Whisker Plot" width="49%" />
</p>

> **[Browse all 22 visualizations + JSX source in the Gallery →](https://github.com/sepehr500/ansiplot/blob/main/docs/GALLERY.md)**

---

## Why ansiplot?

Most terminal chart libraries are either rigid single-chart ASCII utilities or heavy React/Ink apps that cannot composite sub-cell graphics or render incomplete streaming LLM output. `ansiplot` combines four ideas into one tiny engine:

1. **Grammar of Graphics (`<Plot>`):** Inspired by [Observable Plot](https://observablehq.github.io/plot/). One `<Plot>` container owns shared scales (`linear`, `log`, `symlog`, `time`, `band`, `point`, `categorical`/`sequential`/`diverging`/`threshold` color), 1-2-5 nice ticks, UTC calendar ticks, legends, and small-multiple facets (`fx`/`fy`), while composable marks (`<LineY>`, `<AreaY>`, `<BarX>`, `<BarY>`, `<RectY>`, `<Dot>`, `<BoxX>`, `<BoxY>`, `<Cell>`, `<RuleX>`, `<RuleY>`, `<TickX>`, `<Link>`, `<TextMark>`) layer in shared data space.
2. **Terminal-native sub-cell precision:** Fractional ⅛-block horizontal (`▏▎▍▌▋▊▉█`) and vertical (`▁▂▃▄▅▆▇█`) bars with seamless dual-color stacked boundaries, unbroken box-drawing curves, 2×4 Braille scatter/lines, 1×2 RGB half-block pixels, and luminance-checked text contrast.
3. **Streaming prefix-safe JSX + zero-capability sandbox:** Accepts *any* partial `[0..k]` token slice cleanly (auto-closing open tags in LIFO order) and evaluates pure data transforms (arrow helpers, `.map()`, `.filter()`, spread `...`, math/stats) with zero `eval()`, `Function()`, or mutable state.
4. **Yoga Flexbox + Retina HD Kitty / SVG export:** Compose charts alongside `<Card>`, `<Metric>`, `<Table>`, `<Flow>`, `<Timeline>`, and `<Tree>` — and export any chart to crisp ANSI SVG, true anti-aliased Retina Vector SVG, or inline **Kitty Graphics Protocol** PNGs.

---

## Install

### Standalone Library (Node ≥ 22.18 / Bun)

```bash
npm install ansiplot
```

```ts
import { renderJsx } from "ansiplot";

const { lines, buffer } = renderJsx(`
  const deltas = [
    { seg: "Enterprise", delta: 5.4 },
    { seg: "Mid-Market", delta: 2.6 },
    { seg: "Self-Serve", delta: 0.8 },
    { seg: "Services",   delta: -1.9 },
    { seg: "Legacy",     delta: -4.2 }
  ]
  <Card>
    <Plot data={deltas} title="QoQ Margin Delta (pp)" grid x={{ unit: "pp" }}
          color={{ type: "threshold", domain: [0], range: ["error", "success"] }}>
      <BarX x="delta" y="seg" fill="delta" sort={{ y: "-x" }} label />
      <RuleX x={0} solid />
    </Plot>
  </Card>
`, { width: 76 });

console.log(lines.join("\n"));          // Truecolor ANSI output
const svg = buffer.toSvg();             // Pixel-aligned vector SVG
```

### As a Pi Package

```bash
pi install npm:ansiplot
# or directly from git:
pi install git:github.com/sepehr500/ansiplot
```

Registers:
- **`ui` tool** — streams progressive `<Plot>` visualizations, diagrams, and tables inline (ANSI or `hd: true` Retina Kitty Graphics; zero system-prompt injection via on-demand `skills/ansiplot/SKILL.md`)
- **`/ui gallery [filter]`** — browse all 22 gallery examples inside Pi (press `g` to flip ANSI ↔ HD Kitty, `r` for raw JSX)
- **`/ui` / `Alt+U`** — inspect rendered session visualizations in ANSI or HD Kitty

### CLI Gallery (ANSI & Retina HD Kitty Graphics)

```bash
npx ansiplot --list                     # List all 22 gallery archetypes
npx ansiplot --filter box               # Print matching truecolor ANSI charts to stdout
npx ansiplot --kitty --filter band      # Render Retina HD Kitty Graphics in Ghostty / Kitty / WezTerm
npx ansiplot --export ./docs            # Regenerate ANSI SVGs + GALLERY.md
npx ansiplot --hd --export ./docs-hd    # Export True HD Vector SVGs (smooth paths, gradients)
```

### Dual Rendering Modes: ANSI Streaming + Retina HD Kitty

Write `<Plot>` JSX **once** — render it two ways:
- **ANSI / Unicode mode (default):** Instant token-by-token streaming in *every* terminal, SSH session, CI log, and tmux pane (`renderJsx`).
- **HD Vector / Kitty Graphics mode:** Compiles the exact same `<Plot>` JSX into Retina anti-aliased vector SVG (`renderJsxToHdSvg`) → PNG (`svgToPng`) → Kitty Graphics Protocol (`encodeKittyImage`), natively supported in **Ghostty / Herdr / Kitty / WezTerm**. In Pi, pass `hd: true` or press **`g`** inside `/ui` or `/ui gallery` to toggle live between ANSI and HD Kitty.

---

## Gallery Highlights

Every example in [`src/gallery.ts`](./src/gallery.ts) is **single-source-of-truth**: it powers `npm test` (multi-width bounds, streaming prefix-safety, ANSI & HD vector assertions), `ansiplot --export`, and `/ui gallery`.

| Category | Examples |
| --- | --- |
| **Trends** | Confidence Band + Multi-Line + Rule, Rolling Moving Average (`window`), Stacked Area (2× Half-Block), ISO Date Time Series + Rollout Window |
| **Comparisons** | Diverging Threshold Bars, 100% Stacked Bars, Grouped Bars, Dumbbell (`Link`+`Dot`), Slope Chart + Direct Labels, Bullet KPI |
| **Distributions** | Histogram (`binX`), Stacked Histogram, Horizontal & Vertical Tukey Box-and-Whisker (`BoxX`/`BoxY`) |
| **Correlations** | Categorized Scatterplot + Callout, 90-pt Braille Scatter Cloud, 2D RdBu Heatmap (`Cell label`), Log-Scale Scaling Law (`10 → 1M`), Sequential Greens Activity Matrix |
| **Small Multiples** | Horizontal `fx` Facets, Vertical `fy` Facets |
| **Diagrams & Layout** | `<Flow>` + `<Timeline>` + `<Tree>` |

See all 22 rendered charts with JSX source in **[`docs/GALLERY.md`](./docs/GALLERY.md)**.

---

## Architecture

```text
src/
├── core/          # Zero-host-coupling renderer (text, style, buffer+SVG, expr sandbox, streaming compiler, canvas, Yoga layout)
├── plot/          # Observable Plot engine (scales, transforms, composable marks, fx/fy facets)
├── gallery.ts     # 20 curated visualizations + executable test assertions
├── index.ts       # Public library API ("ansiplot")
├── cli.ts         # Standalone CLI & SVG/Markdown gallery exporter
└── adapters/
    └── pi.ts      # Thin Pi extension adapter ("ansiplot/pi") — future adapters (e.g. omp, mcp) live here
```

## Development

```bash
npm install
npm test              # Runs unit tests + all 20 gallery examples × 3 widths + 525 streaming prefixes
npm run gallery       # Print full truecolor gallery in your terminal
npm run docs:gallery  # Regenerate docs/GALLERY.md and docs/gallery/*.svg
```

## License

MIT © Sepehr Sobhani
