/**
 * Pi Extension: Progressive Terminal HTML+CSS / Ink JSX Renderer (Yoga Flexbox + 2D ANSI CellBuffer).
 *
 * Gives Pi's own TUI the ability to progressively render Ink-style JSX, rudimentary HTML+CSS,
 * arbitrary Unicode Braille / half-block vector shapes, big block KPIs, and interactive useState controls
 * inline inside the terminal — zero React, zero browser, zero stdout hijacking.
 */

import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { colorToHex, Container, getCapabilities, Image, Key, matchesKey, truncateToWidth, type Component } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { compileStreamingJsx, computeScope, type CompiledJsx, type ElementNode } from "../core/compiler.ts";
import type { Scope, Setters } from "../core/expr.ts";
import { svgToPng } from "../core/kitty.ts";
import { renderCompiledToLines, type InteractiveControl } from "../core/layout.ts";
import type { ThemeInput } from "../core/style.ts";
import { GALLERY } from "../gallery.ts";
import { renderJsxToHdSvg, renderPlotElementToHdSvg } from "../plot/hd-svg.ts";

const safeThemeHex = (theme: Theme | undefined, token: string): string | undefined => {
	const colors = theme?.colors as unknown as Record<string, unknown> | undefined;
	const c = colors?.[token];
	if (!c) return undefined;
	if (typeof c === "string" && /^#[0-9a-fA-F]{6}$/.test(c)) return c;
	try {
		return colorToHex(c as Parameters<typeof colorToHex>[0]);
	} catch {
		return undefined;
	}
};

const piThemeToInput = (theme?: Theme): ThemeInput | undefined => {
	if (!theme) return undefined;
	const appearance = theme.appearance === "light" ? "light" : "dark";
	const pick = (token: string) => safeThemeHex(theme, token);
	const palette: NonNullable<ThemeInput["palette"]> = {};
	const map: Array<[keyof NonNullable<ThemeInput["palette"]>, string]> = [
		["bg", "userMessageBg"],
		["surface", "customMessageBg"],
		["border", "borderMuted"],
		["text", "text"],
		["muted", "muted"],
		["dim", "dim"],
		["accent", "accent"],
		["success", "success"],
		["warning", "warning"],
		["error", "error"],
		["blue", "syntaxFunction"],
		["teal", "mdCode"],
		["purple", "mdHeading"],
	];
	for (const [k, tok] of map) {
		const hex = pick(tok);
		if (hex) palette[k] = hex;
	}
	return { appearance, palette };
};

interface UiEntry {
	id: string;
	title?: string;
	jsx: string;
	hd?: boolean;
	state: Scope;
}

interface UiDetails {
	id: string;
	title?: string;
	jsx: string;
	hd?: boolean;
}

const findFirstPlotNode = (node: ElementNode): ElementNode | undefined => {
	if (node.tag === "Plot") return node;
	for (const ch of node.children) {
		if (ch.type !== "element") continue;
		const hit = findFirstPlotNode(ch);
		if (hit) return hit;
	}
	return undefined;
};

const isVerticalContainer = (tag: string): boolean =>
	tag === "Fragment" || tag === "root" || tag === "Card" || tag === "Box" || tag === "Stack" || tag === "div" || tag === "section" || tag === "main";

const renderSvgToKittyLines = (svg: string, theme: Theme, width: number, maxCols: number): string[] | null => {
	const png = svgToPng(svg, { scale: 2 });
	if (!png) return null;
	const b64 = Buffer.from(png.data.buffer, png.data.byteOffset, png.data.byteLength).toString("base64");
	const img = new Image(
		b64,
		"image/png",
		{ fallbackColor: (s) => theme.fg("dim", s) },
		{ maxWidthCells: maxCols, maxHeightCells: 32 },
		{ widthPx: png.width, heightPx: png.height },
	);
	return img.render(width);
};

/**
 * Hybrid ANSI + Retina HD Kitty renderer:
 * - Pure <Plot> (or <Card><Plot/></Card> without siblings): renders the full Retina HD Kitty <Plot>.
 * - Dashboard / <Card> with siblings (<Metric>, <Switch>, <Slider>, <Divider>, etc.) around <Plot>:
 *   renders top/bottom siblings in crisp ANSI Flexbox (preserving all interactive controls!) and
 *   embeds the <Plot> itself as Retina HD Kitty Graphics right in place!
 */
const renderHybridHd = (
	compiled: CompiledJsx,
	scope: Scope,
	setters: Setters,
	theme: Theme,
	width: number,
	focusedId?: string,
): { lines: string[]; controls: InteractiveControl[] } | null => {
	if (!getCapabilities().images) return null;
	const plotNode = findFirstPlotNode(compiled.root);
	if (!plotNode) return null;

	const themeInput = piThemeToInput(theme);
	const ansiWidth = Math.max(24, width - 1);
	// Match layout.ts default 72-col editorial card width so ANSI sibling cards & HD Kitty <Plot> align edge-to-edge!
	const maxCols = Math.max(40, Math.min(ansiWidth, 72));

	// Walk down single-child vertical wrappers to find the container holding siblings + the plot slot
	let container: ElementNode = compiled.root;
	let outerTitleProp = container.props.title;
	while (isVerticalContainer(container.tag)) {
		const elChildren = container.children.filter((c): c is ElementNode => c.type === "element");
		if (elChildren.length === 1 && elChildren[0]!.tag !== "Plot" && isVerticalContainer(elChildren[0]!.tag)) {
			container = elChildren[0]!;
			if (container.props.title) outerTitleProp = container.props.title;
		} else {
			break;
		}
	}

	const elChildren = container.children.filter((c): c is ElementNode => c.type === "element");
	const plotSlotIdx = elChildren.findIndex((ch) => Boolean(findFirstPlotNode(ch)));
	const hasSiblings = elChildren.length > 1 || Boolean(outerTitleProp);

	const hdSvg = renderPlotElementToHdSvg(plotNode, scope, {
		width: Math.round(maxCols * 9),
		theme: themeInput,
	});
	const plotKittyLines = renderSvgToKittyLines(hdSvg, theme, width, maxCols);
	if (!plotKittyLines) return null;

	if (!hasSiblings || plotSlotIdx < 0) {
		return { lines: plotKittyLines, controls: [] };
	}

	const before = elChildren.slice(0, plotSlotIdx);
	const after = elChildren.slice(plotSlotIdx + 1);
	const lines: string[] = [];
	const controls: InteractiveControl[] = [];

	if (before.length > 0 || outerTitleProp) {
		const topRoot: ElementNode = {
			type: "element",
			tag: "root",
			id: `${compiled.root.id}-top`,
			props: {},
			children: [
				{
					type: "element",
					tag: "Card",
					id: `${container.id}-top-card`,
					props: outerTitleProp ? { title: outerTitleProp } : {},
					children: before,
				},
			],
		};
		const topRes = renderCompiledToLines({ ...compiled, root: topRoot }, scope, setters, ansiWidth, themeInput, focusedId);
		lines.push(...topRes.lines);
		controls.push(...topRes.controls);
	}

	lines.push(...plotKittyLines);

	if (after.length > 0) {
		const botRoot: ElementNode = {
			type: "element",
			tag: "root",
			id: `${compiled.root.id}-bot`,
			props: {},
			children: [
				{
					type: "element",
					tag: "Card",
					id: `${container.id}-bot-card`,
					props: {},
					children: after,
				},
			],
		};
		const botRes = renderCompiledToLines({ ...compiled, root: botRoot }, scope, setters, ansiWidth, themeInput, focusedId);
		lines.push(...botRes.lines);
		controls.push(...botRes.controls);
	}

	return { lines, controls };
};

const DEMOS: Record<string, { title: string; jsx: string }> = {
	weather: {
		title: "Seattle vs. Portland",
		jsx: `<Box flexDirection="column" gap={1}>
  <Box flexDirection="row" justifyContent="space-between">
    <Text bold>Seattle vs. Portland</Text>
    <Text dimColor>Sunday Forecast</Text>
  </Box>
  <Box flexDirection="row" gap={1}>
    <Card flexGrow={1}>
      <Text dimColor>Seattle, WA</Text>
      <Text bold>53°F  ·  Fog → Sun</Text>
      <Text dimColor>Low 38°F</Text>
      <Divider />
      <Box flexDirection="row" justifyContent="space-between">
        <Text dimColor>Rain chance</Text>
        <Text>2%</Text>
      </Box>
      <Box flexDirection="row" justifyContent="space-between">
        <Text dimColor>Best sun</Text>
        <Text>1–5 PM</Text>
      </Box>
    </Card>
    <Card flexGrow={1} borderColor="accent">
      <Box flexDirection="row" justifyContent="space-between">
        <Text dimColor>Portland, OR</Text>
        <Badge color="success">Edge</Badge>
      </Box>
      <Text bold color="accent">56°F  ·  Mostly sunny</Text>
      <Text dimColor>Low 39°F</Text>
      <Divider />
      <Box flexDirection="row" justifyContent="space-between">
        <Text dimColor>Rain chance</Text>
        <Text>3%</Text>
      </Box>
      <Box flexDirection="row" justifyContent="space-between">
        <Text dimColor>Best sun</Text>
        <Text>9 AM–5 PM</Text>
      </Box>
    </Card>
  </Box>
</Box>`,
	},
	sunset: {
		title: "Coastal Sunset Simulator",
		jsx: `const [day, setDay] = useState(172)
const bearing = round(270 + 30 * sin((day - 80) * 2 * PI / 365))
const sunX = round(map(bearing, 235, 305, 10, 94))
const sunY = round(22 - 12 * sin((day - 80) * 2 * PI / 365))
const season = bearing >= 285 ? "Summer · NW" : bearing <= 255 ? "Winter · SW" : "Equinox · Due W"

<Card gap={1}>
  <Box flexDirection="row" justifyContent="space-between">
    <Text bold>Coastal Sunset Horizon</Text>
    <Badge color="accent">{season}</Badge>
  </Box>
  <Slider label="Day of Year (scrub ←/→)" value={day} min={0} max={364} step={5} unit=" d" onChange={setDay} />
  <Box flexDirection="row" justifyContent="space-between">
    <Metric label="Bearing" value={\`\${bearing}°\`} color="accent" />
    <Metric label="Annual Swing" value="60° (240°–300°)" />
  </Box>
  <Canvas width={52} height={9}>
    <Arc cx={52} cy={28} r={42} startAngle={200} endAngle={340} color="dim" />
    <Circle cx={sunX} cy={sunY} r={5} fill color="accent" />
    <Line x1={0} y1={28} x2={103} y2={28} color="border" />
    <Line x1={sunX} y1={sunY + 5} x2={sunX} y2={28} color="muted" />
    <Label x={1} y={8} color="dim">240° SW</Label>
    <Label x={22} y={8} color="dim">270° W</Label>
    <Label x={43} y={8} color="accent">300° NW</Label>
  </Canvas>
</Card>`,
	},
	plot: {
		title: "Observable Plot Gallery (Terminal Grammar of Graphics)",
		jsx: `const [tab, setTab] = useState("layered")
const metrics = [
  { m: 1, rev: 18, base: 14, lo: 15, hi: 21 },
  { m: 2, rev: 24, base: 16, lo: 20, hi: 28 },
  { m: 3, rev: 22, base: 18, lo: 18, hi: 26 },
  { m: 4, rev: 31, base: 21, lo: 27, hi: 35 },
  { m: 5, rev: 39, base: 23, lo: 34, hi: 44 },
  { m: 6, rev: 46, base: 26, lo: 40, hi: 52 },
  { m: 7, rev: 53, base: 28, lo: 47, hi: 59 },
  { m: 8, rev: 62, base: 31, lo: 55, hi: 69 }
]
const deltas = [
  { team: "Core API", delta: 18.4, sign: "Gain" },
  { team: "Billing", delta: 11.2, sign: "Gain" },
  { team: "Search", delta: 6.5, sign: "Gain" },
  { team: "Mobile", delta: -4.2, sign: "Drop" },
  { team: "Legacy", delta: -13.8, sign: "Drop" }
]
const lat = [
  { svc: "Edge", ms: 12 }, { svc: "Edge", ms: 14 }, { svc: "Edge", ms: 15 }, { svc: "Edge", ms: 16 }, { svc: "Edge", ms: 18 }, { svc: "Edge", ms: 19 }, { svc: "Edge", ms: 21 }, { svc: "Edge", ms: 34 },
  { svc: "API", ms: 28 }, { svc: "API", ms: 31 }, { svc: "API", ms: 35 }, { svc: "API", ms: 38 }, { svc: "API", ms: 42 }, { svc: "API", ms: 45 }, { svc: "API", ms: 52 }, { svc: "API", ms: 79 },
  { svc: "Worker", ms: 44 }, { svc: "Worker", ms: 49 }, { svc: "Worker", ms: 56 }, { svc: "Worker", ms: 61 }, { svc: "Worker", ms: 68 }, { svc: "Worker", ms: 74 }, { svc: "Worker", ms: 85 }
]

<Card>
  <Tabs value={tab} onChange={setTab}>
    <Tab value="layered" label="Area + Line">
      <Plot data={metrics} title="ARR Forecast Band ($k)" height={12} grid y={{ prefix: "$", unit: "k", zero: true }} x={{ label: "Month" }}>
        <AreaY x="m" y1="lo" y2="hi" fill="accent" opacity={0.22} />
        <RuleY y={35} label="Target $35k" stroke="dim" />
        <LineY x="m" y="base" stroke="muted" name="Baseline" />
        <LineY x="m" y="rev" stroke="accent" name="Actual" marker />
      </Plot>
    </Tab>
    <Tab value="diverging" label="Diverging Bars">
      <Plot data={deltas} title="QoQ Efficiency Delta (%)" height={10} grid x={{ unit: "%" }} color={{ domain: ["Gain", "Drop"], range: ["#55b98a", "#e05a47"] }}>
        <RuleX x={0} solid />
        <BarX x="delta" y="team" fill="sign" sort={{ y: "-x" }} label />
      </Plot>
    </Tab>
    <Tab value="box" label="Tukey Boxplot">
      <Plot data={lat} title="P50 / IQR / Outliers (ms)" height={9} grid x={{ unit: "ms" }}>
        <BoxX x="ms" y="svc" fill="accent" />
      </Plot>
    </Tab>
  </Tabs>
</Card>`,
	},
	shapes: {
		title: "Terminal Shapes & Pixel Graphics",
		jsx: `const [freq, setFreq] = useState(2)
const [phase, setPhase] = useState(0)

<Box flexDirection="column" borderStyle="round" borderColor="teal" paddingX={2} paddingY={1} gap={1}>
  <Box flexDirection="row" justifyContent="space-between">
    <Text bold color="teal">Arbitrary Terminal Shapes · Braille + Half-Block Pixels</Text>
    <Text dimColor>2×4 sub-pixel &amp; 1×2 RGB</Text>
  </Box>
  <Box flexDirection="row" gap={2}>
    <Box flexDirection="column" flexGrow={1} gap={1}>
      <Text bold color="accent">Braille Vector Canvas (Circles, Arcs, Polylines)</Text>
      <Canvas width={36} height={9}>
        <Circle cx={18} cy={18} r={14} color="blue" />
        <Circle cx={30} cy={18} r={14} color="purple" />
        <Rect x={48} y={6} w={20} h={24} color="teal" />
        <Line x1={48} y1={6} x2={68} y2={30} color="warning" />
        <Line x1={68} y1={6} x2={48} y2={30} color="warning" />
        <Label x={6} y={4} color="blue" bold>A</Label>
        <Label x={18} y={4} color="purple" bold>B</Label>
        <Label x={11} y={4} color="text">A∩B</Label>
      </Canvas>
    </Box>
    <Box flexDirection="column" flexGrow={1} gap={1}>
      <Text bold color="warning">Half-Block Truecolor Pixel Canvas</Text>
      <PixelCanvas width={28} height={9}>
        <Rect x={0} y={0} w={28} h={10} fill="#142334" />
        <Rect x={0} y={10} w={28} h={8} fill="#0c1824" />
        <Circle cx={14} cy={9} r={4} fill="#f0b84b" />
        <Rect x={0} y={10} w={28} h={1} fill="#55c3c8" />
        <Label x={2} y={7} color="text" bold>Sunset RGB</Label>
      </PixelCanvas>
    </Box>
  </Box>
  <BarChart unit=" ms" data={[
    { label: "Yoga Layout", value: 0.4, color: "success" },
    { label: "Cell Paint", value: 0.6, color: "teal" },
    { label: "Stream Parse", value: 0.2, color: "accent" }
  ]} />
  <Slider label="Wave frequency" value={freq} min={1} max={5} step={1} unit="×" onChange={setFreq} />
  <Button onClick={() => setPhase((phase + 1) % 4)}>Shift Phase ({phase})</Button>
</Box>`,
	},
};

const SYSTEM_GUIDANCE = `
You have a \`ui\` tool that renders **progressive Ink-style JSX & rudimentary HTML+CSS directly inline inside the terminal** (Yoga Flexbox + 2D ANSI cell buffer — no browser needed).

Use \`ui\` when a visual layout, side-by-side comparison, architecture diagram, chart, geometry, or interactive simulator explains a concept much better than plain text.

Available primitives inside \`jsx\`:
- **Flexbox layout (Ink or HTML+CSS):** \`<Box>\`, \`<div>\`, \`<Row>\`, \`<Stack>\`, \`<Card title="...">\`, \`<Spacer />\`, \`<Newline />\`
  - Props / CSS \`style\`: \`flexDirection="row|column"\`, \`gap\`, \`padding\`, \`paddingX\`, \`paddingY\`, \`flexGrow\`, \`width\` (cells or \`"50%"\`), \`justifyContent\`, \`alignItems\`, \`position="absolute"\`, \`top/left/right/bottom\`, \`borderStyle="round|single|double|bold|dashed"\`, \`borderColor\`, \`backgroundColor\`
  - Semantic theme colors: \`accent\`, \`text\`, \`muted\`, \`dim\`, \`border\`, \`surface\`, \`success\`, \`warning\`, \`error\`, \`blue\`, \`teal\`, \`purple\`, plus any \`#rrggbb\` hex or named color.
- **Grammar of Graphics (\`<Plot>\` — Observable Plot style, PREFERRED for data charts):**
  Compose layered marks in shared data space inside \`<Plot data={rows} title="..." height={13} grid x={{...}} y={{...}} color={{scheme, legend}} fx="col" fy="col">\`. Child marks inherit \`data\` from \`<Plot>\` (or override via \`data={...}\`) and share auto-inferred linear/log/symlog/band/point scales, 1-2-5 nice ticks, margins, legends, and small-multiple facets:
  - \`<LineY x="col" y="col" stroke="seriesCol|color" window={3} marker mode="auto|box|braille" />\` (multi-series curves + moving avg)
  - \`<AreaY x="col" y="col" y1="lo" y2="hi" fill="seriesCol|color" stack offset="zero|normalize|center" opacity={0.25} />\` (confidence bands & stacked areas)
  - \`<BarX x="col" y="col" fill="col|color" stack grouped sort={{y:"-x"}} label />\` & \`<BarY x="col" y="col" fill="col|color" stack grouped sort={{x:"-y"}} />\` (fractional ⅛-block horizontal/vertical, diverging negative with \`color={{type:"threshold", domain:[0], range:["error","success"]}}\`, grouped, or 100% stacked bars)
  - \`<RectY x="col" binX thresholds={10} fill="col|color" />\` (instant histograms + stacked histograms!) & \`<RectX x1="s" x2="e" y="cat" />\` & \`<Rect x1={...} x2={...} tint />\`
  - \`<Dot x="col" y="col" stroke="col|color" r="sizeCol" symbol="catCol" mode="glyph|braille" />\` (scatterplots, bubble charts, strip plots)
  - \`<BoxX x="val" y="cat" fill="color" />\` & \`<BoxY x="cat" y="val" />\` (Tukey IQR box-and-whisker + median + outliers from raw observations!)
  - \`<Cell x="col" y="col" fill="valCol" label />\` (2D heatmaps / matrices with \`scheme="accent|viridis|blues|greens|warm|rdbu|redgreen"\`)
  - \`<RuleY y={0} label="target" />\` & \`<RuleX x={0} solid />\` (zero baselines & threshold annotations)
  - \`<TickX x="col" y="cat" />\` & \`<TickY y="col" x="cat" />\` (rug plots & bullet target ticks)
  - \`<Link x1="a" x2="b" y="cat" />\` (dumbbell connectors & slope charts)
  - \`<TextMark x={...} y={...} dx={1}>callout</TextMark>\` (data-space labels)
- **Typography, Diagrams & Tables:** \`<Text bold dimColor italic underline color="...">\`, \`<Metric label="..." value="..." sub="..." color="..." />\`, \`<Badge color="...">...</Badge>\`, \`<Divider title="..." />\`, \`<Progress value={...} max={100} label="..." />\`, \`<Sparkline data={[...]} />\`, \`<BarChart>\`, \`<LineChart>\`, \`<Timeline unit="ms" max={100} lanes={[{label, start, end, color?, note?}]} />\` (trace waterfalls & Gantt), \`<Flow steps={[{title, sub?, color?}]} />\` (architecture / pipeline diagrams), \`<Tree nodes={[{label, note?, color?, children?}]} />\` (dependency/file trees), \`<Heatmap>\`, \`<Table><Tr><Th>...</Th></Tr><Tr><Td>...</Td></Tr></Table>\`
- **Arbitrary Terminal Shapes:**
  - \`<Canvas width={50} height={10}>\` (2×4 Unicode Braille sub-pixel vector canvas — coords are \`0..(width*2-1)\` × \`0..(height*4-1)\`): \`<Line x1 y1 x2 y2 color />\`, \`<Circle cx cy r fill? color />\`, \`<Ellipse cx cy rx ry fill? color />\`, \`<Rect x y w h fill? color />\`, \`<Arc cx cy r startAngle endAngle color />\`, \`<Polyline points={[[x,y],...]} closed? color />\`, \`<Dot x y color />\`, \`<Label x y color bold?>...</Label>\` (cell coords)
  - \`<PixelCanvas width={32} height={8}>\` (1×2 full-RGB half-block \`▀\` pixel grid): \`<Rect x y w h fill />\`, \`<Circle cx cy r fill />\`, \`<Label x y color>...</Label>\`
- **Visual Taste (CRITICAL):**
  - Prefer \`<Card>\` (auto subtle \`surface\` fill + muted \`border\` + clean 2-cell horizontal padding) over loud colored wireframe boxes.
  - **Restraint:** 85% of the UI should be neutral \`text\` + \`muted\`/\`dim\` + quiet \`border\`. Use **at most 1 accent color** (plus \`success\`/\`error\` only for actual semantic deltas). Avoid neon rainbow colors, Atari block text, or nested borders inside borders.
  - **Compact density (1 row ≈ 24px):** Default width is capped to ~72 cells. Use \`flexDirection="row" justifyContent="space-between"\` for crisp key-value rows, \`paddingY={0}\`, and selective \`marginTop={1}\` instead of blanket \`gap={1}\`.
- **HD Kitty Graphics mode (Retina vector \`<Plot>\`):** Pass \`hd: true\` to \`ui({ jsx, hd: true })\` when high-DPI anti-aliased precision helps (smooth curves, translucent confidence ribbons, rounded bars, gradient colorbars). Streams in ANSI while tokens arrive, upgrades to Retina HD Kitty Graphics when settled in Ghostty/Herdr/Kitty/WezTerm, and auto-falls back to ANSI elsewhere. Press \`g\` inside \`/ui\` or \`/ui gallery\` to toggle ANSI ↔ HD Kitty live.
- **Interactive state (playable via \`/ui\` or \`Alt+U\`):** Put \`const [x, setX] = useState(init)\` and derived \`const y = ...\` lines at the top before JSX, then use \`<Slider label="..." value={x} min={0} max={100} step={1} onChange={setX} />\`, \`<Button onClick={() => setX(x + 1)}>...</Button>\`, \`<Checkbox label="..." checked={b} onChange={setB} />\`, \`<Switch />\`, \`<Tabs value={t} onChange={setT}><Tab value="a" label="A">...</Tab></Tabs>\`.
`.trim();

const makeSetters = (states: Array<{ name: string; setter: string }>, store: Scope): Setters => {
	const setters: Setters = {};
	for (const s of states) {
		setters[s.setter] = (next: unknown) => {
			store[s.name] = next;
		};
	}
	return setters;
};

class InkUiComponent implements Component {
	private cachedWidth?: number;
	private cachedLines?: string[];
	private jsx = "";
	private stateStore: Scope = {};
	private streaming = false;
	private expanded = false;
	private hd = false;
	private theme?: Theme;
	private id = "ui";

	update(opts: { id: string; jsx: string; stateStore: Scope; streaming: boolean; expanded: boolean; hd?: boolean; theme: Theme }): void {
		const nextHd = Boolean(opts.hd);
		const changed =
			this.jsx !== opts.jsx ||
			this.streaming !== opts.streaming ||
			this.expanded !== opts.expanded ||
			this.hd !== nextHd ||
			this.theme !== opts.theme ||
			this.id !== opts.id;
		this.id = opts.id;
		this.jsx = opts.jsx;
		this.stateStore = opts.stateStore;
		this.streaming = opts.streaming;
		this.expanded = opts.expanded;
		this.hd = nextHd;
		this.theme = opts.theme;
		if (changed) this.invalidate();
	}

	invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
	}

	render(width: number): string[] {
		if (this.cachedLines && this.cachedWidth === width) return this.cachedLines;
		this.cachedWidth = width;
		const theme = this.theme!;

		if (!this.jsx.trim()) {
			this.cachedLines = [truncateToWidth(theme.fg("dim", "◆ ui · streaming…"), width)];
			return this.cachedLines;
		}

		const compiled = compileStreamingJsx(this.jsx, this.id);
		const scope = computeScope(compiled, this.stateStore);
		const setters = makeSetters(compiled.states, this.stateStore);

		// When settled and hd=true on a Kitty/iTerm2-capable terminal, render Hybrid ANSI + Retina HD Kitty graphics!
		const hybrid =
			this.hd && !this.streaming ? renderHybridHd(compiled, scope, setters, theme, width) : null;
		const rendered = hybrid ?? renderCompiledToLines(compiled, scope, setters, Math.max(24, width - 1), piThemeToInput(theme));

		const out = [...rendered.lines];
		if (this.streaming) {
			const note =
				compiled.autoClosedCount > 0
					? `⋯ streaming progressively (${compiled.autoClosedCount} open ${compiled.autoClosedCount === 1 ? "tag" : "tags"} auto-closed)`
					: "⋯ streaming progressively";
			out.push(truncateToWidth(theme.fg("dim", note), width));
		} else if (rendered.controls.length > 0) {
			out.push(
				truncateToWidth(
					theme.fg("dim", `◆ ${rendered.controls.length} interactive ${rendered.controls.length === 1 ? "control" : "controls"} · /ui or Alt+U to interact`),
					width,
				),
			);
		}

		this.cachedLines = out;
		return out;
	}
}

export default function (pi: ExtensionAPI) {
	const entries: UiEntry[] = [];
	const stateById = new Map<string, Scope>();

	const getState = (id: string): Scope => {
		let s = stateById.get(id);
		if (!s) {
			s = {};
			stateById.set(id, s);
		}
		return s;
	};

	const upsertEntry = (id: string, jsx: string, title?: string): UiEntry => {
		const existing = entries.find((e) => e.id === id);
		if (existing) {
			existing.jsx = jsx;
			if (title) existing.title = title;
			return existing;
		}
		const entry: UiEntry = { id, title, jsx, state: getState(id) };
		entries.push(entry);
		return entry;
	};

	const rebuildFromSession = (ctx: ExtensionContext) => {
		entries.length = 0;
		for (const item of ctx.sessionManager.getBranch()) {
			if (item.type !== "message") continue;
			const msg = item.message as unknown as Record<string, unknown>;
			if (msg.role === "toolResult" && msg.toolName === "ui") {
				const details = msg.details as UiDetails | undefined;
				if (details?.jsx) {
					upsertEntry(details.id ?? `restored-${entries.length}`, details.jsx, details.title);
				}
			}
		}
	};

	pi.on("session_start", (_ev, ctx) => rebuildFromSession(ctx));
	pi.on("session_tree", (_ev, ctx) => rebuildFromSession(ctx));
	pi.on("session_switch", (_ev, ctx) => rebuildFromSession(ctx));

	pi.on("before_agent_start", async (event) => ({
		systemPrompt: `${event.systemPrompt}\n\n${SYSTEM_GUIDANCE}`,
	}));

	pi.registerTool({
		name: "ui",
		label: "UI",
		description:
			"Render progressive Ink-style JSX, rudimentary HTML+CSS (Yoga Flexbox), arbitrary Braille/half-block terminal shapes, BigText KPIs, and interactive useState controls inline inside the terminal.",
		parameters: Type.Object({
			title: Type.Optional(Type.String({ description: "Optional short title for the UI card" })),
			hd: Type.Optional(
				Type.Boolean({
					description:
						"When true on a Kitty/Ghostty/WezTerm terminal, upgrades the settled <Plot> to Retina HD vector graphics (streams in ANSI while tokens arrive; auto-falls back to ANSI elsewhere).",
				}),
			),
			jsx: Type.String({
				description:
					"Ink JSX or HTML+CSS markup (optionally preceded by `const [x, setX] = useState(init)` and derived `const` lines). Streams progressively as tokens arrive.",
			}),
		}),
		renderShell: "self",
		async execute(toolCallId, params) {
			const id = toolCallId || `ui-${Date.now().toString(36)}`;
			const entry = upsertEntry(id, params.jsx, params.title);
			entry.hd = params.hd;
			const compiled = compileStreamingJsx(params.jsx, id);
			return {
				content: [
					{
						type: "text",
						text: `Rendered inline UI${params.title ? ` "${params.title}"` : ""}${params.hd ? " [HD]" : ""} (${compiled.states.length} reactive state vars).`,
					},
				],
				details: { id, title: params.title, jsx: params.jsx, hd: params.hd } satisfies UiDetails,
			};
		},
		renderCall(args, theme, context) {
			// Single owner of the rendered card: streams progressively while argsComplete=false,
			// then settles seamlessly in place with zero duplication or flicker.
			const comp = (context.lastComponent as InkUiComponent | undefined) ?? new InkUiComponent();
			const jsx = typeof args?.jsx === "string" ? args.jsx : "";
			const id = context.toolCallId || "streaming";
			const settled = Boolean(context.argsComplete || context.executionStarted || (context.state as Record<string, unknown>)?.settled);
			if (context.state && typeof context.state === "object") {
				(context.state as Record<string, unknown>).callComp = comp;
			}
			comp.update({
				id,
				jsx,
				stateStore: getState(id),
				streaming: !settled,
				expanded: Boolean(context.expanded),
				hd: Boolean(args?.hd),
				theme,
			});
			return comp;
		},
		renderResult(result, { expanded }, theme, context) {
			// renderCall already owns the visual when args.jsx is present — mark settled so /reload never leaves "streaming…" behind!
			if (typeof context.args?.jsx === "string" && context.args.jsx.trim()) {
				const st = context.state as Record<string, unknown> | undefined;
				if (st) {
					st.settled = true;
					const callComp = st.callComp as InkUiComponent | undefined;
					if (callComp) {
						const details = result.details as UiDetails | undefined;
						const id = details?.id ?? context.toolCallId ?? "ui";
						callComp.update({
							id,
							jsx: context.args.jsx,
							stateStore: getState(id),
							streaming: false,
							expanded,
							hd: Boolean(details?.hd ?? context.args?.hd),
							theme,
						});
					}
				}
				return new Container();
			}
			const details = result.details as UiDetails | undefined;
			const jsx = details?.jsx ?? "";
			const id = details?.id ?? context.toolCallId ?? "ui";
			const comp = (context.lastComponent as InkUiComponent | undefined) ?? new InkUiComponent();
			comp.update({
				id,
				jsx,
				stateStore: getState(id),
				streaming: false,
				expanded,
				hd: Boolean(details?.hd),
				theme,
			});
			return comp;
		},
	});

	const openInteractiveStage = async (
		ctx: ExtensionContext,
		initialItems: UiEntry[],
		options?: { streamDemo?: boolean },
	) => {
		if (ctx.mode !== "tui") {
			ctx.ui.notify("/ui requires interactive TUI mode", "warning");
			return;
		}
		if (initialItems.length === 0) {
			ctx.ui.notify("No UI blocks yet — ask Pi to render a concept or run /ui demo sunset", "info");
			return;
		}

		await ctx.ui.custom<void>((tui, theme, _kb, done) => {
			let itemIdx = initialItems.length - 1;
			let focusIdx = 0;
			let showRaw = false;
			let hdMode = Boolean(initialItems[itemIdx]?.hd);
			const canHd = Boolean(getCapabilities().images);
			let controls: InteractiveControl[] = [];
			let cachedWidth: number | undefined;
			let cachedLines: string[] | undefined;

			// Optional live token-by-token progressive streaming demo!
			const targetEntry = initialItems[itemIdx]!;
			const fullSource = targetEntry.jsx;
			let streamPos = options?.streamDemo ? 0 : fullSource.length;
			let streamTimer: ReturnType<typeof setInterval> | null = null;

			const invalidate = () => {
				cachedWidth = undefined;
				cachedLines = undefined;
			};

			if (options?.streamDemo) {
				streamTimer = setInterval(() => {
					streamPos = Math.min(fullSource.length, streamPos + 16);
					if (streamPos >= fullSource.length && streamTimer) {
						clearInterval(streamTimer);
						streamTimer = null;
					}
					invalidate();
					tui.requestRender();
				}, 35);
			}

			const cleanupAndDone = () => {
				if (streamTimer) {
					clearInterval(streamTimer);
					streamTimer = null;
				}
				done(undefined);
			};

			return {
				render(width: number): string[] {
					if (cachedLines && cachedWidth === width) return cachedLines;
					cachedWidth = width;

					const entry = initialItems[itemIdx]!;
					const activeJsx = options?.streamDemo && itemIdx === initialItems.length - 1 ? fullSource.slice(0, streamPos) : entry.jsx;
					const isStreaming = Boolean(options?.streamDemo && streamPos < fullSource.length && itemIdx === initialItems.length - 1);

					const compiled = compileStreamingJsx(activeJsx, entry.id);
					const scope = computeScope(compiled, entry.state);
					const setters = makeSetters(compiled.states, entry.state);

					// First pass to discover controls for current focus ID
					const themeInput = piThemeToInput(theme);
					const probe = renderCompiledToLines(compiled, scope, setters, Math.max(24, width - 2), themeInput);
					controls = probe.controls;
					if (controls.length > 0) focusIdx = ((focusIdx % controls.length) + controls.length) % controls.length;
					const focusedId = controls[focusIdx]?.id;

					const rendered =
						focusedId !== undefined
							? renderCompiledToLines(compiled, scope, setters, Math.max(24, width - 2), themeInput, focusedId)
							: probe;
					controls = rendered.controls;

					const lines: string[] = [];
					const headerTitle = entry.title ?? `UI #${itemIdx + 1}`;
					const streamBadge = isStreaming
						? theme.fg("warning", ` · streaming ${Math.round((streamPos / Math.max(1, fullSource.length)) * 100)}% (${compiled.autoClosedCount} auto-closed)`)
						: hdMode && canHd
							? theme.fg("success", " · HD Kitty")
							: "";
					const nav = initialItems.length > 1 ? theme.fg("dim", ` [${itemIdx + 1}/${initialItems.length}]`) : "";
					lines.push(truncateToWidth(theme.fg("accent", theme.bold(`◆ ${headerTitle}`)) + nav + streamBadge, width));
					lines.push("");
					const hdHybrid =
						hdMode && canHd && !isStreaming ? renderHybridHd(compiled, scope, setters, theme, width, focusedId) : null;
					if (hdHybrid) {
						controls = hdHybrid.controls.length > 0 ? hdHybrid.controls : controls;
						for (const l of hdHybrid.lines) lines.push(l);
					} else {
						for (const l of rendered.lines) lines.push(truncateToWidth(l, width));
					}

					if (showRaw) {
						lines.push("");
						lines.push(truncateToWidth(theme.fg("dim", `─── raw jsx (${activeJsx.length} chars) ───`), width));
						for (const l of activeJsx.split("\n").slice(-16)) {
							lines.push(truncateToWidth(theme.fg("muted", l), width));
						}
					}

					lines.push("");
					const hints = [
						controls.length > 0 ? "↑/↓/Tab focus" : null,
						controls.some((c) => c.adjust) ? "←/→ scrub" : null,
						controls.length > 0 ? "Enter/Space act" : null,
						initialItems.length > 1 ? "[/] switch UI" : null,
						canHd ? (hdMode ? "g ANSI" : "g HD Kitty") : null,
						"r raw JSX",
						"Esc close",
					]
						.filter(Boolean)
						.join(" · ");
					lines.push(truncateToWidth(theme.fg("dim", hints), width));

					cachedLines = lines;
					return lines;
				},

				handleInput(data: string): void {
					if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")) || data === "q") {
						cleanupAndDone();
						return;
					}
					if (data === "r" || data === "R") {
						showRaw = !showRaw;
					} else if ((data === "g" || data === "G") && canHd) {
						hdMode = !hdMode;
					} else if (data === "[" && initialItems.length > 1) {
						itemIdx = (itemIdx - 1 + initialItems.length) % initialItems.length;
						focusIdx = 0;
					} else if (data === "]" && initialItems.length > 1) {
						itemIdx = (itemIdx + 1) % initialItems.length;
						focusIdx = 0;
					} else if ((matchesKey(data, Key.tab) || matchesKey(data, Key.down) || data === "j") && controls.length > 0) {
						focusIdx = (focusIdx + 1) % controls.length;
					} else if ((matchesKey(data, Key.shift("tab")) || matchesKey(data, Key.up) || data === "k") && controls.length > 0) {
						focusIdx = (focusIdx - 1 + controls.length) % controls.length;
					} else if (matchesKey(data, Key.left) || data === "h") {
						controls[focusIdx]?.adjust?.(-1);
					} else if (matchesKey(data, Key.right) || data === "l") {
						controls[focusIdx]?.adjust?.(1);
					} else if (matchesKey(data, Key.shift("left"))) {
						controls[focusIdx]?.adjust?.(-5);
					} else if (matchesKey(data, Key.shift("right"))) {
						controls[focusIdx]?.adjust?.(5);
					} else if (matchesKey(data, Key.enter) || data === " ") {
						controls[focusIdx]?.activate();
					} else {
						return;
					}
					invalidate();
					tui.requestRender();
				},

				invalidate,
			};
		});
	};

	pi.registerCommand("ui", {
		description: "Interact with inline JSX UIs, browse the full gallery (/ui gallery), or run a streaming demo (/ui demo [plot|weather|sunset|shapes])",
		handler: async (args, ctx) => {
			const parts = args.trim().split(/\s+/).filter(Boolean);
			if (parts[0] === "gallery") {
				const filter = (parts[1] ?? "").toLowerCase();
				const matched = filter
					? GALLERY.filter((g) => g.id.includes(filter) || g.category.toLowerCase().includes(filter) || g.title.toLowerCase().includes(filter))
					: GALLERY;
				const galleryEntries: UiEntry[] = (matched.length > 0 ? matched : GALLERY).map((g) => ({
					id: `gallery-${g.id}`,
					title: `[${g.category}] ${g.title}`,
					jsx: g.jsx,
					state: getState(`gallery-${g.id}`),
				}));
				await openInteractiveStage(ctx, galleryEntries);
				return;
			}
			if (parts[0] === "demo") {
				const key = (parts[1] ?? "sunset").toLowerCase();
				const demo = DEMOS[key] ?? DEMOS.sunset!;
				const id = `demo-${key}-${Date.now().toString(36)}`;
				const entry = upsertEntry(id, demo.jsx, demo.title);
				await openInteractiveStage(ctx, [entry], { streamDemo: true });
				return;
			}
			await openInteractiveStage(ctx, entries);
		},
	});

	pi.registerShortcut("alt+u", {
		description: "Interact with latest inline UI",
		handler: async (ctx) => {
			await openInteractiveStage(ctx, entries);
		},
	});
}
