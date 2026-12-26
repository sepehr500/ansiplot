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

console.log(
	`PASS: text, expr, scales, transforms, ${GALLERY.length} gallery archetypes (${totalRenders} width renders, ${totalPrefixes} streaming prefixes, ANSI & HD Vector SVG export, Kitty Graphics, light/dark themes)!`,
);
