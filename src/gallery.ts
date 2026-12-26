/**
 * Single-Source-of-Truth Visualization Gallery & Executable Test Spec.
 *
 * Consumed by:
 *   1. test.ts          — runs every gallery item × multiple widths + assertions + streaming prefix-safety + state tests
 *   2. gallery-cli.ts   — prints truecolor terminal gallery OR exports crisp vector SVGs + GALLERY.md for OSS docs
 *   3. index.ts         — powers `/ui gallery` interactive browser directly inside Pi
 */

import { stripAnsi } from "./core/text.ts";

export type GalleryCategory =
	| "Trends"
	| "Comparisons"
	| "Distributions"
	| "Correlations"
	| "Small Multiples"
	| "Interactive"
	| "Diagrams & Layout";

export interface GalleryCheckContext {
	plain: string;
	lines: string[];
	width: number;
	controlsCount: number;
}

export interface GalleryItem {
	id: string;
	category: GalleryCategory;
	title: string;
	description: string;
	jsx: string;
	/** Optional structural assertion verified on every test run */
	assert?: (ctx: GalleryCheckContext) => void;
}

const mustInclude = (ctx: GalleryCheckContext, ...needles: string[]): void => {
	for (const n of needles) {
		if (!ctx.plain.includes(n)) {
			throw new Error(`Expected rendered output to include ${JSON.stringify(n)}`);
		}
	}
};

export const GALLERY: GalleryItem[] = [
	// ---------- 1. TRENDS ----------
	{
		id: "confidence-band",
		category: "Trends",
		title: "Confidence Band + Multi-Line + Target Rule",
		description: "Layers <AreaY y1 y2>, <RuleY> target annotation, and two <LineY> series on shared scales.",
		jsx: `const rows = [
  { m: 1, rev: 18, base: 14, lo: 15, hi: 21 },
  { m: 2, rev: 24, base: 16, lo: 20, hi: 28 },
  { m: 3, rev: 22, base: 18, lo: 18, hi: 26 },
  { m: 4, rev: 31, base: 21, lo: 27, hi: 35 },
  { m: 5, rev: 39, base: 23, lo: 34, hi: 44 },
  { m: 6, rev: 46, base: 26, lo: 40, hi: 52 },
  { m: 7, rev: 53, base: 28, lo: 47, hi: 59 },
  { m: 8, rev: 62, base: 31, lo: 55, hi: 69 }
]
<Card>
  <Plot data={rows} title="ARR Forecast Band ($k)" height={12} grid y={{ prefix: "$", unit: "k", zero: true }} x={{ label: "Month" }}>
    <AreaY x="m" y1="lo" y2="hi" fill="accent" opacity={0.22} />
    <RuleY y={35} label="Target $35k" stroke="dim" />
    <LineY x="m" y="base" stroke="muted" name="Baseline" />
    <LineY x="m" y="rev" stroke="accent" name="Actual" marker />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "ARR Forecast Band", "Target $35k", "Baseline", "Actual", "Month"),
	},
	{
		id: "rolling-window",
		category: "Trends",
		title: "Noisy Signal + Moving Average Window",
		description: "Combines raw points with <LineY window={5} mode=\"braille\"> rolling smoothing.",
		jsx: `const sig = range(0, 36).map((t) => ({
  t,
  raw: round(50 + 22 * sin(t / 4.5) + ((t * 17) % 13) - 6, 1)
}))
<Card>
  <Plot data={sig} title="Throughput (Raw vs 5-Step Moving Avg)" height={12} grid y={{ unit: "rps" }} x={{ label: "Tick" }}>
    <LineY x="t" y="raw" stroke="dim" mode="braille" name="Raw" />
    <LineY x="t" y="raw" window={5} stroke="accent" mode="braille" name="5-pt Mean" />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "Throughput", "Raw", "5-pt Mean"),
	},
	{
		id: "stacked-area",
		category: "Trends",
		title: "Stacked Area Chart",
		description: "Implicit stacking of multi-series <AreaY> over time.",
		jsx: `const traffic = [
  { d: 1, src: "Organic", v: 18 }, { d: 1, src: "Paid", v: 9 },  { d: 1, src: "Direct", v: 12 },
  { d: 2, src: "Organic", v: 22 }, { d: 2, src: "Paid", v: 11 }, { d: 2, src: "Direct", v: 13 },
  { d: 3, src: "Organic", v: 28 }, { d: 3, src: "Paid", v: 14 }, { d: 3, src: "Direct", v: 15 },
  { d: 4, src: "Organic", v: 35 }, { d: 4, src: "Paid", v: 16 }, { d: 4, src: "Direct", v: 17 },
  { d: 5, src: "Organic", v: 44 }, { d: 5, src: "Paid", v: 19 }, { d: 5, src: "Direct", v: 20 }
]
<Card>
  <Plot data={traffic} title="Weekly Traffic by Channel (k)" height={12} grid y={{ unit: "k", zero: true }} x={{ label: "Week" }}>
    <AreaY x="d" y="v" fill="src" stack opacity={0.55} />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "Weekly Traffic", "Organic", "Paid", "Direct"),
	},
	{
		id: "time-series-iso",
		category: "Trends",
		title: "ISO Date Time Series + Rollout Window",
		description: "Auto-detected UTC time scale over ISO date strings with shaded <Rect tint>, <RuleX>, and <LineY>.",
		jsx: `const deploys = [
  { date: "2026-01-01", p99: 185 }, { date: "2026-01-18", p99: 178 },
  { date: "2026-02-01", p99: 192 }, { date: "2026-02-15", p99: 184 },
  { date: "2026-03-01", p99: 162 }, { date: "2026-03-15", p99: 124 },
  { date: "2026-04-01", p99: 98 },  { date: "2026-04-18", p99: 91 },
  { date: "2026-05-01", p99: 86 },  { date: "2026-05-18", p99: 82 },
  { date: "2026-06-01", p99: 79 }
]
<Card>
  <Plot data={deploys} title="API p99 Latency Across v2 Migration (ms)" height={11} grid y={{ unit: "ms", zero: true }}>
    <Rect x1="2026-03-01" x2="2026-04-01" fill="teal" tint />
    <RuleX x="2026-03-01" stroke="teal" label="v2 rollout" />
    <LineY x="date" y="p99" stroke="accent" marker />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "API p99 Latency", "v2 rollout", "Feb", "Apr"),
	},

	// ---------- 2. COMPARISONS ----------
	{
		id: "diverging-bars",
		category: "Comparisons",
		title: "Diverging Threshold Horizontal Bars",
		description: "Uses color={{ type: 'threshold', domain: [0], range: ['error', 'success'] }} + <RuleX x={0} />.",
		jsx: `const deltas = [
  { seg: "Enterprise", delta: 5.4 },
  { seg: "Mid-Market", delta: 2.6 },
  { seg: "Self-Serve", delta: 0.8 },
  { seg: "Services", delta: -1.9 },
  { seg: "Legacy", delta: -4.2 }
]
<Card>
  <Plot data={deltas} title="QoQ Gross Margin Delta (pp)" height={10} grid x={{ unit: "pp" }} color={{ type: "threshold", domain: [0], range: ["error", "success"] }}>
    <BarX x="delta" y="seg" fill="delta" sort={{ y: "-x" }} label />
    <RuleX x={0} solid />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "Enterprise", "Mid-Market", "Self-Serve", "Services", "Legacy", "5.4", "-4.2"),
	},
	{
		id: "stacked-100",
		category: "Comparisons",
		title: "100% Normalized Stacked Vertical Bars",
		description: "Seamless dual-color ⅛-block sub-cell boundaries via <BarY stack offset=\"normalize\">.",
		jsx: `const mix = [
  { yr: "2022", tier: "Core", v: 64 }, { yr: "2022", tier: "Add-ons", v: 25 }, { yr: "2022", tier: "Usage", v: 11 },
  { yr: "2023", tier: "Core", v: 56 }, { yr: "2023", tier: "Add-ons", v: 28 }, { yr: "2023", tier: "Usage", v: 16 },
  { yr: "2024", tier: "Core", v: 49 }, { yr: "2024", tier: "Add-ons", v: 30 }, { yr: "2024", tier: "Usage", v: 21 },
  { yr: "2025", tier: "Core", v: 42 }, { yr: "2025", tier: "Add-ons", v: 33 }, { yr: "2025", tier: "Usage", v: 25 }
]
<Card>
  <Plot data={mix} title="Revenue Mix by Product Tier (100%)" height={12} grid>
    <BarY x="yr" y="v" fill="tier" stack offset="normalize" />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "Core", "Add-ons", "Usage", "2022", "2025", "100%"),
	},
	{
		id: "grouped-bars",
		category: "Comparisons",
		title: "Grouped Vertical Bars",
		description: "Side-by-side cohort comparison with <BarY grouped>.",
		jsx: `const cohorts = [
  { q: "Q1", grp: "V1", ms: 48 }, { q: "Q1", grp: "V2", ms: 24 },
  { q: "Q2", grp: "V1", ms: 45 }, { q: "Q2", grp: "V2", ms: 21 },
  { q: "Q3", grp: "V1", ms: 42 }, { q: "Q3", grp: "V2", ms: 18 },
  { q: "Q4", grp: "V1", ms: 39 }, { q: "Q4", grp: "V2", ms: 15 }
]
<Card>
  <Plot data={cohorts} title="P95 Latency: V1 vs V2 (ms)" height={11} grid y={{ unit: "ms", zero: true }}>
    <BarY x="q" y="ms" fill="grp" grouped />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "V1", "V2", "Q1", "Q4"),
	},
	{
		id: "dumbbell",
		category: "Comparisons",
		title: "Dumbbell Range Plot",
		description: "Composes <Link x1 x2 y> with two <Dot> marks to show before → after deltas.",
		jsx: `const db = [
  { region: "US-East", v1: 42, v2: 19 },
  { region: "US-West", v1: 58, v2: 24 },
  { region: "EU-Cent", v1: 64, v2: 28 },
  { region: "AP-South", v1: 91, v2: 39 }
]
<Card>
  <Plot data={db} title="Cold Start Reduction: v1 → v2 (ms)" height={10} grid x={{ unit: "ms", zero: true }}>
    <Link x1="v1" x2="v2" y="region" stroke="border" />
    <Dot x="v1" y="region" stroke="muted" name="v1" />
    <Dot x="v2" y="region" stroke="success" name="v2" />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "US-East", "AP-South", "v1", "v2"),
	},
	{
		id: "slope-chart",
		category: "Comparisons",
		title: "Slope Chart",
		description: "Angled sub-cell Braille <Link> connectors with direct <TextMark> endpoint labels.",
		jsx: `const slopes = [
  { name: "TS", a: "2024", b: "2025", y1: 43, y2: 49, lbl: "TS 49%" },
  { name: "Python", a: "2024", b: "2025", y1: 36, y2: 41, lbl: "Python 41%" },
  { name: "Rust", a: "2024", b: "2025", y1: 16, y2: 33, lbl: "Rust 33%" },
  { name: "Go", a: "2024", b: "2025", y1: 29, y2: 23, lbl: "Go 23%" }
]
<Card>
  <Plot data={slopes} title="Language Adoption Share (%)" height={12} grid x={{ domain: ["2024", "2025"] }} y={{ unit: "%", domain: [10, 54] }}>
    <Link x1="a" y1="y1" x2="b" y2="y2" stroke="name" />
    <Dot x="a" y="y1" stroke="name" />
    <Dot x="b" y="y2" stroke="name" />
    <TextMark x="b" y="y2" text="lbl" dx={2} />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "2024", "2025", "Rust 33%", "TS 49%"),
	},
	{
		id: "bullet-chart",
		category: "Comparisons",
		title: "Bullet KPI Attainment Chart",
		description: "Layers <BarX> capacity track, <BarX label> actual attainment, and <TickX> target line.",
		jsx: `const kpis = [
  { kpi: "MRR", actual: 84, target: 90, cap: 100 },
  { kpi: "NRR", actual: 96, target: 92, cap: 100 },
  { kpi: "CSAT", actual: 78, target: 85, cap: 100 }
]
<Card>
  <Plot data={kpis} title="Q4 OKR Attainment vs Target (%)" height={9} x={{ domain: [0, 100], unit: "%" }}>
    <BarX x="cap" y="kpi" fill="border" />
    <BarX x="actual" y="kpi" fill="accent" label />
    <TickX x="target" y="kpi" stroke="text" />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "MRR", "NRR", "CSAT", "100%"),
	},

	// ---------- 3. DISTRIBUTIONS ----------
	{
		id: "histogram",
		category: "Distributions",
		title: "Histogram + p50 Rule",
		description: "Declarative <RectY binX thresholds={8}> over mapped raw samples + <RuleX> median callout.",
		jsx: `const reqMs = [
  14, 18, 21, 23, 25, 27, 29, 31, 33, 35,
  36, 38, 39, 41, 42, 42, 44, 46, 48, 51,
  54, 57, 61, 65, 70, 76, 82, 91, 102, 118
].map((ms) => ({ ms }))
<Card>
  <Plot data={reqMs} title="Request Latency Histogram (n=30)" height={11} grid x={{ unit: "ms" }}>
    <RectY x="ms" binX thresholds={8} fill="accent" />
    <RuleX x={42} label="p50 42ms" stroke="blue" />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "Latency Histogram", "p50 42ms", "█"),
	},
	{
		id: "stacked-histogram",
		category: "Distributions",
		title: "Stacked Histogram by Tier",
		description: "<RectY binX fill=\"tier\" stack> bins and stacks two cohorts automatically.",
		jsx: `const obs = [
  ...[12, 15, 18, 19, 22, 24, 26, 28, 31, 34].map((ms) => ({ ms, tier: "Cached" })),
  ...[25, 29, 33, 37, 41, 44, 48, 52, 57, 63].map((ms) => ({ ms, tier: "Origin" }))
]
<Card>
  <Plot data={obs} title="Cache vs Origin Response Distribution" height={11} grid x={{ unit: "ms" }}>
    <RectY x="ms" binX thresholds={7} fill="tier" stack />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "Cached", "Origin", "█"),
	},
	{
		id: "tukey-box-x",
		category: "Distributions",
		title: "Tukey Box-and-Whisker (Horizontal)",
		description: "<BoxX> computes quartiles, 1.5×IQR whiskers, median bar, and outliers from raw observations.",
		jsx: `const lat = [
  ...[8, 10, 11, 12, 14, 15, 17, 31].map((ms) => ({ svc: "Edge", ms })),
  ...[22, 26, 29, 32, 35, 38, 42, 68].map((ms) => ({ svc: "Core", ms })),
  ...[40, 48, 53, 58, 64, 71, 77, 115].map((ms) => ({ svc: "Batch", ms }))
]
<Card>
  <Plot data={lat} title="Service Latency Distribution (IQR + Outliers)" height={9} grid x={{ unit: "ms", domain: [0, 120] }}>
    <BoxX x="ms" y="svc" fill="accent" />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "Edge", "Core", "Batch", "┃", "○"),
	},
	{
		id: "tukey-box-y",
		category: "Distributions",
		title: "Tukey Box-and-Whisker (Vertical)",
		description: "Vertical <BoxY> quantile distribution comparison across build pipelines.",
		jsx: `const builds = [
  ...[18, 21, 24, 26, 28, 30, 33, 54].map((s) => ({ pipe: "Lint", s })),
  ...[35, 41, 45, 49, 53, 58, 62, 88].map((s) => ({ pipe: "Unit", s })),
  ...[60, 68, 72, 76, 82, 88, 95].map((s) => ({ pipe: "E2E", s }))
]
<Card>
  <Plot data={builds} title="CI Stage Duration Quantiles (s)" height={12} grid y={{ unit: "s", domain: [0, 100] }}>
    <BoxY x="pipe" y="s" fill="blue" />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "Lint", "Unit", "E2E", "━"),
	},

	// ---------- 4. CORRELATIONS ----------
	{
		id: "scatterplot",
		category: "Correlations",
		title: "Categorized Scatterplot + Callout",
		description: "<Dot stroke symbol> encodes two channels cleanly with a data-space <TextMark>.",
		jsx: `const models = [
  { ms: 18, score: 71, tier: "Fast" }, { ms: 24, score: 74, tier: "Fast" },
  { ms: 31, score: 77, tier: "Fast" }, { ms: 38, score: 79, tier: "Fast" },
  { ms: 46, score: 85, tier: "Balanced" }, { ms: 54, score: 88, tier: "Balanced" },
  { ms: 62, score: 91, tier: "Balanced" }, { ms: 68, score: 90, tier: "Balanced" },
  { ms: 84, score: 93, tier: "Pro" }, { ms: 96, score: 95, tier: "Pro" },
  { ms: 110, score: 96, tier: "Pro" }, { ms: 125, score: 97, tier: "Pro" }
]
<Card>
  <Plot data={models} title="Eval Score vs p95 Latency (ms)" height={11} grid x={{ domain: [10, 135], label: "Latency (ms)" }} y={{ domain: [68, 100], label: "Score" }}>
    <Dot x="ms" y="score" stroke="tier" symbol="tier" mode="glyph" />
    <TextMark x={62} y={91} dx={2} color="accent">Pareto</TextMark>
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "Fast", "Balanced", "Pro", "Pareto", "◆", "▲"),
	},
	{
		id: "braille-scatter",
		category: "Correlations",
		title: "High-Density Braille Scatter Cloud",
		description: "90-point 2×4 sub-pixel <Dot mode=\"braille\"> cluster plot.",
		jsx: `const cloud = range(0, 90).map((i) => ({
  x: round(20 + (i % 30) * 2.4 + 6 * sin(i), 1),
  y: round(15 + (i % 30) * 2.1 + 10 * cos(i * 1.7) + (i >= 45 ? 16 : -8), 1),
  grp: i >= 45 ? "Cluster B" : "Cluster A"
}))
<Card>
  <Plot data={cloud} title="Embedding Projection (n=90 · 2×4 Braille)" height={12} grid x={{ label: "PC1" }} y={{ label: "PC2" }}>
    <Dot x="x" y="y" stroke="grp" mode="braille" />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "Cluster A", "Cluster B", "PC1"),
	},
	{
		id: "heatmap-rdbu",
		category: "Correlations",
		title: "2D Diverging RdBu Heatmap Matrix",
		description: "<Cell label> with diverging RdBu scale, automatic colorbar legend, and contrast-checked values.",
		jsx: `const matrix = [
  { reg: "AMER", q: "Q1", v: 6 },  { reg: "AMER", q: "Q2", v: 8 },  { reg: "AMER", q: "Q3", v: 4 },  { reg: "AMER", q: "Q4", v: 9 },
  { reg: "EMEA", q: "Q1", v: -3 }, { reg: "EMEA", q: "Q2", v: 2 },  { reg: "EMEA", q: "Q3", v: 5 },  { reg: "EMEA", q: "Q4", v: 7 },
  { reg: "APAC", q: "Q1", v: -7 }, { reg: "APAC", q: "Q2", v: -4 }, { reg: "APAC", q: "Q3", v: 1 },  { reg: "APAC", q: "Q4", v: 3 }
]
<Card>
  <Plot data={matrix} title="Net Growth Variance by Region × Quarter (pp)" color={{ scheme: "rdbu", domain: [-9, 9] }}>
    <Cell x="q" y="reg" fill="v" label />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "AMER", "EMEA", "APAC", "Q1", "Q4", "-7", "9"),
	},
	{
		id: "log-scaling-law",
		category: "Correlations",
		title: "Log-Scale Compute Scaling Law",
		description: "Logarithmic X scale across 5 orders of magnitude (10 → 1M) with clean SI tick formatting.",
		jsx: `const curve = [
  { flops: 10, loss: 3.45, family: "Dense" },
  { flops: 100, loss: 2.92, family: "Dense" },
  { flops: 1000, loss: 2.48, family: "Dense" },
  { flops: 10000, loss: 2.12, family: "Dense" },
  { flops: 100000, loss: 1.84, family: "Dense" },
  { flops: 1000000, loss: 1.62, family: "Dense" },
  { flops: 100, loss: 2.74, family: "MoE" },
  { flops: 1000, loss: 2.26, family: "MoE" },
  { flops: 10000, loss: 1.89, family: "MoE" },
  { flops: 100000, loss: 1.61, family: "MoE" },
  { flops: 1000000, loss: 1.42, family: "MoE" }
]
<Card>
  <Plot data={curve} title="Validation Loss vs Training Compute (Log-X)" height={12} grid x={{ type: "log", label: "GPU-Hours" }} y={{ label: "Loss", domain: [1.2, 3.6] }}>
    <LineY x="flops" y="loss" stroke="family" mode="braille" marker />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "Dense", "MoE", "1k", "1M", "GPU-Hours"),
	},
	{
		id: "activity-heatmap",
		category: "Correlations",
		title: "Sequential Greens Activity Matrix",
		description: "5×8 Weekday × Sprint commit heatmap using sequential greens palette and top-right colorbar.",
		jsx: `const days = ["Mon", "Tue", "Wed", "Thu", "Fri"]
const commits = range(40).map((i) => ({
  day: days[i % 5],
  wk: "W" + String(floor(i / 5) + 1),
  n: round(4 + 14 * (0.5 + 0.5 * sin(i * 1.3 + 0.4)))
}))
<Card>
  <Plot data={commits} title="Engineering Commit Cadence (by Sprint)" color={{ scheme: "greens", domain: [0, 20] }}>
    <Cell x="wk" y="day" fill="n" label />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "Mon", "Fri", "W1", "W8"),
	},

	// ---------- 5. SMALL MULTIPLES ----------
	{
		id: "facets-fx",
		category: "Small Multiples",
		title: "Horizontal Small Multiples (fx Facets)",
		description: "Splits <BarY> cleanly across regions with a shared Y scale and synchronized axes.",
		jsx: `const regional = [
  { reg: "AMER", q: "Q1", v: 8.2 }, { reg: "AMER", q: "Q2", v: 9.4 }, { reg: "AMER", q: "Q3", v: 10.8 }, { reg: "AMER", q: "Q4", v: 12.1 },
  { reg: "EMEA", q: "Q1", v: 4.5 }, { reg: "EMEA", q: "Q2", v: 5.1 }, { reg: "EMEA", q: "Q3", v: 5.9 }, { reg: "EMEA", q: "Q4", v: 6.8 },
  { reg: "APAC", q: "Q1", v: 2.1 }, { reg: "APAC", q: "Q2", v: 2.6 }, { reg: "APAC", q: "Q3", v: 3.4 }, { reg: "APAC", q: "Q4", v: 4.2 }
]
<Card>
  <Plot data={regional} title="Quarterly Revenue by Region ($M)" height={11} fx="reg" grid y={{ prefix: "$", unit: "M", zero: true }}>
    <BarY x="q" y="v" fill="accent" />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "AMER", "EMEA", "APAC", "Q1", "Q4", "$15M"),
	},
	{
		id: "facets-fy",
		category: "Small Multiples",
		title: "Vertical Small Multiples (fy Facets)",
		description: "Stacks <LineY> panels vertically sharing one X axis for easy trend alignment.",
		jsx: `const envs = [
  ...[1, 2, 3, 4, 5, 6].map((h) => ({ env: "Prod", h, err: round(0.4 + 0.2 * sin(h), 2) })),
  ...[1, 2, 3, 4, 5, 6].map((h) => ({ env: "Staging", h, err: round(1.2 + 0.5 * cos(h), 2) }))
]
<Card>
  <Plot data={envs} title="5xx Error Rate by Environment (%)" height={14} fy="env" grid y={{ unit: "%", zero: true }} x={{ label: "Hour" }}>
    <LineY x="h" y="err" stroke="env" marker />
  </Plot>
</Card>`,
		assert: (ctx) => mustInclude(ctx, "Prod", "Staging", "Hour"),
	},

	// ---------- 6. INTERACTIVE ----------
	{
		id: "interactive-simulator",
		category: "Interactive",
		title: "Interactive Threshold & Scenario Simulator",
		description: "Reactive useState + <Slider> + <Switch> live-updating a <Plot> threshold and KPIs.",
		jsx: `const [target, setTarget] = useState(40)
const [showBand, setShowBand] = useState(true)
const pts = [
  { m: 1, v: 22, lo: 18, hi: 26 }, { m: 2, v: 29, lo: 24, hi: 34 },
  { m: 3, v: 34, lo: 29, hi: 39 }, { m: 4, v: 43, lo: 37, hi: 49 },
  { m: 5, v: 51, lo: 45, hi: 57 }, { m: 6, v: 58, lo: 51, hi: 65 }
]
const above = pts.filter((p) => p.v >= target).length
<Card>
  <Box flexDirection="row" justifyContent="space-between">
    <Text bold>Target Attainment Simulator</Text>
    <Badge color={above >= 3 ? "success" : "warning"}>{above}/6 months ≥ {target}</Badge>
  </Box>
  <Slider label="Target threshold" value={target} min={20} max={60} step={5} unit="k" onChange={setTarget} />
  <Switch label="Show confidence band" checked={showBand} onChange={setShowBand} />
  <Plot data={pts} height={10} grid y={{ prefix: "$", unit: "k", zero: true }}>
    <AreaY x="m" y1="lo" y2="hi" fill="accent" opacity={showBand ? 0.22 : 0} />
    <RuleY y={target} label={\`Target \${target}k\`} stroke="blue" />
    <LineY x="m" y="v" stroke="accent" marker />
  </Plot>
</Card>`,
		assert: (ctx) => {
			mustInclude(ctx, "Target Attainment Simulator", "Target 40k");
			if (ctx.controlsCount < 2) throw new Error(`Expected >=2 interactive controls, got ${ctx.controlsCount}`);
		},
	},

	// ---------- 7. DIAGRAMS & LAYOUT ----------
	{
		id: "diagrams-suite",
		category: "Diagrams & Layout",
		title: "Pipeline Flow, Trace Waterfall & Tree",
		description: "Non-tabular engineering visuals: <Flow>, <Timeline>, and <Tree> inside a single <Card>.",
		jsx: `<Card title="Request Execution Overview">
  <Flow steps={[
    { title: "Edge CDN", sub: "TLS · 4ms", color: "teal" },
    { title: "API Router", sub: "Auth · 11ms", color: "blue" },
    { title: "Plot Engine", sub: "Yoga · 2ms", color: "accent" }
  ]} />
  <Divider />
  <Timeline unit="ms" max={40} lanes={[
    { label: "Total", start: 0, end: 36, color: "accent" },
    { label: "DNS + TLS", start: 0, end: 9, color: "teal" },
    { label: "Query", start: 9, end: 29, color: "blue" },
    { label: "Render", start: 29, end: 36, color: "success" }
  ]} />
  <Divider />
  <Tree nodes={[
    { label: "ansiplot/", note: "1 runtime dep", children: [
      { label: "src/plot/", note: "scales · transforms · marks", color: "accent" },
      { label: "src/core/", note: "Yoga Flexbox → CellBuffer" },
      { label: "src/gallery.ts", note: "20 examples + test spec" }
    ]}
  ]} />
</Card>`,
		assert: (ctx) => mustInclude(ctx, "Edge CDN", "Plot Engine", "DNS + TLS", "ansiplot/", "gallery.ts"),
	},
];

export const stripPlain = stripAnsi;
