/**
 * Property-Based Test Suite for ansiplot (powered by fast-check).
 *
 * Hammers pure invariants across scales, transforms, expression sandbox, streaming JSX
 * prefix safety, and BOTH ANSI + Retina HD Vector SVG <Plot> painters with automatic shrinking.
 */

import assert from "node:assert/strict";
import * as fc from "fast-check";
import {
	applyBin,
	compileStreamingJsx,
	computeBoxStats,
	computeScope,
	computeStack,
	createBandScale,
	createContinuousScale,
	evalExpr,
	renderCompiledToLines,
	renderJsx,
	renderJsxToHdSvg,
	visibleWidth,
} from "../src/index.ts";

const hasBadSvgNumbers = (svg: string): boolean =>
	/(?:^|[\s="',(:-])(?:NaN|Infinity|-Infinity)(?:[\s="'),;]|$)/.test(svg);

let totalChecks = 0;

// ---------- P1: Scale Math Invariants ----------

// P1a: Linear & symlog scales are finite, monotonic, have non-empty finite ticks, and invert(apply(x)) ≈ x
fc.assert(
	fc.property(
		fc.constantFrom<"linear" | "symlog">("linear", "symlog"),
		fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true }),
		fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true }),
		fc.integer({ min: 0, max: 50 }),
		fc.integer({ min: 10, max: 300 }),
		fc.boolean(),
		(type, a, b, r0, span, nice) => {
			const lo = Math.min(a, b);
			const hi = Math.max(a, b) === lo ? lo + 1 : Math.max(a, b);
			const scale = createContinuousScale([lo, hi], [r0, r0 + span], { type, nice });
			const pLo = scale.apply(lo);
			const pMid = scale.apply((lo + hi) / 2);
			const pHi = scale.apply(hi);
			assert.ok(Number.isFinite(pLo) && Number.isFinite(pMid) && Number.isFinite(pHi));
			assert.ok(pLo <= pMid + 1e-6 && pMid <= pHi + 1e-6, `Non-monotonic ${type}: ${pLo} ${pMid} ${pHi}`);

			// Round-trip invert(apply(x)) ≈ x
			const x = lo + (hi - lo) * 0.37;
			const rt = scale.invert(scale.apply(x));
			const tol = Math.max(1e-3, Math.abs(hi - lo) * 1e-4);
			assert.ok(Math.abs(rt - x) <= tol, `Invert drift on ${type}: got ${rt}, expected ${x}`);

			const ticks = scale.ticks(5);
			assert.ok(ticks.length >= 1 && ticks.every(Number.isFinite));
		},
	),
	{ numRuns: 150 },
);

// P1b: Log scale stays strictly finite & monotonic across multi-decade positive domains
fc.assert(
	fc.property(
		fc.double({ min: 1e-3, max: 1e5, noNaN: true, noDefaultInfinity: true }),
		fc.double({ min: 2, max: 1e5, noNaN: true, noDefaultInfinity: true }),
		fc.integer({ min: 20, max: 200 }),
		(lo, mult, span) => {
			const hi = lo * mult;
			const scale = createContinuousScale([lo, hi], [0, span], { type: "log" });
			const p0 = scale.apply(lo);
			const pm = scale.apply(Math.sqrt(lo * hi));
			const p1 = scale.apply(hi);
			assert.ok(Number.isFinite(p0) && Number.isFinite(pm) && Number.isFinite(p1));
			assert.ok(p0 <= pm + 1e-6 && pm <= p1 + 1e-6);
			const ticks = scale.ticks();
			assert.ok(ticks.length >= 1 && ticks.every((t) => Number.isFinite(t) && t > 0));
		},
	),
	{ numRuns: 100 },
);

// P1c: Time scale handles arbitrary UTC epoch ranges cleanly
fc.assert(
	fc.property(
		fc.integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2035, 0, 1) }),
		fc.integer({ min: 60_000, max: 10 * 365 * 86_400_000 }),
		fc.integer({ min: 20, max: 200 }),
		(t0, dt, span) => {
			const scale = createContinuousScale([t0, t0 + dt], [0, span], { type: "time" });
			const p0 = scale.apply(t0);
			const p1 = scale.apply(t0 + dt);
			assert.ok(Number.isFinite(p0) && Number.isFinite(p1) && p0 <= p1 + 1e-6);
			const ticks = scale.ticks(5);
			assert.ok(ticks.length >= 2 && ticks.every(Number.isFinite));
		},
	),
	{ numRuns: 100 },
);

// P1d: Band scale discrete cell allocations stay strictly inside [rMin, rMin + totalCells) and never overlap when totalCells >= n
fc.assert(
	fc.property(
		fc.integer({ min: 1, max: 50 }),
		fc.integer({ min: 0, max: 40 }),
		fc.integer({ min: 10, max: 180 }),
		fc.double({ min: 0, max: 0.45, noNaN: true }),
		(n, r0, span, padding) => {
			const cats = Array.from({ length: n }, (_, i) => `cat-${i}`);
			const scale = createBandScale(cats, [r0, r0 + span], { padding });
			let prevEnd = -Infinity;
			for (const c of cats) {
				const cell = scale.cells(c);
				assert.ok(cell, `Missing cell for ${c}`);
				assert.ok(cell.start >= r0 && cell.start < r0 + span, `Cell start ${cell.start} out of [${r0}, ${r0 + span})`);
				assert.ok(cell.span >= 1 && cell.start + cell.span <= r0 + span, `Cell end out of bounds`);
				if (span >= n) {
					assert.ok(cell.start >= prevEnd, `Overlap at ${c}: ${cell.start} < ${prevEnd} (n=${n}, span=${span})`);
				}
				prevEnd = cell.start + cell.span;
			}
		},
	),
	{ numRuns: 200 },
);

// ---------- P2: Transform Invariants ----------

// P2a: computeStack preserves totals (offset: "zero") and normalizes non-negative sums to 1 (offset: "normalize")
fc.assert(
	fc.property(
		fc.array(
			fc.record({
				key: fc.constantFrom("A", "B", "C", "D"),
				val: fc.double({ min: 0, max: 1000, noNaN: true, noDefaultInfinity: true }),
			}),
			{ minLength: 1, maxLength: 40 },
		),
		(items) => {
			const keys = items.map((x) => x.key);
			const vals = items.map((x) => x.val);
			const stacked = computeStack(keys, vals, "zero");
			assert.equal(stacked.length, items.length);

			const maxByKey = new Map<string, number>();
			const sumByKey = new Map<string, number>();
			for (let i = 0; i < items.length; i++) {
				const k = keys[i]!;
				sumByKey.set(k, (sumByKey.get(k) ?? 0) + vals[i]!);
			}
			for (const s of stacked) {
				assert.equal(s.key, keys[s.rowIndex]);
				assert.ok(Number.isFinite(s.v1) && Number.isFinite(s.v2) && s.v2 >= s.v1 - 1e-9);
				maxByKey.set(s.key, Math.max(maxByKey.get(s.key) ?? 0, s.v2));
			}
			for (const [k, sum] of sumByKey.entries()) {
				assert.ok(Math.abs((maxByKey.get(k) ?? 0) - sum) <= 1e-5);
			}

			const norm = computeStack(keys, vals, "normalize");
			for (const s of norm) {
				assert.ok(Number.isFinite(s.v1) && Number.isFinite(s.v2));
				assert.ok(s.v1 >= -1e-6 && s.v2 <= 1 + 1e-6);
			}
		},
	),
	{ numRuns: 150 },
);

// P2b: applyBin preserves total row count across all bins
fc.assert(
	fc.property(
		fc.array(fc.double({ min: -500, max: 500, noNaN: true, noDefaultInfinity: true }), { minLength: 1, maxLength: 80 }),
		fc.integer({ min: 2, max: 16 }),
		(nums, thresholds) => {
			const rows = nums.map((x) => ({ x }));
			const bins = applyBin(rows, { field: "x", thresholds, reduce: "count", axis: "x" });
			const total = bins.reduce((s, b) => s + Number(b.y ?? 0), 0);
			assert.equal(total, nums.length, `Bin count mismatch: ${total} !== ${nums.length}`);
		},
	),
	{ numRuns: 120 },
);

// P2c: computeBoxStats maintains strict statistical ordering
fc.assert(
	fc.property(
		fc.array(fc.double({ min: -1e4, max: 1e4, noNaN: true, noDefaultInfinity: true }), { minLength: 1, maxLength: 60 }),
		(nums) => {
			const st = computeBoxStats("grp", nums);
			assert.ok(st);
			assert.ok(st.min <= st.whiskerLow + 1e-9);
			assert.ok(st.whiskerLow <= st.q1 + 1e-9);
			assert.ok(st.q1 <= st.median + 1e-9);
			assert.ok(st.median <= st.q3 + 1e-9);
			assert.ok(st.q3 <= st.whiskerHigh + 1e-9);
			assert.ok(st.whiskerHigh <= st.max + 1e-9);
		},
	),
	{ numRuns: 150 },
);

// ---------- P3: Expression Sandbox Invariants ----------

// P3a: Arbitrary strings NEVER throw uncaught exceptions or mutate scope
fc.assert(
	fc.property(fc.string({ maxLength: 120 }), (raw) => {
		const scope = { x: 10, arr: [1, 2, 3], obj: { a: 5 } };
		const before = JSON.stringify(scope);
		evalExpr(raw, scope);
		assert.equal(JSON.stringify(scope), before);
	}),
	{ numRuns: 200 },
);

// P3b: Arithmetic & ternary oracle matches native JS semantics
fc.assert(
	fc.property(
		fc.integer({ min: -100, max: 100 }),
		fc.integer({ min: -100, max: 100 }),
		fc.integer({ min: 1, max: 50 }),
		(a, b, c) => {
			const scope = { a, b, c };
			assert.equal(evalExpr("a + b * c", scope), a + b * c);
			assert.equal(evalExpr("(a - b) * c", scope), (a - b) * c);
			assert.equal(evalExpr("a > b ? a : b", scope), a > b ? a : b);
			assert.equal(evalExpr("a === b || b < c", scope), a === b || b < c);
			assert.equal(evalExpr("missing ?? a", scope), a);
		},
	),
	{ numRuns: 150 },
);

// ---------- P4: Streaming Compiler Prefix Safety ----------

fc.assert(
	fc.property(
		fc.string({ maxLength: 180 }),
		fc.integer({ min: 24, max: 110 }),
		(raw, width) => {
			const compiled = compileStreamingJsx(raw);
			const scope = computeScope(compiled);
			const res = renderCompiledToLines(compiled, scope, width);
			assert.ok(Array.isArray(res.lines));
			for (const line of res.lines) {
				assert.ok(visibleWidth(line) <= width, `Arbitrary JSX overflowed ${width}: got ${visibleWidth(line)}`);
			}
		},
	),
	{ numRuns: 120 },
);

// ---------- P5: Full <Plot> ANSI + Retina HD SVG Invariants ----------

const safeLabelArb = fc.stringMatching(/^[A-Za-z0-9 &<>'"_./-]{1,14}$/);
const valArb = fc.oneof(
	fc.constant(0),
	fc.constant(null),
	fc.double({ min: -1e5, max: 1e5, noNaN: true, noDefaultInfinity: true }).map((n) => Math.round(n * 100) / 100),
);

// P5a: BarY / BarX / LineY / AreaY / Dot with arbitrary messy datasets & special chars
fc.assert(
	fc.property(
		fc.constantFrom("BarY", "BarX", "LineY", "AreaY", "Dot"),
		fc.array(
			fc.record({
				k: safeLabelArb,
				x: fc.double({ min: -500, max: 500, noNaN: true, noDefaultInfinity: true }).map((n) => Math.round(n * 10) / 10),
				v: valArb,
				g: fc.constantFrom("Alpha", "Beta", "Gamma"),
			}),
			{ minLength: 0, maxLength: 35 },
		),
		fc.integer({ min: 32, max: 120 }),
		fc.boolean(),
		(mark, rows, width, stack) => {
			const isHoriz = mark === "BarX";
			const isNumX = mark === "LineY" || mark === "AreaY" || mark === "Dot";
			const attrs = isHoriz
				? `x="v" y="k" fill="g"${stack ? " stack" : ""}`
				: `x="${isNumX ? "x" : "k"}" y="v" ${mark === "LineY" || mark === "Dot" ? 'stroke="g"' : `fill="g"${stack ? " stack" : ""}`}`;
			const jsx = `const rows = ${JSON.stringify(rows)};
<Plot data={rows} title="PBT & <Chart>" height={9} grid>
  <${mark} ${attrs} />
</Plot>`;

			const res = renderJsx(jsx, { width });
			for (const line of res.lines) {
				assert.ok(visibleWidth(line) <= width, `${mark} ANSI overflowed ${width}: ${visibleWidth(line)}`);
			}
			const ansiSvg = res.buffer.toSvg();
			assert.ok(ansiSvg.startsWith("<svg") && ansiSvg.endsWith("</svg>"));
			assert.ok(!hasBadSvgNumbers(ansiSvg), `${mark} ANSI SVG contained NaN/Infinity`);

			const hdSvg = renderJsxToHdSvg(jsx, { width: 640 });
			assert.ok(hdSvg.startsWith("<svg") && hdSvg.includes("</svg>"));
			assert.ok(!hasBadSvgNumbers(hdSvg), `${mark} HD SVG contained NaN/Infinity:\n${hdSvg.slice(0, 600)}`);
		},
	),
	{ numRuns: 100 },
);

// P5b: Histogram (RectY binX), Boxplots (BoxX/BoxY), and Heatmaps (Cell label)
fc.assert(
	fc.property(
		fc.constantFrom("hist", "boxX", "boxY", "cell"),
		fc.array(
			fc.record({
				cat: fc.constantFrom("Q1", "Q2", "Q3", "Q4"),
				col: fc.constantFrom("Mon", "Tue", "Wed", "Thu"),
				v: fc.double({ min: -100, max: 500, noNaN: true, noDefaultInfinity: true }).map((n) => Math.round(n * 10) / 10),
			}),
			{ minLength: 0, maxLength: 40 },
		),
		fc.integer({ min: 40, max: 110 }),
		(kind, rows, width) => {
			const markTag =
				kind === "hist"
					? `<RectY x="v" binX thresholds={6} fill="accent" />`
					: kind === "boxX"
						? `<BoxX x="v" y="cat" fill="blue" />`
						: kind === "boxY"
							? `<BoxY x="cat" y="v" fill="teal" />`
							: `<Cell x="col" y="cat" fill="v" label />`;
			const jsx = `const rows = ${JSON.stringify(rows)};
<Plot data={rows} height={9} grid>
  ${markTag}
</Plot>`;

			const res = renderJsx(jsx, { width });
			for (const line of res.lines) {
				assert.ok(visibleWidth(line) <= width, `${kind} ANSI overflowed ${width}: ${visibleWidth(line)}`);
			}
			const ansiSvg = res.buffer.toSvg();
			assert.ok(ansiSvg.startsWith("<svg") && ansiSvg.endsWith("</svg>"));
			assert.ok(!hasBadSvgNumbers(ansiSvg), `${kind} ANSI SVG contained NaN/Infinity`);

			const hdSvg = renderJsxToHdSvg(jsx, { width: 640 });
			assert.ok(hdSvg.startsWith("<svg") && hdSvg.includes("</svg>"));
			assert.ok(!hasBadSvgNumbers(hdSvg), `${kind} HD SVG contained NaN/Infinity`);
			totalChecks++;
		},
	),
	{ numRuns: 80 },
);

// P5c: Facets (fx/fy), ISO time scales, log scales, literal band RuleX/RuleY, and wide CJK/emoji labels
fc.assert(
	fc.property(
		fc.constantFrom("fx", "fy", "time", "log", "unicode"),
		fc.integer({ min: 0, max: 20 }),
		fc.integer({ min: 40, max: 110 }),
		(mode, n, width) => {
			let jsx = "";
			if (mode === "fx" || mode === "fy") {
				const rows = Array.from({ length: n }, (_, i) => ({
					x: `D${i % 5}`,
					y: ((i * 37) % 100) - 10,
					f: i % 2 === 0 ? "Prod" : "Staging",
				}));
				jsx = `const d = ${JSON.stringify(rows)}; <Plot data={d} ${mode}="f" height={10} grid><BarY x="x" y="y" fill="f" /></Plot>`;
			} else if (mode === "time") {
				const rows = Array.from({ length: n }, (_, i) => ({
					t: new Date(Date.UTC(2026, 0, 1 + i * 3)).toISOString().slice(0, 10),
					v: (i * 19) % 80,
				}));
				jsx = `const d = ${JSON.stringify(rows)}; <Plot data={d} height={9} grid><LineY x="t" y="v" stroke="accent" /><RuleX x="2026-01-10" label="v2" /></Plot>`;
			} else if (mode === "log") {
				const rows = Array.from({ length: n }, (_, i) => ({
					x: 10 ** (1 + (i % 5)),
					y: 10 ** (1 + ((i * 2) % 4)),
				}));
				jsx = `const d = ${JSON.stringify(rows)}; <Plot data={d} height={9} grid x={{ type: "log" }} y={{ type: "log" }}><Dot x="x" y="y" stroke="blue" /></Plot>`;
			} else {
				const labels = ["🚀 Launch", "日本語", "Café & Bar", "A<B>C", "🔥 Hot"];
				const rows = Array.from({ length: n }, (_, i) => ({
					k: labels[i % labels.length]!,
					v: (i + 1) * 12,
				}));
				jsx = `const d = ${JSON.stringify(rows)}; <Plot data={d} title="Unicode & 🚀" height={9}><BarX x="v" y="k" fill="accent" label /></Plot>`;
			}

			const res = renderJsx(jsx, { width });
			for (const line of res.lines) {
				assert.ok(visibleWidth(line) <= width, `${mode} ANSI overflowed ${width}: ${visibleWidth(line)}`);
			}
			const ansiSvg = res.buffer.toSvg();
			assert.ok(ansiSvg.startsWith("<svg") && ansiSvg.endsWith("</svg>") && !hasBadSvgNumbers(ansiSvg));
			const hdSvg = renderJsxToHdSvg(jsx, { width: 640 });
			assert.ok(hdSvg.startsWith("<svg") && hdSvg.includes("</svg>") && !hasBadSvgNumbers(hdSvg));
			totalChecks++;
		},
	),
	{ numRuns: 80 },
);

console.log(
	`PASS: fast-check property-based suite (13 properties, ~1,650+ randomized checks across scales, transforms, expr sandbox, streaming JSX, facets, time/log/unicode, ANSI & HD SVG; ${totalChecks} full plot checks)!`,
);
