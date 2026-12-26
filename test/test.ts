/**
 * Standalone Zero-Shim Test Suite — powered directly by gallery.ts!
 * Run with: node test.ts
 */

import assert from "node:assert/strict";
import { compileStreamingJsx, computeScope } from "../src/core/compiler.ts";
import { evalExpr, type Scope } from "../src/core/expr.ts";
import { computeKittyRows, detectKittySupport, encodeKittyImage, svgToPng } from "../src/core/kitty.ts";
import { renderCompiledToLines, renderJsx } from "../src/core/layout.ts";
import { getThemePalette } from "../src/core/style.ts";
import { stripAnsi, truncateToWidth, visibleWidth, wrapText } from "../src/core/text.ts";
import { GALLERY } from "../src/gallery.ts";
import { renderJsxToHdSvg } from "../src/plot/hd-svg.ts";
import {
	createBandScale,
	createColorScale,
	createContinuousScale,
	formatTickSet,
	formatTimeTicks,
	generateLinearTicks,
	generateLogTicks,
	generateTimeTicks,
	isTimeSeriesValues,
	niceDomain,
	parseTimeValue,
} from "../src/plot/scales.ts";
import { applyBin, applyGroup, applyWindow, computeBoxStats, computeStack } from "../src/plot/transforms.ts";

// 1. Standalone text utilities (zero @earendil-works/pi-tui dependency!)
{
	assert.equal(visibleWidth("hello"), 5);
	assert.equal(visibleWidth("\x1b[38;2;227;166;74mhello\x1b[0m"), 5);
	assert.equal(visibleWidth("中文"), 4);
	assert.equal(stripAnsi(truncateToWidth("\x1b[1mhello world\x1b[0m", 8, "…")), "hello w…");
	assert.deepEqual(wrapText("alpha beta gamma", 10), ["alpha beta", "gamma"]);
}

// 2. Expression sandbox: arrows, .map, .filter, spread
{
	assert.deepEqual(evalExpr("[14, 18, 21].map((ms) => ({ ms }))"), [{ ms: 14 }, { ms: 18 }, { ms: 21 }]);
	assert.deepEqual(evalExpr("[1, 5, 10, 20].filter(x => x >= 10).map((x, i) => x + i)"), [10, 21]);
	assert.deepEqual(evalExpr("[...[1, 2], ...[3, 4]]"), [1, 2, 3, 4]);
	assert.deepEqual(evalExpr("({ ...{ a: 1 }, b: 2 })"), { a: 1, b: 2 });

	// User-defined arrow functions stored in scope (callable inside .map() & template literals)
	const fnScope: Scope = { unit: "C" };
	fnScope.toUnit = evalExpr('(f) => unit === "C" ? Math.round(((f - 32) * 5 / 9) * 10) / 10 : f', fnScope);
	assert.equal(evalExpr("toUnit(32)", fnScope), 0);
	assert.equal(evalExpr("toUnit(83.8)", fnScope), 28.8);
	assert.equal(evalExpr("`${toUnit(54.0)}°C`", fnScope), "12.2°C");
	const mapped = evalExpr("[{ m: 'Jan', h: 42.3 }].map((d) => ({ m: d.m, h: toUnit(d.h) }))", fnScope) as Array<{ h: number }>;
	assert.equal(mapped[0]!.h, 5.7);
}

// 3. Scale & transform math
{
	assert.deepEqual(niceDomain(3, 97, 5), [0, 100]);
	assert.deepEqual(niceDomain(-13.8, 18.4, 5), [-15, 20]);
	assert.ok(generateLinearTicks(0, 100, 5).includes(0));
	assert.deepEqual(generateLogTicks(1, 10000, 10), [1, 10, 100, 1000, 10000]);
	assert.deepEqual(formatTickSet([10, 100, 1000, 100000, 1000000]), ["10", "100", "1k", "100k", "1M"]);
	assert.deepEqual(formatTickSet([1998, 2000, 2002]), ["1998", "2000", "2002"]);
	assert.deepEqual(formatTickSet([0, 0.25, 0.5, 0.75, 1], { prefix: "$" }), ["$0.00", "$0.25", "$0.50", "$0.75", "$1.00"]);
	assert.deepEqual(formatTickSet([0, 0.5, 1], { percent: true }), ["0%", "50%", "100%"]);

	// Time scale unit checks
	assert.equal(parseTimeValue("2026-01-01"), Date.UTC(2026, 0, 1));
	assert.equal(parseTimeValue("Q1"), undefined);
	assert.equal(isTimeSeriesValues(["2026-01-01", "2026-02-01", "2026-03-01"]), true);
	assert.equal(isTimeSeriesValues(["Q1", "Q2", "Q3"]), false);
	const tTicks = generateTimeTicks(Date.UTC(2026, 0, 1), Date.UTC(2026, 5, 1), 6);
	assert.ok(tTicks.length >= 4);
	assert.ok(formatTimeTicks(tTicks).includes("Feb"));

	const band = createBandScale(["A", "B", "C"], [0, 30], { padding: 0.1 });
	assert.ok(band.cells("A")!.start < band.cells("B")!.start);

	const lin = createContinuousScale([-10, 42], [10, 0], { zero: true, nice: true });
	assert.ok(lin.domain[0] <= -10 && lin.domain[1] >= 42);

	const pal = getThemePalette();
	const div = createColorScale([-5, 0, 10], pal, { scheme: "rdbu" });
	assert.equal(div.kind, "diverging");

	const thresh = createColorScale([-4, 0, 8], pal, { type: "threshold", domain: [0], range: ["error", "success"] });
	assert.equal(thresh.apply(-4), pal.error);
	assert.equal(thresh.apply(8), pal.success);

	const rows = [1, 2, 2, 3, 5, 7, 8, 9, 10, 10, 11, 14].map((v) => ({ v }));
	const bins = applyBin(rows, { field: "v", thresholds: 5, axis: "x" });
	assert.equal(bins.reduce((a, b) => a + b.count, 0), rows.length);

	const grouped = applyGroup([{ k: "a", x: 10 }, { k: "a", x: 20 }, { k: "b", x: 5 }], {
		keyField: "k",
		valueField: "x",
		reduce: "sum",
		outputField: "x",
	});
	assert.equal(grouped.find((r) => r.k === "a")?.x, 30);

	const st = computeStack(["q1", "q1", "q1"], [10, 15, -8], "zero");
	assert.deepEqual(st.map((s) => [s.v1, s.v2]), [[0, 10], [10, 25], [-8, 0]]);
	assert.equal(computeStack(["q1", "q1"], [25, 75], "normalize")[1]!.v2, 1);
	assert.equal(applyWindow([10, 20, 30, 40, 50], 3, "mean")[2], 30);

	const box = computeBoxStats("API", [10, 12, 13, 14, 15, 16, 17, 50]);
	assert.deepEqual(box?.outliers, [50]);
	assert.equal(box?.median, 14.5);
}

// 4. Gallery-as-Tests: every gallery archetype × 3 widths + strict width bounds + custom assertions + prefix-safety + SVG
let totalRenders = 0;
let totalPrefixes = 0;

for (const item of GALLERY) {
	for (const w of [52, 76, 110]) {
		const res = renderJsx(item.jsx, { width: w, id: item.id });
		totalRenders++;
		assert.ok(res.lines.length >= 4, `[${item.id}] @${w} rendered too few lines (${res.lines.length})`);

		for (let li = 0; li < res.lines.length; li++) {
			const lw = visibleWidth(res.lines[li]!);
			assert.ok(lw <= w, `[${item.id}] @${w} line ${li} overflowed width (${lw} > ${w})`);
		}

		// Run structural assertions at standard 76-col width (and 110)
		if (w >= 76 && item.assert) {
			const plain = res.lines.map(stripAnsi).join("\n");
			try {
				item.assert({ plain, lines: res.lines, width: w });
			} catch (err) {
				throw new Error(`[${item.id}] @${w} assertion failed: ${(err as Error).message}\n${plain}`);
			}
		}

		// Verify crisp SVG export at 76 cols
		if (w === 76) {
			const svg = res.buffer.toSvg();
			assert.ok(svg.startsWith("<svg ") && svg.endsWith("</svg>"), `[${item.id}] invalid SVG output`);
		}
	}

	// Streaming prefix-safety (sample every 19 chars across entire JSX source)
	const step = Math.max(11, Math.floor(item.jsx.length / 25));
	for (let k = 0; k <= item.jsx.length; k += step) {
		const compiled = compileStreamingJsx(item.jsx.slice(0, k), item.id);
		const scope = computeScope(compiled);
		const res = renderCompiledToLines(compiled, scope, 76);
		assert.ok(Array.isArray(res.lines));
		totalPrefixes++;
	}
}

// 5. Verify light theme palette, True HD Vector SVG, and Kitty Graphics protocol encoding
{
	const res = renderJsx(GALLERY[0]!.jsx, { width: 76, theme: { appearance: "light" } });
	assert.ok(res.lines.length >= 10);

	for (const item of GALLERY) {
		const hdSvg = renderJsxToHdSvg(item.jsx, { width: 680 });
		assert.ok(hdSvg.startsWith("<svg") && hdSvg.includes("</svg>"), `HD SVG failed for "${item.id}"`);
	}

	assert.equal(detectKittySupport({ TERM_PROGRAM: "ghostty" }), true);
	assert.equal(detectKittySupport({ TERM_PROGRAM: "Apple_Terminal" }), false);
	const sampleHdSvg = renderJsxToHdSvg(GALLERY[0]!.jsx, { width: 640 });
	const samplePng = svgToPng(sampleHdSvg, { scale: 2 });
	if (samplePng) {
		assert.ok(samplePng.width >= 640 && samplePng.height > 100);
		const kittySeq = encodeKittyImage(samplePng.data, { cols: 76, rows: computeKittyRows(samplePng.width, samplePng.height, 76) });
		assert.ok(kittySeq.startsWith("\x1b_Ga=T,f=100,t=d,q=2,c=76,r="));
		assert.ok(kittySeq.endsWith("\x1b\\"));
	}
}

// 6. Real-world regressions: multi-line chained const, literal band RuleX, zero-height stacked bar skip, RuleY preserving data
{
	const chainedSrc = `
const daily = [
  { d: "12-01", a: 100, b: 0, n: 50 },
  { d: "12-02", a: 80, b: 20, n: 10 },
  { d: "12-03", a: 0, b: 40, n: 80 },
];
const long = daily.flatMap((r) => [
  { d: r.d, k: "v1", v: r.a },
  { d: r.d, k: "v2", v: r.b },
]);
const filtered = daily
  .filter((r) => r.n >= 20)
  .map((r) => ({ d: r.d, cpv: Math.round(((r.a + r.b) / r.n) * 100) / 100 }));
<Plot data={long} height={8} grid y={{ zero: true }} color={{ domain: ["v1", "v2"], range: ["#8b949e", "#22c55e"] }}>
  <BarY x="d" y="v" fill="k" stack />
  <RuleX x="12-02" label="cutover" />
</Plot>
`;
	const compiled = compileStreamingJsx(chainedSrc);
	const scope = computeScope(compiled);
	const filtered = scope.filtered as Array<{ d: string; cpv: number }>;
	assert.equal(filtered.length, 2, "Multi-line chained const (.filter/.map) must parse completely");
	assert.equal(filtered[0]!.cpv, 2);
	assert.equal(filtered[1]!.cpv, 0.5);

	const ansi = renderJsx(chainedSrc, { width: 76 }).lines.map(stripAnsi).join("\n");
	assert.ok(!ansi.includes(".filter("), "Chained const must not leak into JSX output");
	assert.ok(ansi.includes("cutover"), "Literal band RuleX label must render in ANSI");

	const hdSvg = renderJsxToHdSvg(chainedSrc, { width: 640 });
	assert.ok(hdSvg.includes("cutover"), "Literal band RuleX label must render in HD SVG");
	// 4 non-zero bar segments (12-01 v1, 12-02 v1, 12-02 v2, 12-03 v2) — zero-height segments (12-01 v2=0, 12-03 v1=0) must be skipped!
	const barRects = hdSvg.match(/<rect x="[^"]+" y="[^"]+" width="[^"]+" height="[^"]+" rx="0" fill="[^"]+"\/>/g) ?? [];
	assert.equal(barRects.length, 4, `Expected 4 non-zero stacked bar rects (got ${barRects.length})`);

	// RuleY declared AFTER Dot must not erase Dot glyph in ANSI
	const ruleAfterDotSrc = `
const pts = [{ d: "A", v: 0.5 }, { d: "B", v: 0.5 }, { d: "C", v: 0.5 }];
<Plot data={pts} height={8} y={{ domain: [0, 1] }}>
  <Dot x="d" y="v" stroke="#22c55e" />
  <RuleY y={0.5} label="avg" />
</Plot>`;
	const radPlain = renderJsx(ruleAfterDotSrc, { width: 60 }).lines.map(stripAnsi).join("\n");
	assert.ok(radPlain.includes("●"), "RuleY declared after Dot must preserve Dot glyphs");
	assert.ok(radPlain.includes("avg"), "RuleY label must remain visible");
}

// 7. Expression upgrades (??, ?., .reduce(), /* block comments */, nested templates) + ugly-data edge cases & fuzzing
{
	assert.equal(evalExpr("0 ?? 99"), 0);
	assert.equal(evalExpr("null ?? 99"), 99);
	assert.equal(evalExpr("missing ?? 'ok'"), "ok");
	assert.equal(evalExpr("obj?.a?.b", { obj: { a: { b: 42 } } }), 42);
	assert.equal(evalExpr("obj?.nope?.b", { obj: { a: 1 } }), undefined);
	assert.equal(evalExpr("arr?.[1]", { arr: [10, 20, 30] }), 20);
	assert.equal(evalExpr("arr.reduce((s, x) => s + x, 0)", { arr: [1, 2, 3, 4] }), 10);

	const commentChain = `
/* leading comment */
const nums = [1, 2, 3, 4]
  /* inline chain comment */
  .filter((n) => n > 1)
  .map((n) => n * 10);
const total = nums.reduce((a, b) => a + b, 0);
const msg = \`sum=\${total ?? 0}\`;
<Card><Text>{msg}</Text></Card>
`;
	const ccPlain = renderJsx(commentChain, { width: 60 }).lines.map(stripAnsi).join("\n");
	assert.ok(ccPlain.includes("sum=90"), `Expected sum=90, got:\n${ccPlain}`);

	// Ugly data: empty arrays, single point, all-zero stacks, negative values, NaN/null gaps, 32 dense bands
	const uglySpecs = [
		`const d = []; <Plot data={d} height={8}><BarY x="k" y="v" /></Plot>`,
		`const d = []; <Plot data={d} height={8}><LineY x="x" y="y" /><Dot x="x" y="y" /></Plot>`,
		`const d = [{ k: "only", v: 0 }]; <Plot data={d} height={8}><BarY x="k" y="v" /></Plot>`,
		`const d = [{ x: 1, y: 5 }]; <Plot data={d} height={8}><LineY x="x" y="y" /><Dot x="x" y="y" /></Plot>`,
		`const d = [{ c: "A", v: 0 }, { c: "A", v: 0 }, { c: "B", v: -12 }, { c: "C", v: null }]; <Plot data={d} height={8}><BarY x="c" y="v" /></Plot>`,
		`const d = range(1, 33).map((i) => ({ d: \`D\${i}\`, a: i % 5 === 0 ? 0 : i * 3, b: i > 16 ? i : 0 }));
		const rows = d.flatMap((r) => [{ d: r.d, s: "a", v: r.a }, { d: r.d, s: "b", v: r.b }]);
		<Plot data={rows} height={9} grid y={{ zero: true }}><BarY x="d" y="v" fill="s" stack /><RuleX x="D16" label="half" /></Plot>`,
		`const d = [{ g: "A", v: 10 }, { g: "A", v: 10 }, { g: "A", v: 10 }]; <Plot data={d} height={8}><BoxX x="v" y="g" /></Plot>`,
		`const d = [{ x: "A", y: "1", v: 0 }]; <Plot data={d} height={6}><Cell x="x" y="y" fill="v" label /></Plot>`,
	];
	for (let i = 0; i < uglySpecs.length; i++) {
		const spec = uglySpecs[i]!;
		for (const w of [48, 76, 110]) {
			const r = renderJsx(spec, { width: w });
			for (const line of r.lines) {
				assert.ok(visibleWidth(line) <= w, `Ugly spec #${i} overflowed width ${w}`);
			}
			const ansiSvg = r.buffer.toSvg();
			assert.ok(ansiSvg.startsWith("<svg") && ansiSvg.endsWith("</svg>"));
		}
		const hdSvg = renderJsxToHdSvg(spec, { width: 640 });
		assert.ok(hdSvg.startsWith("<svg") && hdSvg.includes("</svg>"), `Ugly spec #${i} HD SVG failed`);
	}

	// Deterministic pseudo-random fuzzing across 30 generated specs
	let seed = 1337;
	const rand = () => {
		seed = (seed * 1664525 + 1013904223) >>> 0;
		return seed / 0x100000000;
	};
	const markTypes = ["BarY", "BarX", "LineY", "AreaY", "Dot"] as const;
	for (let t = 0; t < 30; t++) {
		const mark = markTypes[t % markTypes.length]!;
		const n = Math.floor(rand() * 25); // includes n=0 and n=1
		const useNeg = rand() > 0.5;
		const rows = Array.from({ length: n }, (_, i) => ({
			k: mark === "LineY" || mark === "AreaY" || mark === "Dot" ? i : `C${i}`,
			v: rand() < 0.15 ? 0 : Math.round((rand() * 100 - (useNeg ? 40 : 0)) * 10) / 10,
			g: i % 2 === 0 ? "A" : "B",
		}));
		const isHoriz = mark === "BarX";
		const attrs = isHoriz ? `x="v" y="k" fill="g"` : `x="k" y="v" ${mark === "LineY" || mark === "Dot" ? 'stroke="g"' : 'fill="g"'}`;
		const src = `const d = ${JSON.stringify(rows)}; <Plot data={d} height={9} grid><${mark} ${attrs} /></Plot>`;
		const res = renderJsx(src, { width: 72 });
		for (const line of res.lines) assert.ok(visibleWidth(line) <= 72, `Fuzz #${t} (${mark}, n=${n}) overflowed`);
		const hd = renderJsxToHdSvg(src, { width: 600 });
		assert.ok(hd.startsWith("<svg") && hd.includes("</svg>"), `Fuzz #${t} (${mark}, n=${n}) HD SVG failed`);
	}
}

console.log(
	`PASS: text, expr, scales, transforms, ${GALLERY.length} gallery archetypes (${totalRenders} width renders, ${totalPrefixes} streaming prefixes, ugly-data & 30 fuzz specs, ANSI & HD Vector SVG export, Kitty Graphics, light/dark themes)!`,
);
