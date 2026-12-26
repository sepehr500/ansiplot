/**
 * Observable Plot–inspired scale & color engine for terminal CellBuffer.
 * Supports: linear, log, symlog, band, point, categorical/sequential/diverging color, r, symbol.
 */

import { resolveColor, type ThemePalette } from "../core/style.ts";

export type ScaleType = "linear" | "log" | "symlog" | "band" | "point" | "categorical" | "sequential" | "diverging";

export interface PositionScaleConfig {
	type?: "linear" | "log" | "symlog" | "band" | "point";
	domain?: unknown[];
	nice?: boolean;
	zero?: boolean;
	reverse?: boolean;
	clamp?: boolean;
	percent?: boolean;
	label?: string | null;
	axis?: "top" | "bottom" | "left" | "right" | "none" | null | false;
	grid?: boolean;
	ticks?: number | unknown[];
	prefix?: string;
	unit?: string;
	padding?: number;
	paddingInner?: number;
	paddingOuter?: number;
	align?: number;
	base?: number;
	constant?: number;
}

export interface ColorScaleConfig {
	type?: "categorical" | "sequential" | "diverging" | "linear" | "threshold";
	domain?: unknown[];
	range?: string[];
	scheme?: string;
	pivot?: number;
	legend?: boolean;
	label?: string;
}

export interface ContinuousScale {
	kind: "continuous";
	type: "linear" | "log" | "symlog";
	domain: [number, number];
	range: [number, number];
	clamp: boolean;
	percent: boolean;
	base: number;
	constant: number;
	apply: (v: number) => number;
	invert: (pos: number) => number;
	ticks: (count?: number) => number[];
}

export interface BandCells {
	start: number;
	span: number;
	center: number;
}

export interface BandScale {
	kind: "band";
	type: "band";
	domain: string[];
	range: [number, number];
	bandwidth: number;
	step: number;
	apply: (v: string) => number | undefined; // start of band
	center: (v: string) => number | undefined;
	cells: (v: string) => BandCells | undefined;
	ticks: () => string[];
}

export interface PointScale {
	kind: "point";
	type: "point";
	domain: string[];
	range: [number, number];
	step: number;
	apply: (v: string) => number | undefined;
	center: (v: string) => number | undefined;
	ticks: () => string[];
}

export type PositionScale = ContinuousScale | BandScale | PointScale;

export interface ColorScale {
	kind: "categorical" | "sequential" | "diverging" | "threshold";
	domain: unknown[];
	pivot?: number;
	apply: (v: unknown) => string;
	swatches: () => Array<{ label: string; color: string }>;
	ramp?: (t: number) => string;
}

// ---------- Color math & palettes ----------

const parseHex = (h: string): [number, number, number] | null => {
	if (!/^#[0-9a-fA-F]{6}$/.test(h)) return null;
	return [
		Number.parseInt(h.slice(1, 3), 16),
		Number.parseInt(h.slice(3, 5), 16),
		Number.parseInt(h.slice(5, 7), 16),
	];
};

const toHex = (r: number, g: number, b: number): string => {
	const ch = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
	return `#${ch(r)}${ch(g)}${ch(b)}`;
};

export const mixHex = (a: string, b: string, t: number): string => {
	const ca = parseHex(a);
	const cb = parseHex(b);
	if (!ca || !cb) return t < 0.5 ? a : b;
	const k = Math.max(0, Math.min(1, t));
	return toHex(ca[0] + (cb[0] - ca[0]) * k, ca[1] + (cb[1] - ca[1]) * k, ca[2] + (cb[2] - ca[2]) * k);
};

const multiStopInterpolator = (stops: string[]): ((t: number) => string) => {
	if (stops.length === 0) return () => "#e3a64a";
	if (stops.length === 1) return () => stops[0]!;
	return (rawT: number) => {
		const t = Math.max(0, Math.min(1, rawT));
		const scaled = t * (stops.length - 1);
		const i = Math.min(stops.length - 2, Math.floor(scaled));
		return mixHex(stops[i]!, stops[i + 1]!, scaled - i);
	};
};

const SEQUENTIAL_SCHEMES: Record<string, string[]> = {
	viridis: ["#1f2937", "#3b528b", "#21918c", "#5ec962", "#fde725"],
	blues: ["#162638", "#24507a", "#3b82c4", "#6fb3e8", "#c2e0f7"],
	greens: ["#142a22", "#1e5e45", "#2d9468", "#55c98e", "#b5f0ce"],
	reds: ["#2e1818", "#6e2722", "#b33b2e", "#e3684a", "#f7b38a"],
	warm: ["#1e2430", "#6a3c58", "#b85a4a", "#e3984a", "#f5d782"],
	greys: ["#1c2329", "#4a5560", "#7d8a96", "#b3bcc4", "#e8edf2"],
};

const DIVERGING_SCHEMES: Record<string, string[]> = {
	rdbu: ["#e05a47", "#b86b5e", "#3d4a54", "#4f86b8", "#62a9e8"],
	burd: ["#62a9e8", "#4f86b8", "#3d4a54", "#b86b5e", "#e05a47"],
	rdylgn: ["#e05a47", "#d98c4a", "#4a5560", "#55b98a", "#34d399"],
	redgreen: ["#e05a47", "#a85a4c", "#3d4a54", "#4a8c72", "#55b98a"],
	puor: ["#a855f7", "#845ca8", "#3d4a54", "#c4833d", "#f0b84b"],
};

export const CATEGORICAL_PALETTE = (p: ThemePalette): string[] => [
	p.accent,
	p.blue,
	p.teal,
	p.purple,
	p.success,
	p.warning,
	p.error,
	p.muted,
];

export const SYMBOL_GLYPHS = ["●", "◆", "▲", "■", "○", "◇", "×", "+"];
export const RADIUS_GLYPHS = ["·", "•", "●", "◉"];

// ---------- Nice 1-2-5 Tick Math (Heckbert / D3-array style) ----------

const e10 = Math.sqrt(50);
const e5 = Math.sqrt(10);
const e2 = Math.sqrt(2);

export const tickIncrement = (start: number, stop: number, count: number): number => {
	const step = (stop - start) / Math.max(1, count);
	const power = Math.floor(Math.log10(Math.abs(step) || 1));
	const error = step / 10 ** power;
	const factor = error >= e10 ? 10 : error >= e5 ? 5 : error >= e2 ? 2 : 1;
	return power >= 0 ? factor * 10 ** power : -Math.pow(10, -power) / factor;
};

export const tickStep = (start: number, stop: number, count: number): number => {
	const raw = Math.abs(stop - start) / Math.max(1, count);
	if (!Number.isFinite(raw) || raw === 0) return 1;
	const mag = 10 ** Math.floor(Math.log10(raw));
	const norm = raw / mag;
	const factor = norm >= e10 ? 10 : norm >= e5 ? 5 : norm >= e2 ? 2 : 1;
	return factor * mag;
};

export const niceDomain = (min: number, max: number, count = 5): [number, number] => {
	if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
	if (min === max) {
		if (min === 0) return [0, 1];
		const pad = Math.abs(min) * 0.1 || 1;
		return [min - pad, max + pad];
	}
	const reversed = min > max;
	const lo = reversed ? max : min;
	const hi = reversed ? min : max;
	let step = tickStep(lo, hi, Math.max(2, count));
	const nLo = Math.floor(lo / step) * step;
	const nHi = Math.ceil(hi / step) * step;
	// Recompute once in case rounding expanded the span
	step = tickStep(nLo, nHi, Math.max(2, count));
	const fLo = Math.floor(lo / step) * step;
	const fHi = Math.ceil(hi / step) * step;
	return reversed ? [fHi, fLo] : [fLo, fHi];
};

export const generateLinearTicks = (d0: number, d1: number, count = 5): number[] => {
	if (!Number.isFinite(d0) || !Number.isFinite(d1)) return [0];
	if (d0 === d1) return [d0];
	const reversed = d0 > d1;
	const lo = reversed ? d1 : d0;
	const hi = reversed ? d0 : d1;
	const step = tickStep(lo, hi, Math.max(2, count));
	const start = Math.ceil(lo / step - 1e-9);
	const stop = Math.floor(hi / step + 1e-9);
	const ticks: number[] = [];
	for (let i = start; i <= stop && ticks.length < 30; i++) {
		const val = Math.round(i * step * 1e10) / 1e10;
		ticks.push(Object.is(val, -0) ? 0 : val);
	}
	if (ticks.length < 2) {
		ticks.length = 0;
		ticks.push(lo, hi);
	}
	return reversed ? ticks.reverse() : ticks;
};

export const generateLogTicks = (d0: number, d1: number, base = 10): number[] => {
	const lo = Math.max(1e-9, Math.min(d0, d1));
	const hi = Math.max(lo * base, Math.max(d0, d1));
	const p0 = Math.floor(Math.log(lo) / Math.log(base));
	const p1 = Math.ceil(Math.log(hi) / Math.log(base));
	const out: number[] = [];
	for (let p = p0; p <= p1 && out.length < 20; p++) {
		const v = base ** p;
		if (v >= lo * (1 - 1e-6) && v <= hi * (1 + 1e-6)) out.push(v);
	}
	if (out.length < 2) return [lo, hi];
	return d0 > d1 ? out.reverse() : out;
};

// ---------- Consistent Tick Formatting ----------

export const formatTickSet = (
	values: unknown[],
	opts: { prefix?: string; unit?: string; percent?: boolean } = {},
): string[] => {
	const { prefix = "", unit = "", percent = false } = opts;
	const effUnit = percent && !unit ? "%" : unit;
	const nums = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
	if (nums.length !== values.length || nums.length === 0) {
		return values.map((v) => String(v ?? ""));
	}

	const scaled = percent ? nums.map((n) => n * 100) : nums;
	const maxAbs = Math.max(...scaled.map((n) => Math.abs(n)));

	// Years heuristic (Observable Plot style: integers in 1500..2500 without commas or 'k')
	const allYears = scaled.every((n) => Number.isInteger(n) && n >= 1500 && n <= 2500);
	if (allYears && !prefix && !effUnit) {
		return scaled.map((n) => String(n));
	}

	// Compact SI suffixes for large values
	if (maxAbs >= 1_000_000) {
		return scaled.map((n) => {
			if (n === 0) return `${prefix}0${effUnit}`;
			const m = n / 1_000_000;
			const s = Math.abs(m) >= 10 || Number.isInteger(m) ? m.toFixed(0) : m.toFixed(1).replace(/\.0$/, "");
			return `${prefix}${s}M${effUnit}`;
		});
	}
	if (maxAbs >= 10_000 || (maxAbs >= 1_000 && scaled.every((n) => Math.abs(n) % 100 === 0))) {
		return scaled.map((n) => {
			if (n === 0) return `${prefix}0${effUnit}`;
			const k = n / 1_000;
			const s = Math.abs(k) >= 10 || Number.isInteger(k) ? k.toFixed(0) : k.toFixed(1).replace(/\.0$/, "");
			return `${prefix}${s}k${effUnit}`;
		});
	}

	// Consistent decimal places derived from minimum step between adjacent ticks
	let minStep = Infinity;
	const sorted = [...scaled].sort((a, b) => a - b);
	for (let i = 1; i < sorted.length; i++) {
		const diff = Math.abs(sorted[i]! - sorted[i - 1]!);
		if (diff > 1e-9 && diff < minStep) minStep = diff;
	}
	const allInts = scaled.every((n) => Math.abs(n - Math.round(n)) < 1e-6);
	let decimals = 0;
	if (!allInts) {
		if (minStep < 0.05) decimals = 2;
		else if (minStep < 0.5) decimals = scaled.some((n) => Math.abs((n * 10) - Math.round(n * 10)) > 1e-4) ? 2 : 1;
		else if (minStep < 1) decimals = 1;
		else decimals = 1;
	} else if (prefix === "$" && maxAbs < 10 && maxAbs > 0) {
		decimals = 2;
	}

	return scaled.map((n) => {
		const clean = Math.abs(n) < 1e-10 ? 0 : n;
		const body = decimals > 0 ? clean.toFixed(decimals) : String(Math.round(clean));
		return `${prefix}${body}${effUnit}`;
	});
};

export const formatSingleValue = (v: unknown, opts: { prefix?: string; unit?: string; percent?: boolean } = {}): string => {
	if (typeof v !== "number" || !Number.isFinite(v)) return String(v ?? "");
	const { prefix = "", unit = "", percent = false } = opts;
	const effUnit = percent && !unit ? "%" : unit;
	const n = percent ? v * 100 : v;
	const abs = Math.abs(n);
	let body: string;
	if (abs >= 1_000_000) body = `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
	else if (abs >= 10_000) body = `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
	else if (abs === 0) body = "0";
	else if (Number.isInteger(n)) body = String(n);
	else if (abs >= 10) body = n.toFixed(1).replace(/\.0$/, "");
	else body = n.toFixed(2).replace(/0$/, "").replace(/\.$/, "");
	return `${prefix}${body}${effUnit}`;
};

// ---------- Scale Constructors ----------

const symlogTransform = (x: number, c: number): number => Math.sign(x) * Math.log1p(Math.abs(x / c));
const symlogInverse = (y: number, c: number): number => Math.sign(y) * c * Math.expm1(Math.abs(y));

export const createContinuousScale = (
	domainInput: [number, number],
	range: [number, number],
	opts: {
		type?: "linear" | "log" | "symlog";
		nice?: boolean;
		zero?: boolean;
		reverse?: boolean;
		clamp?: boolean;
		percent?: boolean;
		base?: number;
		constant?: number;
		tickCount?: number;
	} = {},
): ContinuousScale => {
	const type = opts.type ?? "linear";
	const clamp = Boolean(opts.clamp);
	const percent = Boolean(opts.percent);
	const base = opts.base ?? 10;
	const constant = opts.constant ?? 1;

	let [d0, d1] = domainInput;
	if (!Number.isFinite(d0)) d0 = 0;
	if (!Number.isFinite(d1)) d1 = 1;

	if (opts.zero && type !== "log") {
		if (d0 > 0) d0 = 0;
		if (d1 < 0) d1 = 0;
	}
	if (type === "log") {
		d0 = Math.max(1e-6, d0);
		d1 = Math.max(d0 * 1.1, d1);
	} else if (opts.nice !== false) {
		[d0, d1] = niceDomain(d0, d1, opts.tickCount ?? 5);
		if (opts.zero) {
			if (d0 > 0) d0 = 0;
			if (d1 < 0) d1 = 0;
		}
	}
	if (d0 === d1) d1 = d0 + 1;
	if (opts.reverse) [d0, d1] = [d1, d0];

	const [r0, r1] = range;
	const fwd = (v: number): number => {
		if (type === "log") return Math.log(Math.max(1e-9, v));
		if (type === "symlog") return symlogTransform(v, constant);
		return v;
	};
	const inv = (u: number): number => {
		if (type === "log") return Math.exp(u);
		if (type === "symlog") return symlogInverse(u, constant);
		return u;
	};

	const t0 = fwd(d0);
	const t1 = fwd(d1);
	const tSpan = t1 - t0 || 1;

	const apply = (v: number): number => {
		let u = (fwd(v) - t0) / tSpan;
		if (clamp) u = Math.max(0, Math.min(1, u));
		return r0 + u * (r1 - r0);
	};

	const invert = (pos: number): number => {
		const u = (pos - r0) / (r1 - r0 || 1);
		return inv(t0 + u * tSpan);
	};

	const ticks = (count = opts.tickCount ?? 5): number[] => {
		if (type === "log") return generateLogTicks(d0, d1, base);
		return generateLinearTicks(d0, d1, count);
	};

	return {
		kind: "continuous",
		type,
		domain: [d0, d1],
		range,
		clamp,
		percent,
		base,
		constant,
		apply,
		invert,
		ticks,
	};
};

export const createBandScale = (
	domainInput: string[],
	range: [number, number],
	opts: { padding?: number; paddingInner?: number; paddingOuter?: number; align?: number; reverse?: boolean } = {},
): BandScale => {
	const domain = opts.reverse ? [...domainInput].reverse() : [...domainInput];
	const n = domain.length;
	const [r0, r1] = range;
	const span = r1 - r0;
	const padInner = opts.paddingInner ?? opts.padding ?? 0.15;
	const padOuter = opts.paddingOuter ?? opts.padding ?? 0.1;
	const align = opts.align ?? 0.5;

	const denom = Math.max(1, n - padInner + padOuter * 2);
	const step = n === 0 ? 0 : span / denom;
	const bandwidth = step * (1 - padInner);
	const start = r0 + (span - step * (n - padInner)) * align;

	const index = new Map<string, number>();
	for (let i = 0; i < n; i++) index.set(domain[i]!, i);

	// Precompute exact integer cell allocations so axis labels, bars, cells, and boxplots ALWAYS align 100%.
	const totalCells = Math.max(1, Math.round(Math.abs(span)));
	const rMin = Math.round(Math.min(r0, r1));
	const cellMap = new Map<string, BandCells>();

	if (n > 0) {
		if (totalCells < n * 3) {
			// Tight discrete integer allocation (e.g. Y-axis rows or compact facet columns)
			const wantGap = padInner > 0 && totalCells >= 2 * n - 1;
			const gap = wantGap ? 1 : 0;
			const avail = totalCells - gap * Math.max(0, n - 1);
			const baseSpan = Math.max(1, Math.floor(avail / n));
			const used = baseSpan * n + gap * Math.max(0, n - 1);
			const offset = Math.max(0, Math.floor((totalCells - used) * align));
			for (let i = 0; i < n; i++) {
				const st = Math.min(rMin + totalCells - 1, rMin + offset + i * (baseSpan + gap));
				const sp = Math.max(1, Math.min(baseSpan, rMin + totalCells - st));
				cellMap.set(domain[i]!, { start: st, span: sp, center: st + Math.floor((sp - 1) / 2) });
			}
		} else {
			// Spacious proportional allocation (e.g. wide X-axis columns)
			// Guarantee uniform bar width AND at least a 1-cell gap between adjacent bands when padInner > 0!
			const maxSpan = padInner > 0 && step >= 2 ? Math.max(1, Math.floor(step) - 1) : Math.max(1, Math.round(step));
			const uniformSpan = Math.max(1, Math.min(maxSpan, Math.round(bandwidth)));
			for (let i = 0; i < n; i++) {
				const rawStart = start + i * step;
				const st = Math.max(rMin, Math.min(rMin + totalCells - 1, Math.round(rawStart)));
				const sp = Math.max(1, Math.min(uniformSpan, rMin + totalCells - st));
				cellMap.set(domain[i]!, { start: st, span: sp, center: st + Math.floor((sp - 1) / 2) });
			}
		}
	}

	const apply = (v: string): number | undefined => {
		const idx = index.get(String(v));
		if (idx === undefined) return undefined;
		return start + idx * step;
	};

	const center = (v: string): number | undefined => {
		const bc = cellMap.get(String(v));
		if (bc) return bc.center;
		const s = apply(v);
		return s === undefined ? undefined : s + bandwidth / 2;
	};

	const cells = (v: string): BandCells | undefined => cellMap.get(String(v));

	return {
		kind: "band",
		type: "band",
		domain,
		range,
		bandwidth,
		step,
		apply,
		center,
		cells,
		ticks: () => domain,
	};
};

export const createPointScale = (
	domainInput: string[],
	range: [number, number],
	opts: { padding?: number; align?: number; reverse?: boolean } = {},
): PointScale => {
	const domain = opts.reverse ? [...domainInput].reverse() : [...domainInput];
	const n = domain.length;
	const [r0, r1] = range;
	const span = r1 - r0;
	const pad = opts.padding ?? 0.5;
	const align = opts.align ?? 0.5;

	const step = n <= 1 ? 0 : span / Math.max(1, n - 1 + pad * 2);
	const start = n <= 1 ? (r0 + r1) / 2 : r0 + (span - step * (n - 1)) * align;

	const index = new Map<string, number>();
	for (let i = 0; i < n; i++) index.set(domain[i]!, i);

	const apply = (v: string): number | undefined => {
		const idx = index.get(String(v));
		if (idx === undefined) return undefined;
		return start + idx * step;
	};

	return {
		kind: "point",
		type: "point",
		domain,
		range,
		step,
		apply,
		center: apply,
		ticks: () => domain,
	};
};

export const createColorScale = (
	values: unknown[],
	palette: ThemePalette,
	config: ColorScaleConfig = {},
	bg?: string,
): ColorScale => {
	const defined = values.filter((v) => v !== null && v !== undefined);
	const isAllNumeric = defined.length > 0 && defined.every((v) => typeof v === "number" && Number.isFinite(v));
	const schemeName = (config.scheme ?? "").toLowerCase();
	const isDivergingScheme = Boolean(DIVERGING_SCHEMES[schemeName]);

	const resolvedRange =
		config.range && config.range.length > 0
			? config.range.map((c) => resolveColor(c, palette) ?? c)
			: undefined;

	const kind: ColorScale["kind"] =
		config.type === "threshold"
			? "threshold"
			: config.type === "diverging" || isDivergingScheme
				? "diverging"
				: config.type === "sequential" || config.type === "linear"
					? "sequential"
					: config.type === "categorical"
						? "categorical"
						: isAllNumeric
							? "sequential"
							: "categorical";

	if (kind === "threshold") {
		const thresholds = (config.domain && config.domain.length > 0 ? config.domain : [0])
			.map(Number)
			.filter(Number.isFinite)
			.sort((a, b) => a - b);
		const colors = resolvedRange && resolvedRange.length >= 2 ? resolvedRange : [palette.error, palette.success];
		const apply = (v: unknown): string => {
			const n = Number(v);
			if (!Number.isFinite(n)) return palette.border;
			let idx = 0;
			while (idx < thresholds.length && n >= thresholds[idx]!) idx++;
			return colors[Math.min(colors.length - 1, idx)]!;
		};
		return {
			kind: "threshold",
			domain: thresholds,
			apply,
			swatches: () => {
				const out: Array<{ label: string; color: string }> = [];
				for (let i = 0; i <= thresholds.length && i < colors.length; i++) {
					const lbl =
						i === 0
							? `< ${formatSingleValue(thresholds[0])}`
							: i === thresholds.length
								? `≥ ${formatSingleValue(thresholds[i - 1])}`
								: `${formatSingleValue(thresholds[i - 1])}–${formatSingleValue(thresholds[i])}`;
					out.push({ label: lbl, color: colors[i]! });
				}
				return out;
			},
		};
	}

	if (kind === "categorical") {
		const dom: string[] = [];
		const seen = new Set<string>();
		const source = config.domain ?? defined;
		for (const v of source) {
			const s = String(v);
			if (!seen.has(s)) {
				seen.add(s);
				dom.push(s);
			}
		}
		const colors = resolvedRange && resolvedRange.length > 0 ? resolvedRange : CATEGORICAL_PALETTE(palette);
		const map = new Map<string, string>();
		for (let i = 0; i < dom.length; i++) {
			map.set(dom[i]!, colors[i % colors.length]!);
		}
		return {
			kind: "categorical",
			domain: dom,
			apply: (v) => map.get(String(v)) ?? colors[0]!,
			swatches: () => dom.map((label) => ({ label, color: map.get(label)! })),
		};
	}

	const nums = (config.domain ?? defined).map(Number).filter(Number.isFinite);
	const minV = nums.length > 0 ? Math.min(...nums) : 0;
	const maxV = nums.length > 0 ? Math.max(...nums) : 1;

	if (kind === "diverging") {
		const pivot = config.pivot ?? 0;
		const maxDist = Math.max(1e-9, Math.abs(maxV - pivot), Math.abs(pivot - minV));
		const stops = resolvedRange && resolvedRange.length >= 2 ? resolvedRange : DIVERGING_SCHEMES[schemeName] ?? DIVERGING_SCHEMES.rdbu!;
		const ramp = multiStopInterpolator(stops);
		return {
			kind: "diverging",
			domain: [pivot - maxDist, pivot, pivot + maxDist],
			pivot,
			apply: (v) => {
				const n = Number(v);
				if (!Number.isFinite(n)) return palette.border;
				const t = 0.5 + ((n - pivot) / maxDist) * 0.5;
				return ramp(t);
			},
			swatches: () => [
				{ label: formatSingleValue(minV), color: ramp(0) },
				{ label: formatSingleValue(pivot), color: ramp(0.5) },
				{ label: formatSingleValue(maxV), color: ramp(1) },
			],
			ramp,
		};
	}

	// Sequential
	const base = bg ?? palette.surface;
	const stops =
		resolvedRange && resolvedRange.length >= 2
			? resolvedRange
			: SEQUENTIAL_SCHEMES[schemeName] ?? [mixHex(base, palette.accent, 0.18), mixHex(base, palette.accent, 0.55), palette.accent];
	const ramp = multiStopInterpolator(stops);
	const span = maxV === minV ? 1 : maxV - minV;

	return {
		kind: "sequential",
		domain: [minV, maxV],
		apply: (v) => {
			const n = Number(v);
			if (!Number.isFinite(n)) return palette.border;
			return ramp((n - minV) / span);
		},
		swatches: () => [
			{ label: formatSingleValue(minV), color: ramp(0) },
			{ label: formatSingleValue(maxV), color: ramp(1) },
		],
		ramp,
	};
};
