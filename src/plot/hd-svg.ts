/**
 * True High-DPI Vector SVG renderer for <Plot> Grammar of Graphics.
 * Compiles the exact same <Plot> JSX & marks as the ANSI CellBuffer engine into
 * Retina anti-aliased vector graphics (smooth curves, rounded bars, real gradients,
 * Tukey boxplots, fx/fy facets) — ready for Kitty Graphics Protocol or web/docs export.
 */

import { compileStreamingJsx, computeScope, type ElementNode } from "../core/compiler.ts";
import { evalExpr, type Scope } from "../core/expr.ts";
import { renderJsx } from "../core/layout.ts";
import { getThemePalette, resolveColor, type ThemeInput, type ThemePalette } from "../core/style.ts";
import {
	createBandScale,
	createColorScale,
	createContinuousScale,
	createPointScale,
	formatSingleValue,
	formatTickSet,
	formatTimeTicks,
	isTimeSeriesValues,
	parseTimeValue,
	type ColorScale,
	type ColorScaleConfig,
	type PositionScale,
	type PositionScaleConfig,
} from "./scales.ts";
import {
	applyBin,
	applyGroup,
	applyWindow,
	computeBoxStats,
	computeStack,
	normalizeRows,
	resolveChannel,
	sortOrdinalDomain,
	type ReducerName,
	type Row,
} from "./transforms.ts";
import type { PlotMarkInput } from "./render.ts";

export interface HdSvgOptions {
	/** Target pixel width (default: 680). */
	width?: number;
	/** Target pixel height (optional — auto-derived from plot type & height prop). */
	height?: number;
	/** Theme palette or light/dark preset. */
	theme?: ThemeInput;
	/** Font family stack. */
	fontFamily?: string;
}

const esc = (s: string): string =>
	s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const hexLum = (hex: string): number => {
	const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
	if (!m) return 0.5;
	const r = Number.parseInt(m[1]!, 16) / 255;
	const g = Number.parseInt(m[2]!, 16) / 255;
	const b = Number.parseInt(m[3]!, 16) / 255;
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrastTextOn = (bgHex: string): string => (hexLum(bgHex) > 0.44 ? "#0c1117" : "#f8fafc");

const isNumVal = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const asScaleCfg = (v: unknown): PositionScaleConfig =>
	v && typeof v === "object" && !Array.isArray(v) ? (v as PositionScaleConfig) : {};

const asColorCfg = (v: unknown): ColorScaleConfig =>
	v && typeof v === "object" && !Array.isArray(v) ? (v as ColorScaleConfig) : {};

const parseColorOrChannel = (
	spec: unknown,
	rows: Row[],
	palette: ThemePalette,
): { literal?: string; channel?: string } => {
	if (typeof spec !== "string" || !spec.trim()) return {};
	const lit = resolveColor(spec, palette);
	if (lit) return { literal: lit };
	if (rows.some((r) => Object.prototype.hasOwnProperty.call(r, spec))) return { channel: spec };
	return { channel: spec };
};

const inferChannelKind = (vals: unknown[]): "numeric" | "categorical" => {
	const defined = vals.filter((v) => v !== null && v !== undefined && v !== "");
	if (defined.length === 0) return "numeric";
	return defined.every((v) => typeof v === "number" && Number.isFinite(v)) ? "numeric" : "categorical";
};

const scalePos = (scale: PositionScale, v: unknown): number | undefined => {
	if (v === null || v === undefined) return undefined;
	if (scale.kind === "continuous") {
		if (scale.type === "time") {
			const t = parseTimeValue(v) ?? (typeof v === "number" && Number.isFinite(v) ? v : undefined);
			return t !== undefined ? scale.apply(t) : undefined;
		}
		const n = Number(v);
		return Number.isFinite(n) ? scale.apply(n) : undefined;
	}
	const s = String(v);
	if (scale.kind === "band") {
		const a = scale.apply(s);
		return a === undefined ? undefined : a + scale.bandwidth / 2;
	}
	return scale.apply(s);
};

interface PreparedMark {
	tag: string;
	props: Record<string, unknown>;
	text?: string;
	rows: Row[];
	xSpec?: unknown;
	ySpec?: unknown;
	x1Spec?: unknown;
	x2Spec?: unknown;
	y1Spec?: unknown;
	y2Spec?: unknown;
	fillLiteral?: string;
	fillChannel?: string;
	strokeLiteral?: string;
	strokeChannel?: string;
	zChannel?: string;
	rChannel?: string;
	symbolChannel?: string;
	textChannel?: string;
	fxVals?: string[];
	fyVals?: string[];
	stackY?: Map<number, [number, number]>;
	stackX?: Map<number, [number, number]>;
}

const drawSymbolSvg = (shapeIdx: number, cx: number, cy: number, r: number, fill: string, strokeBg: string): string => {
	const x = cx.toFixed(1);
	const y = cy.toFixed(1);
	const idx = shapeIdx % 5;
	if (idx === 0) {
		return `<circle cx="${x}" cy="${y}" r="${r.toFixed(1)}" fill="${fill}" stroke="${strokeBg}" stroke-width="1.2"/>`;
	}
	if (idx === 1) {
		// Diamond
		const d = r * 1.25;
		return `<polygon points="${x},${(cy - d).toFixed(1)} ${(cx + d).toFixed(1)},${y} ${x},${(cy + d).toFixed(1)} ${(cx - d).toFixed(1)},${y}" fill="${fill}" stroke="${strokeBg}" stroke-width="1.1"/>`;
	}
	if (idx === 2) {
		// Triangle
		const d = r * 1.25;
		return `<polygon points="${x},${(cy - d).toFixed(1)} ${(cx + d).toFixed(1)},${(cy + d * 0.85).toFixed(1)} ${(cx - d).toFixed(1)},${(cy + d * 0.85).toFixed(1)}" fill="${fill}" stroke="${strokeBg}" stroke-width="1.1"/>`;
	}
	if (idx === 3) {
		// Square
		const d = r * 1.8;
		return `<rect x="${(cx - d / 2).toFixed(1)}" y="${(cy - d / 2).toFixed(1)}" width="${d.toFixed(1)}" height="${d.toFixed(1)}" rx="1.5" fill="${fill}" stroke="${strokeBg}" stroke-width="1.1"/>`;
	}
	return `<circle cx="${x}" cy="${y}" r="${r.toFixed(1)}" fill="none" stroke="${fill}" stroke-width="2"/>`;
};

const renderPlotHdSvgFromMarks = (
	plotProps: Record<string, unknown>,
	rawMarks: PlotMarkInput[],
	opts: HdSvgOptions = {},
): string => {
	const palette = getThemePalette(opts.theme);
	const outerBg = palette.bg;
	const cardBg = palette.surface;
	const font = opts.fontFamily ?? "'Inter', 'SF Pro Text', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
	const mono = "'JetBrains Mono', 'Fira Code', ui-monospace, SFMono-Regular, monospace";

	const W = Math.max(420, Math.round(opts.width ?? 680));
	const plotData = normalizeRows(plotProps.data);
	const xCfg = asScaleCfg(plotProps.x);
	const yCfg = asScaleCfg(plotProps.y);
	const colorCfg = asColorCfg(plotProps.color);
	const globalGrid = Boolean(plotProps.grid);
	const fxField = typeof plotProps.fx === "string" ? plotProps.fx : undefined;
	const fyField = typeof plotProps.fy === "string" ? plotProps.fy : undefined;

	if (typeof plotProps.xLabel === "string" && xCfg.label === undefined) xCfg.label = plotProps.xLabel;
	if (typeof plotProps.yLabel === "string" && yCfg.label === undefined) yCfg.label = plotProps.yLabel;
	if (typeof plotProps.scheme === "string" && colorCfg.scheme === undefined) colorCfg.scheme = plotProps.scheme;
	if (typeof plotProps.legend === "boolean" && colorCfg.legend === undefined) colorCfg.legend = plotProps.legend;

	const prepared: PreparedMark[] = [];
	const xRawValues: unknown[] = [];
	const yRawValues: unknown[] = [];
	const colorRawValues: unknown[] = [];
	const rRawValues: number[] = [];
	const symbolRawValues: string[] = [];
	const fxDomainSet = new Set<string>();
	const fyDomainSet = new Set<string>();

	let requireXBand = false;
	let requireYBand = false;
	let preferXZero = false;
	let preferYZero = false;
	let legendShape: "dot" | "line" | "bar" = "dot";

	let sortXRequest: { order: "asc" | "desc"; reduce: ReducerName; limit?: number; byField: string } | undefined;
	let sortYRequest: { order: "asc" | "desc"; reduce: ReducerName; limit?: number; byField: string } | undefined;

	for (const m of rawMarks) {
		const tag = m.tag;
		const mp = m.props;
		let rows = mp.data !== undefined ? normalizeRows(mp.data) : plotData;

		const isLiteralCoord = (v: unknown): boolean => {
			if (typeof v === "number") return true;
			if (typeof v === "string" && v.length > 0) {
				return !rows.some((r) => Object.prototype.hasOwnProperty.call(r, v));
			}
			return false;
		};

		let xSpec: unknown = mp.x;
		let ySpec: unknown = mp.y;
		let x1Spec: unknown = mp.x1;
		let x2Spec: unknown = mp.x2;
		let y1Spec: unknown = mp.y1;
		let y2Spec: unknown = mp.y2;

		if (tag === "RuleY" && mp.data === undefined && mp.y !== undefined && (rows.length === 0 || isLiteralCoord(mp.y))) {
			rows = [{ y: mp.y }];
			ySpec = "y";
		} else if (tag === "RuleX" && mp.data === undefined && mp.x !== undefined && (rows.length === 0 || isLiteralCoord(mp.x))) {
			rows = [{ x: mp.x }];
			xSpec = "x";
		} else if (tag === "Rect" && mp.data === undefined && (isLiteralCoord(mp.x1) || isLiteralCoord(mp.x2) || isLiteralCoord(mp.y1) || isLiteralCoord(mp.y2))) {
			rows = [{ x1: mp.x1, x2: mp.x2, y1: mp.y1, y2: mp.y2 }];
			if (mp.x1 !== undefined) x1Spec = "x1";
			if (mp.x2 !== undefined) x2Spec = "x2";
			if (mp.y1 !== undefined) y1Spec = "y1";
			if (mp.y2 !== undefined) y2Spec = "y2";
		} else if (tag === "TextMark" && mp.data === undefined && (rows.length === 0 || (isLiteralCoord(mp.x) && isLiteralCoord(mp.y)))) {
			rows = [{ x: mp.x, y: mp.y, text: mp.text ?? m.text ?? "" }];
			xSpec = "x";
			ySpec = "y";
		}

		const fillParsed = parseColorOrChannel(
			mp.fill ?? (tag.startsWith("Bar") || tag.startsWith("Rect") || tag === "Cell" || tag.startsWith("Area") || tag.startsWith("Box") ? mp.color : undefined),
			rows,
			palette,
		);
		const strokeParsed = parseColorOrChannel(
			mp.stroke ?? (tag.startsWith("Line") || tag === "Dot" || tag.startsWith("Rule") || tag.startsWith("Tick") || tag === "Link" ? mp.color : undefined),
			rows,
			palette,
		);
		const groupField = typeof mp.z === "string" ? mp.z : fillParsed.channel ?? strokeParsed.channel;
		const markFxField = typeof mp.fx === "string" ? mp.fx : fxField;
		const markFyField = typeof mp.fy === "string" ? mp.fy : fyField;

		const binCfg = mp.binX ?? mp.binY ?? mp.bin;
		if (binCfg) {
			const isBinY = mp.binY !== undefined || tag === "RectX";
			const binField = typeof binCfg === "string" ? binCfg : String(isBinY ? (ySpec ?? "value") : (xSpec ?? "value"));
			const cfgObj = binCfg && typeof binCfg === "object" ? (binCfg as Record<string, unknown>) : {};
			const thresholds = Number(mp.thresholds ?? cfgObj.thresholds) || undefined;
			const reduce = (mp.reduce ?? cfgObj.reduce ?? "count") as ReducerName;
			const valueField = typeof cfgObj.value === "string" ? cfgObj.value : undefined;
			rows = applyBin(rows, { field: binField, valueField, groupField, facetField: markFxField ?? markFyField, thresholds, reduce, axis: isBinY ? "y" : "x" });
			if (isBinY) {
				y1Spec = "y1";
				y2Spec = "y2";
				xSpec = "x";
			} else {
				x1Spec = "x1";
				x2Spec = "x2";
				ySpec = "y";
			}
		} else if (mp.groupX || mp.groupY) {
			const isGroupY = Boolean(mp.groupY);
			const gCfg = (isGroupY ? mp.groupY : mp.groupX) as unknown;
			const reduce = (typeof gCfg === "string" ? gCfg : typeof mp.reduce === "string" ? mp.reduce : "count") as ReducerName;
			const keyField = String(isGroupY ? (ySpec ?? "y") : (xSpec ?? "x"));
			const valField = typeof (isGroupY ? xSpec : ySpec) === "string" ? String(isGroupY ? xSpec : ySpec) : undefined;
			rows = applyGroup(rows, { keyField, valueField: valField, groupField, facetField: markFxField ?? markFyField, reduce, outputField: isGroupY ? "x" : "y" });
			if (isGroupY) {
				ySpec = keyField;
				xSpec = "x";
			} else {
				xSpec = keyField;
				ySpec = "y";
			}
		}

		if (tag === "LineY" || tag === "AreaY" || tag === "BarY") {
			if (xSpec === undefined) xSpec = "x";
			if (ySpec === undefined) ySpec = "y";
		}
		if (tag === "BarX") {
			if (xSpec === undefined) xSpec = "x";
			if (ySpec === undefined) ySpec = "y";
		}
		if (tag === "BarY" || tag === "BoxY") {
			requireXBand = true;
			if (tag === "BarY") {
				preferYZero = true;
				legendShape = "bar";
			}
		}
		if (tag === "BarX" || tag === "BoxX") {
			requireYBand = true;
			if (tag === "BarX") {
				preferXZero = true;
				legendShape = "bar";
			}
		}
		if (tag === "RectY" && binCfg) {
			preferYZero = true;
			legendShape = "bar";
		}
		if (tag === "Cell") {
			requireXBand = true;
			requireYBand = true;
			legendShape = "bar";
		}
		if (tag === "LineY" || tag === "Line") legendShape = "line";
		if (tag === "AreaY" || tag === "Area") {
			if (y1Spec === undefined && y2Spec === undefined) preferYZero = true;
			legendShape = "bar";
		}

		if (mp.sort) {
			if (typeof mp.sort === "string") {
				const order = mp.sort === "asc" || mp.sort === "x" || mp.sort === "y" ? "asc" : "desc";
				if (tag === "BarX" || tag === "BoxX") sortYRequest = { order, reduce: "sum", byField: String(xSpec ?? "x") };
				else sortXRequest = { order, reduce: "sum", byField: String(ySpec ?? "y") };
			} else if (typeof mp.sort === "object") {
				const sObj = mp.sort as Record<string, unknown>;
				const lim = typeof sObj.limit === "number" ? sObj.limit : undefined;
				const red = (typeof sObj.reduce === "string" ? sObj.reduce : "sum") as ReducerName;
				if (typeof sObj.x === "string") sortXRequest = { order: sObj.x.startsWith("-") ? "desc" : "asc", reduce: red, limit: lim, byField: sObj.x.replace(/^-/, "") };
				if (typeof sObj.y === "string") sortYRequest = { order: sObj.y.startsWith("-") ? "desc" : "asc", reduce: red, limit: lim, byField: sObj.y.replace(/^-/, "") };
			}
		}

		const pm: PreparedMark = {
			tag,
			props: mp,
			text: m.text,
			rows,
			xSpec,
			ySpec,
			x1Spec,
			x2Spec,
			y1Spec,
			y2Spec,
			fillLiteral: fillParsed.literal,
			fillChannel: fillParsed.channel,
			strokeLiteral: strokeParsed.literal,
			strokeChannel: strokeParsed.channel,
			zChannel: typeof mp.z === "string" ? mp.z : undefined,
			rChannel: typeof mp.r === "string" ? mp.r : undefined,
			symbolChannel: typeof mp.symbol === "string" && mp.symbol.length > 1 ? mp.symbol : undefined,
			textChannel: typeof mp.text === "string" && rows.some((r) => Object.prototype.hasOwnProperty.call(r, mp.text as string)) ? mp.text : undefined,
		};

		if (markFxField) {
			pm.fxVals = rows.map((r) => String(r[markFxField] ?? ""));
			for (const v of pm.fxVals) if (v !== "") fxDomainSet.add(v);
		}
		if (markFyField) {
			pm.fyVals = rows.map((r) => String(r[markFyField] ?? ""));
			for (const v of pm.fyVals) if (v !== "") fyDomainSet.add(v);
		}

		const xs = xSpec !== undefined ? resolveChannel(rows, xSpec) : [];
		const ys = ySpec !== undefined ? resolveChannel(rows, ySpec) : [];
		const x1s = x1Spec !== undefined ? resolveChannel(rows, x1Spec) : [];
		const x2s = x2Spec !== undefined ? resolveChannel(rows, x2Spec) : [];
		const y1s = y1Spec !== undefined ? resolveChannel(rows, y1Spec) : [];
		const y2s = y2Spec !== undefined ? resolveChannel(rows, y2Spec) : [];

		const offsetMode = mp.offset === "normalize" || mp.offset === "center" ? mp.offset : "zero";
		const wantStackY =
			(tag === "BarY" || tag === "RectY" || tag === "AreaY") &&
			!mp.grouped &&
			(Boolean(mp.stack) || Boolean(mp.offset) || (Boolean(fillParsed.channel) && y1Spec === undefined && y2Spec === undefined));
		const wantStackX =
			(tag === "BarX" || tag === "RectX") &&
			!mp.grouped &&
			(Boolean(mp.stack) || Boolean(mp.offset));

		if (wantStackY && rows.length > 0) {
			const keys = rows.map((_, i) => `${pm.fxVals?.[i] ?? ""}|${pm.fyVals?.[i] ?? ""}|${String(x1s[i] ?? xs[i] ?? i)}`);
			const dupes = new Set(keys).size < keys.length;
			if (dupes || mp.offset === "normalize" || mp.stack === true) {
				const intervals = computeStack(keys, ys.map((v) => Number(v) || 0), offsetMode);
				pm.stackY = new Map();
				for (let i = 0; i < intervals.length; i++) {
					pm.stackY.set(i, [intervals[i]!.v1, intervals[i]!.v2]);
					yRawValues.push(intervals[i]!.v1, intervals[i]!.v2);
				}
				if (offsetMode === "normalize" && yCfg.percent === undefined) yCfg.percent = true;
			}
		}
		if (wantStackX && rows.length > 0) {
			const keys = rows.map((_, i) => `${pm.fxVals?.[i] ?? ""}|${pm.fyVals?.[i] ?? ""}|${String(y1s[i] ?? ys[i] ?? i)}`);
			const dupes = new Set(keys).size < keys.length;
			if (dupes || mp.offset === "normalize" || mp.stack === true) {
				const intervals = computeStack(keys, xs.map((v) => Number(v) || 0), offsetMode);
				pm.stackX = new Map();
				for (let i = 0; i < intervals.length; i++) {
					pm.stackX.set(i, [intervals[i]!.v1, intervals[i]!.v2]);
					xRawValues.push(intervals[i]!.v1, intervals[i]!.v2);
				}
				if (offsetMode === "normalize" && xCfg.percent === undefined) xCfg.percent = true;
			}
		}

		const isAnnotationMark = tag === "RuleX" || tag === "RuleY" || tag === "TextMark";
		const pushDomainVal = (arr: unknown[], v: unknown) => {
			if (v === undefined || v === null) return;
			if (isAnnotationMark && typeof v === "string" && parseTimeValue(v) === undefined) return;
			arr.push(v);
		};

		for (const v of xs) pushDomainVal(xRawValues, v);
		for (const v of x1s) pushDomainVal(xRawValues, v);
		for (const v of x2s) pushDomainVal(xRawValues, v);
		if (!pm.stackY) {
			for (const v of ys) pushDomainVal(yRawValues, v);
			for (const v of y1s) pushDomainVal(yRawValues, v);
			for (const v of y2s) pushDomainVal(yRawValues, v);
		}

		const cChan = fillParsed.channel ?? strokeParsed.channel;
		if (cChan) for (const r of rows) if (r[cChan] !== undefined) colorRawValues.push(r[cChan]);
		if (pm.rChannel) for (const r of rows) { const n = Number(r[pm.rChannel]); if (Number.isFinite(n)) rRawValues.push(n); }
		if (pm.symbolChannel) for (const r of rows) if (r[pm.symbolChannel] !== undefined) symbolRawValues.push(String(r[pm.symbolChannel]));

		prepared.push(pm);
	}

	if (prepared.length === 0) return "";

	// Scale types & domains
	const xIsTime = xCfg.type === "time" || (!requireXBand && xCfg.type === undefined && isTimeSeriesValues(xRawValues));
	const yIsTime = yCfg.type === "time" || (!requireYBand && yCfg.type === undefined && isTimeSeriesValues(yRawValues));

	const xKind =
		xCfg.type === "band" || xCfg.type === "point"
			? "categorical"
			: xIsTime || xCfg.type === "linear" || xCfg.type === "log" || xCfg.type === "symlog"
				? "numeric"
				: requireXBand
					? "categorical"
					: inferChannelKind(xRawValues);

	const yKind =
		yCfg.type === "band" || yCfg.type === "point"
			? "categorical"
			: yIsTime || yCfg.type === "linear" || yCfg.type === "log" || yCfg.type === "symlog"
				? "numeric"
				: requireYBand
					? "categorical"
					: inferChannelKind(yRawValues);

	const uniqueStrings = (vals: unknown[]): string[] => {
		const seen = new Set<string>();
		const out: string[] = [];
		for (const v of vals) {
			if (v === null || v === undefined || v === "") continue;
			const s = String(v);
			if (!seen.has(s)) {
				seen.add(s);
				out.push(s);
			}
		}
		return out;
	};

	let xCatDomain = xKind === "categorical" ? (Array.isArray(xCfg.domain) ? xCfg.domain.map(String) : uniqueStrings(xRawValues)) : [];
	let yCatDomain = yKind === "categorical" ? (Array.isArray(yCfg.domain) ? yCfg.domain.map(String) : uniqueStrings(yRawValues)) : [];

	if (sortXRequest && xCatDomain.length > 0) {
		const valsByCat = new Map<string, number[]>();
		for (const pm of prepared) {
			const xs = resolveChannel(pm.rows, pm.xSpec);
			const ys = resolveChannel(pm.rows, pm.ySpec);
			for (let i = 0; i < pm.rows.length; i++) {
				const k = String(xs[i] ?? "");
				const v = pm.stackY?.get(i)?.[1] ?? Number(ys[i]);
				if (!Number.isFinite(v)) continue;
				const arr = valsByCat.get(k) ?? [];
				arr.push(v);
				valsByCat.set(k, arr);
			}
		}
		xCatDomain = sortOrdinalDomain(xCatDomain, valsByCat, sortXRequest.order, sortXRequest.reduce, sortXRequest.limit);
	}
	if (sortYRequest && yCatDomain.length > 0) {
		const valsByCat = new Map<string, number[]>();
		for (const pm of prepared) {
			const xs = resolveChannel(pm.rows, pm.xSpec);
			const ys = resolveChannel(pm.rows, pm.ySpec);
			for (let i = 0; i < pm.rows.length; i++) {
				const k = String(ys[i] ?? "");
				const v = pm.stackX?.get(i)?.[1] ?? Number(xs[i]);
				if (!Number.isFinite(v)) continue;
				const arr = valsByCat.get(k) ?? [];
				arr.push(v);
				valsByCat.set(k, arr);
			}
		}
		yCatDomain = sortOrdinalDomain(yCatDomain, valsByCat, sortYRequest.order, sortYRequest.reduce, sortYRequest.limit);
	}

	const toAxisNum = (v: unknown, isTime: boolean): number | undefined => {
		if (isTime) return parseTimeValue(v) ?? (isNumVal(v) ? v : undefined);
		return isNumVal(v) ? v : undefined;
	};
	const xNums = xRawValues.map((v) => toAxisNum(v, xIsTime)).filter(isNumVal);
	const yNums = yRawValues.map((v) => toAxisNum(v, yIsTime)).filter(isNumVal);
	const xDom0 = toAxisNum(xCfg.domain?.[0], xIsTime);
	const xDom1 = toAxisNum(xCfg.domain?.[1], xIsTime);
	const yDom0 = toAxisNum(yCfg.domain?.[0], yIsTime);
	const yDom1 = toAxisNum(yCfg.domain?.[1], yIsTime);
	const xNumExtent: [number, number] = [
		xDom0 !== undefined ? xDom0 : xNums.length > 0 ? Math.min(...xNums) : 0,
		xDom1 !== undefined ? xDom1 : xNums.length > 0 ? Math.max(...xNums) : 1,
	];
	const yNumExtent: [number, number] = [
		yDom0 !== undefined ? yDom0 : yNums.length > 0 ? Math.min(...yNums) : 0,
		yDom1 !== undefined ? yDom1 : yNums.length > 0 ? Math.max(...yNums) : 1,
	];

	const colorScale: ColorScale | undefined =
		colorRawValues.length > 0 ? createColorScale(colorRawValues, palette, colorCfg, cardBg) : undefined;
	const rMin = rRawValues.length > 0 ? Math.min(...rRawValues) : 0;
	const rMax = rRawValues.length > 0 ? Math.max(...rRawValues) : 1;
	const symbolMap = new Map<string, number>();
	for (const s of uniqueStrings(symbolRawValues)) symbolMap.set(s, symbolMap.size);

	const fxValues = fxDomainSet.size > 0 ? [...fxDomainSet] : [""];
	const fyValues = fyDomainSet.size > 0 ? [...fyDomainSet] : [""];
	const hasFx = fxDomainSet.size > 1;
	const hasFy = fyDomainSet.size > 1;
	const isCellPlot = prepared.some((m) => m.tag === "Cell");
	const showYAxis = yCfg.axis !== null && yCfg.axis !== false && yCfg.axis !== "none";
	const showXAxis = xCfg.axis !== null && xCfg.axis !== false && xCfg.axis !== "none";

	const title = typeof plotProps.title === "string" ? plotProps.title : undefined;
	const subtitle = typeof plotProps.subtitle === "string" ? plotProps.subtitle : undefined;
	const showLegend =
		colorCfg.legend !== false &&
		(Boolean(colorScale) || symbolMap.size > 0 || prepared.some((m) => typeof m.props.name === "string"));

	// Compute crisp layout heights in pixels
	const padX = 24;
	const padY = 20;
	const hasContinuousRamp = Boolean(colorScale && (colorScale.kind === "sequential" || colorScale.kind === "diverging") && colorScale.ramp);
	const hasSwatchLegend = showLegend && !hasContinuousRamp;
	const titleH = title || subtitle ? 26 : 0;
	const legendH = hasSwatchLegend ? 24 : 0;
	const yAxisTitle = yCfg.label === null ? undefined : yCfg.label;
	const xAxisTitle = xCfg.label === null ? undefined : xCfg.label;
	const yTitleH = showYAxis && yAxisTitle ? 18 : 0;
	const xAxisH = showXAxis ? (xAxisTitle ? 44 : 28) : 8;

	const defaultBodyH = hasFy
		? fyValues.length * 115 + (fyValues.length - 1) * 24
		: isCellPlot
			? Math.max(120, yCatDomain.length * 36)
			: yKind === "categorical"
				? Math.max(140, yCatDomain.length * 34)
				: 215;

	const totalH = opts.height ?? (padY * 2 + titleH + legendH + yTitleH + defaultBodyH + xAxisH + (hasFx ? 22 : 0));

	// Estimate Y label gutter width
	const probeYScale: PositionScale =
		yKind === "categorical"
			? createBandScale(yCatDomain, [0, defaultBodyH], { padding: isCellPlot ? 0.08 : 0.18 })
			: createContinuousScale(yNumExtent, [defaultBodyH, 0], {
					type: (yCfg.type as "linear" | "log" | "symlog" | "time") ?? (yIsTime ? "time" : "linear"),
					nice: yCfg.nice ?? true,
					zero: yCfg.zero ?? preferYZero,
					reverse: yCfg.reverse,
					percent: yCfg.percent,
					tickCount: 5,
				});
	const probeYTicks = Array.isArray(yCfg.ticks) ? yCfg.ticks : probeYScale.ticks();
	const probeYLabels =
		probeYScale.kind === "continuous" && probeYScale.type === "time"
			? formatTimeTicks(probeYTicks.map((t) => toAxisNum(t, true) ?? 0))
			: formatTickSet(probeYTicks, { prefix: yCfg.prefix, unit: yCfg.unit, percent: yCfg.percent });
	const maxYChars = showYAxis ? Math.max(2, ...probeYLabels.map((s) => s.length)) : 0;
	const leftGutter = showYAxis ? Math.min(130, Math.max(46, maxYChars * 7.8 + 16)) : 8;
	const rightMargin = 20;

	const defs: string[] = [];
	const out: string[] = [];
	let curY = padY;

	// Header title + optional top-right continuous colorbar gradient
	if (title || subtitle) {
		if (title) {
			out.push(`<text x="${padX}" y="${curY + 15}" fill="${palette.text}" font-family="${font}" font-size="14.5" font-weight="600">${esc(title)}</text>`);
		}
		if (subtitle && !hasContinuousRamp) {
			out.push(`<text x="${W - padX}" y="${curY + 15}" text-anchor="end" fill="${palette.dim}" font-family="${font}" font-size="11.5">${esc(subtitle)}</text>`);
		}
		if (showLegend && hasContinuousRamp && colorScale?.ramp) {
			const dom = colorScale.domain as number[];
			const loLbl = formatSingleValue(dom[0] ?? 0);
			const hiLbl = formatSingleValue(dom[dom.length - 1] ?? 1);
			const gradId = "ansiplot-ramp";
			const stops = [0, 0.25, 0.5, 0.75, 1]
				.map((t) => `<stop offset="${Math.round(t * 100)}%" stop-color="${colorScale.ramp!(t)}"/>`)
				.join("");
			defs.push(`<linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="0%">${stops}</linearGradient>`);
			const barW = 108;
			const barH = 9;
			const hiW = hiLbl.length * 7 + 8;
			const bx = W - padX - hiW - barW;
			const by = curY + 5;
			out.push(`<text x="${(bx - 6).toFixed(1)}" y="${(by + 9).toFixed(1)}" text-anchor="end" fill="${palette.dim}" font-family="${mono}" font-size="11">${esc(loLbl)}</text>`);
			out.push(`<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW}" height="${barH}" rx="2.5" fill="url(#${gradId})"/>`);
			out.push(`<text x="${(bx + barW + 6).toFixed(1)}" y="${(by + 9).toFixed(1)}" fill="${palette.dim}" font-family="${mono}" font-size="11">${esc(hiLbl)}</text>`);
		}
		curY += titleH + (hasContinuousRamp ? 10 : 4);
	}

	// Swatch Legend
	if (hasSwatchLegend) {
		let lx = padX;
		const cy = curY + 8;
		if (colorScale && (colorScale.kind === "categorical" || colorScale.kind === "threshold")) {
			for (const sw of colorScale.swatches()) {
				const symIdx = symbolMap.get(sw.label);
				if (symIdx !== undefined) {
					out.push(drawSymbolSvg(symIdx, lx + 5, cy, 4.2, sw.color, cardBg));
				} else if (legendShape === "line") {
					out.push(`<line x1="${lx}" y1="${cy}" x2="${lx + 12}" y2="${cy}" stroke="${sw.color}" stroke-width="2.6" stroke-linecap="round"/>`);
				} else if (legendShape === "bar") {
					out.push(`<rect x="${lx}" y="${cy - 4.5}" width="9" height="9" rx="2" fill="${sw.color}"/>`);
				} else {
					out.push(`<circle cx="${lx + 4.5}" cy="${cy}" r="4.2" fill="${sw.color}"/>`);
				}
				const lblX = lx + (legendShape === "line" ? 17 : 14);
				out.push(`<text x="${lblX}" y="${cy + 4}" fill="${palette.muted}" font-family="${font}" font-size="11.5">${esc(sw.label)}</text>`);
				lx = lblX + sw.label.length * 6.8 + 16;
			}
		} else {
			for (const m of prepared) {
				const name = typeof m.props.name === "string" ? m.props.name : undefined;
				if (!name) continue;
				const c = m.strokeLiteral ?? m.fillLiteral ?? palette.accent;
				if (m.tag.startsWith("Line") || m.tag.startsWith("Rule")) {
					out.push(`<line x1="${lx}" y1="${cy}" x2="${lx + 12}" y2="${cy}" stroke="${c}" stroke-width="2.4" stroke-linecap="round"${m.tag.startsWith("Rule") ? ' stroke-dasharray="3 2"' : ""}/>`);
				} else if (m.tag.startsWith("Bar") || m.tag.startsWith("Rect") || m.tag.startsWith("Area")) {
					out.push(`<rect x="${lx}" y="${cy - 4.5}" width="9" height="9" rx="2" fill="${c}"/>`);
				} else {
					out.push(`<circle cx="${lx + 4.5}" cy="${cy}" r="4.2" fill="${c}"/>`);
				}
				out.push(`<text x="${lx + 16}" y="${cy + 4}" fill="${palette.muted}" font-family="${font}" font-size="11.5">${esc(name)}</text>`);
				lx += 16 + name.length * 6.8 + 16;
			}
		}
		curY += legendH;
	}

	if (showYAxis && yAxisTitle) {
		out.push(`<text x="${padX}" y="${curY + 11}" fill="${palette.dim}" font-family="${font}" font-size="11">↑ ${esc(yAxisTitle)}</text>`);
		curY += yTitleH;
	}

	const plotAreaLeft = padX + leftGutter;
	const plotAreaW = Math.max(120, W - plotAreaLeft - rightMargin);
	const plotAreaTop = curY;
	const plotAreaH = Math.max(80, totalH - padY - xAxisH - plotAreaTop);

	const fxGap = hasFx ? 20 : 0;
	const fyGap = hasFy ? 26 : 0;
	const fxHeaderH = hasFx ? 20 : 0;
	const fyHeaderH = hasFy ? 18 : 0;
	const panelW = (plotAreaW - (fxValues.length - 1) * fxGap) / fxValues.length;
	const panelRowH = (plotAreaH - (fyValues.length - 1) * fyGap) / fyValues.length;
	const panelH = Math.max(50, panelRowH - fxHeaderH - fyHeaderH);

	const rowColor = (pm: PreparedMark, rowIdx: number, preferStroke: boolean): string => {
		const lit = preferStroke ? (pm.strokeLiteral ?? pm.fillLiteral) : (pm.fillLiteral ?? pm.strokeLiteral);
		if (lit) return lit;
		const chan = preferStroke ? (pm.strokeChannel ?? pm.fillChannel) : (pm.fillChannel ?? pm.strokeChannel);
		if (chan && colorScale) return colorScale.apply(pm.rows[rowIdx]?.[chan]);
		return palette.accent;
	};

	for (let fyIdx = 0; fyIdx < fyValues.length; fyIdx++) {
		const fyVal = fyValues[fyIdx]!;
		const rowTop = plotAreaTop + fyIdx * (panelRowH + fyGap);
		if (hasFy) {
			out.push(`<text x="${plotAreaLeft}" y="${rowTop + 13}" fill="${palette.text}" font-family="${font}" font-size="12" font-weight="600">${esc(fyVal)}</text>`);
		}

		for (let fxIdx = 0; fxIdx < fxValues.length; fxIdx++) {
			const fxVal = fxValues[fxIdx]!;
			const pX = plotAreaLeft + fxIdx * (panelW + fxGap);
			const pY = rowTop + fyHeaderH + fxHeaderH;
			const pW = panelW;
			const pH = panelH;

			if (hasFx && fyIdx === 0) {
				out.push(`<text x="${(pX + pW / 2).toFixed(1)}" y="${(rowTop + fyHeaderH + 13).toFixed(1)}" text-anchor="middle" fill="${palette.muted}" font-family="${font}" font-size="12" font-weight="600">${esc(fxVal)}</text>`);
			}

			const defaultXBandPad = isCellPlot ? 0.08 : 0.22;
			const xScale: PositionScale =
				xKind === "categorical"
					? xCfg.type === "point" || (!requireXBand && prepared.every((m) => m.tag === "Dot" || m.tag === "LineY" || m.tag === "Line" || m.tag === "AreaY"))
						? createPointScale(xCatDomain, [pX + 12, pX + pW - 12], { padding: xCfg.padding ?? 0.25, align: xCfg.align, reverse: xCfg.reverse })
						: createBandScale(xCatDomain, [pX, pX + pW], { padding: xCfg.padding ?? defaultXBandPad, paddingInner: xCfg.paddingInner, paddingOuter: xCfg.paddingOuter, align: xCfg.align, reverse: xCfg.reverse })
					: createContinuousScale(xNumExtent, [pX, pX + pW], {
							type: (xCfg.type as "linear" | "log" | "symlog" | "time") ?? (xIsTime ? "time" : "linear"),
							nice: xCfg.nice ?? true,
							zero: xCfg.zero ?? preferXZero,
							reverse: xCfg.reverse,
							clamp: xCfg.clamp,
							percent: xCfg.percent,
							base: xCfg.base,
							constant: xCfg.constant,
							tickCount: Math.max(3, Math.min(7, Math.floor(pW / 80))),
						});

			const yScale: PositionScale =
				yKind === "categorical"
					? yCfg.type === "point"
						? createPointScale(yCatDomain, [pY + 10, pY + pH - 10], { padding: yCfg.padding, align: yCfg.align, reverse: yCfg.reverse })
						: createBandScale(yCatDomain, [pY, pY + pH], { padding: yCfg.padding ?? (isCellPlot ? 0.08 : 0.22), paddingInner: yCfg.paddingInner, paddingOuter: yCfg.paddingOuter, align: yCfg.align, reverse: yCfg.reverse })
					: createContinuousScale(yNumExtent, [pY + pH, pY], {
							type: (yCfg.type as "linear" | "log" | "symlog" | "time") ?? (yIsTime ? "time" : "linear"),
							nice: yCfg.nice ?? true,
							zero: yCfg.zero ?? preferYZero,
							reverse: yCfg.reverse,
							clamp: yCfg.clamp,
							percent: yCfg.percent,
							base: yCfg.base,
							constant: yCfg.constant,
							tickCount: Math.max(3, Math.min(6, Math.floor(pH / 38))),
						});

			const yTickVals = Array.isArray(yCfg.ticks) ? yCfg.ticks : yScale.ticks();
			const yTickLabels =
				yScale.kind === "continuous" && yScale.type === "time"
					? formatTimeTicks(yTickVals.map((t) => toAxisNum(t, true) ?? 0))
					: formatTickSet(yTickVals, { prefix: yCfg.prefix, unit: yCfg.unit, percent: yCfg.percent });

			const xTickVals = Array.isArray(xCfg.ticks) ? xCfg.ticks : xScale.ticks();
			const xTickLabels =
				xScale.kind === "continuous" && xScale.type === "time"
					? formatTimeTicks(xTickVals.map((t) => toAxisNum(t, true) ?? 0))
					: formatTickSet(xTickVals, { prefix: xCfg.prefix, unit: xCfg.unit, percent: xCfg.percent });

			// Gridlines
			const isScatter = xKind === "numeric" && yKind === "numeric" && prepared.some((m) => m.tag === "Dot");
			const drawYGrid = yCfg.grid ?? (globalGrid && yKind === "numeric");
			const drawXGrid = xCfg.grid ?? (globalGrid && xKind === "numeric" && (yKind === "categorical" || isScatter));

			if (drawYGrid) {
				for (const tv of yTickVals) {
					const ry = scalePos(yScale, tv);
					if (ry === undefined) continue;
					out.push(`<line x1="${pX.toFixed(1)}" y1="${ry.toFixed(1)}" x2="${(pX + pW).toFixed(1)}" y2="${ry.toFixed(1)}" stroke="${palette.border}" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="2 3"/>`);
				}
			}
			if (drawXGrid) {
				for (const tv of xTickVals) {
					const rx = scalePos(xScale, tv);
					if (rx === undefined) continue;
					out.push(`<line x1="${rx.toFixed(1)}" y1="${pY.toFixed(1)}" x2="${rx.toFixed(1)}" y2="${(pY + pH).toFixed(1)}" stroke="${palette.border}" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="2 3"/>`);
				}
			}

			// Left Y-axis
			if (showYAxis && fxIdx === 0) {
				if (!isCellPlot) {
					out.push(`<line x1="${pX.toFixed(1)}" y1="${pY.toFixed(1)}" x2="${pX.toFixed(1)}" y2="${(pY + pH).toFixed(1)}" stroke="${palette.border}" stroke-width="1"/>`);
				}
				for (let i = 0; i < yTickVals.length; i++) {
					const ry = scalePos(yScale, yTickVals[i]);
					if (ry === undefined) continue;
					if (yKind === "numeric" && !isCellPlot) {
						out.push(`<line x1="${(pX - 4).toFixed(1)}" y1="${ry.toFixed(1)}" x2="${pX.toFixed(1)}" y2="${ry.toFixed(1)}" stroke="${palette.border}" stroke-width="1"/>`);
					}
					out.push(`<text x="${(pX - 9).toFixed(1)}" y="${(ry + 4).toFixed(1)}" text-anchor="end" fill="${yKind === "categorical" ? palette.muted : palette.dim}" font-family="${yKind === "categorical" ? font : mono}" font-size="11">${esc(yTickLabels[i] ?? "")}</text>`);
				}
			}

			// Bottom X-axis
			if (showXAxis && fyIdx === fyValues.length - 1) {
				const ay = pY + pH;
				if (!isCellPlot) {
					out.push(`<line x1="${pX.toFixed(1)}" y1="${ay.toFixed(1)}" x2="${(pX + pW).toFixed(1)}" y2="${ay.toFixed(1)}" stroke="${palette.border}" stroke-width="1"/>`);
				}
				let lastRight = -Infinity;
				for (let i = 0; i < xTickVals.length; i++) {
					const rx = scalePos(xScale, xTickVals[i]);
					if (rx === undefined) continue;
					const lbl = xTickLabels[i] ?? "";
					const approxW = lbl.length * 6.8;
					if (rx - approxW / 2 < lastRight + 8) continue;
					if (xKind === "numeric" && !isCellPlot) {
						out.push(`<line x1="${rx.toFixed(1)}" y1="${ay.toFixed(1)}" x2="${rx.toFixed(1)}" y2="${(ay + 4).toFixed(1)}" stroke="${palette.border}" stroke-width="1"/>`);
					}
					out.push(`<text x="${rx.toFixed(1)}" y="${(ay + 18).toFixed(1)}" text-anchor="middle" fill="${palette.dim}" font-family="${xKind === "categorical" ? font : mono}" font-size="11">${esc(lbl)}</text>`);
					lastRight = rx + approxW / 2;
				}
			}

			const matchesFacet = (pm: PreparedMark, rowIdx: number): boolean => {
				if (hasFx && pm.fxVals && pm.fxVals[rowIdx] !== fxVal) return false;
				if (hasFy && pm.fyVals && pm.fyVals[rowIdx] !== fyVal) return false;
				return true;
			};

			const deferredLabels: string[] = [];
			const placedRuleLabelBoxes: Array<{ x0: number; x1: number; y: number }> = [];

			// Paint marks in declared layer order
			for (const pm of prepared) {
				const { tag, props: mp } = pm;

				if (tag === "RuleY") {
					const ys = resolveChannel(pm.rows, pm.ySpec);
					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						const ry = scalePos(yScale, ys[i]);
						if (ry === undefined) continue;
						const isZero = Number(ys[i]) === 0 && !pm.strokeLiteral && !mp.label;
						const col = pm.strokeLiteral ?? (isZero ? palette.muted : palette.dim);
						const dash = mp.solid || isZero ? "" : ' stroke-dasharray="4 3"';
						out.push(`<line x1="${pX.toFixed(1)}" y1="${ry.toFixed(1)}" x2="${(pX + pW).toFixed(1)}" y2="${ry.toFixed(1)}" stroke="${col}" stroke-width="${isZero ? 1.3 : 1.2}"${dash}/>`);
						if (typeof mp.label === "string" && mp.label) {
							const lblW = mp.label.length * 6.4 + 8;
							const lx = pX + pW - 4 - lblW;
							const ly = ry - 5;
							deferredLabels.push(
								`<rect x="${lx.toFixed(1)}" y="${(ly - 11).toFixed(1)}" width="${lblW.toFixed(1)}" height="14" rx="3" fill="${palette.bg}" fill-opacity="0.78"/>` +
									`<text x="${(pX + pW - 8).toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="end" fill="${col}" font-family="${font}" font-size="11" font-weight="500">${esc(mp.label)}</text>`,
							);
						}
					}
					continue;
				}

				if (tag === "RuleX") {
					const xs = resolveChannel(pm.rows, pm.xSpec);
					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						const rx = scalePos(xScale, xs[i]);
						if (rx === undefined) continue;
						const isZero = Number(xs[i]) === 0 && !pm.strokeLiteral && !mp.label;
						const col = pm.strokeLiteral ?? (isZero ? palette.muted : palette.text);
						const lineCol = pm.strokeLiteral ?? palette.muted;
						const dash = mp.solid || isZero ? "" : ' stroke-dasharray="4 3"';
						out.push(`<line x1="${rx.toFixed(1)}" y1="${pY.toFixed(1)}" x2="${rx.toFixed(1)}" y2="${(pY + pH).toFixed(1)}" stroke="${lineCol}" stroke-opacity="0.85" stroke-width="${isZero ? 1.3 : 1.25}"${dash}/>`);
						if (typeof mp.label === "string" && mp.label) {
							const nearRight = rx > pX + pW * 0.75;
							const lblW = mp.label.length * 6.5 + 10;
							const x0 = nearRight ? rx - 5 - lblW : rx + 5;
							const x1 = x0 + lblW;
							let ly = pY + 13;
							while (placedRuleLabelBoxes.some((b) => Math.abs(b.y - ly) < 15 && !(x1 < b.x0 - 4 || x0 > b.x1 + 4))) {
								ly += 16;
							}
							placedRuleLabelBoxes.push({ x0, x1, y: ly });
							deferredLabels.push(
								`<rect x="${x0.toFixed(1)}" y="${(ly - 11).toFixed(1)}" width="${lblW.toFixed(1)}" height="15" rx="3" fill="${palette.bg}" fill-opacity="0.82"/>` +
									`<text x="${(x0 + 5).toFixed(1)}" y="${ly.toFixed(1)}" fill="${col}" font-family="${font}" font-size="10.5" font-weight="600">${esc(mp.label)}</text>`,
							);
						}
					}
					continue;
				}

				if (tag === "Cell") {
					const xs = resolveChannel(pm.rows, pm.xSpec);
					const ys = resolveChannel(pm.rows, pm.ySpec);
					const fills = pm.fillChannel ? resolveChannel(pm.rows, pm.fillChannel) : [];
					const showVal = Boolean(mp.label);
					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						if (xScale.kind !== "band" || yScale.kind !== "band") continue;
						const x0 = xScale.apply(String(xs[i] ?? ""));
						const y0 = yScale.apply(String(ys[i] ?? ""));
						if (x0 === undefined || y0 === undefined) continue;
						const cw = Math.max(2, xScale.bandwidth);
						const ch = Math.max(2, yScale.bandwidth);
						const col = rowColor(pm, i, false);
						out.push(`<rect x="${x0.toFixed(1)}" y="${y0.toFixed(1)}" width="${cw.toFixed(1)}" height="${ch.toFixed(1)}" rx="3" fill="${col}"/>`);
						if (showVal && fills[i] !== undefined) {
							const txt = formatSingleValue(fills[i]);
							out.push(`<text x="${(x0 + cw / 2).toFixed(1)}" y="${(y0 + ch / 2 + 4).toFixed(1)}" text-anchor="middle" fill="${contrastTextOn(col)}" font-family="${mono}" font-size="11.5" font-weight="600">${esc(txt)}</text>`);
						}
					}
					continue;
				}

				if (tag === "BarX") {
					const xs = resolveChannel(pm.rows, pm.xSpec);
					const ys = resolveChannel(pm.rows, pm.ySpec);
					const x1s = pm.x1Spec !== undefined ? resolveChannel(pm.rows, pm.x1Spec) : undefined;
					const x2s = pm.x2Spec !== undefined ? resolveChannel(pm.rows, pm.x2Spec) : undefined;
					const showLabels = Boolean(mp.label);
					const groupCol = pm.fillChannel;
					const groups = Boolean(mp.grouped) && groupCol ? [...new Set(pm.rows.map((r) => String(r[groupCol] ?? "")))] : [];

					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						let y0: number;
						let bh: number;
						if (yScale.kind === "band") {
							const a = yScale.apply(String(ys[i] ?? ""));
							if (a === undefined) continue;
							y0 = a;
							bh = yScale.bandwidth;
							if (groups.length > 1 && groupCol) {
								const gi = groups.indexOf(String(pm.rows[i]?.[groupCol] ?? ""));
								if (gi >= 0) {
									const sub = bh / groups.length;
									y0 += gi * sub;
									bh = Math.max(2, sub - 2);
								}
							}
						} else {
							const py = scalePos(yScale, ys[i]);
							if (py === undefined) continue;
							bh = 12;
							y0 = py - bh / 2;
						}
						const stacked = pm.stackX?.get(i);
						const v1 = stacked ? stacked[0] : x1s ? Number(x1s[i]) : 0;
						const v2 = stacked ? stacked[1] : x2s ? Number(x2s[i]) : Number(xs[i]);
						if (!Number.isFinite(v1) || !Number.isFinite(v2) || Math.abs(v2 - v1) <= 1e-12) continue;
						const px1 = scalePos(xScale, v1);
						const px2 = scalePos(xScale, v2);
						if (px1 === undefined || px2 === undefined) continue;
						const bw = Math.max(1.5, Math.abs(px2 - px1));
						const left = px2 >= px1 ? px1 : px1 - bw;
						const col = rowColor(pm, i, false);
						out.push(`<rect x="${left.toFixed(1)}" y="${y0.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="2.5" fill="${col}"/>`);
						if (showLabels && !pm.stackX) {
							const lbl = formatSingleValue(v2, { prefix: xCfg.prefix, unit: xCfg.unit, percent: xCfg.percent });
							const cy = y0 + bh / 2 + 4;
							if (v2 >= 0) {
								const nearRight = left + bw > pX + pW - 44;
								if (nearRight) {
									deferredLabels.push(`<text x="${(left + bw - 8).toFixed(1)}" y="${cy.toFixed(1)}" text-anchor="end" fill="${contrastTextOn(col)}" font-family="${mono}" font-size="11" font-weight="600">${esc(lbl)}</text>`);
								} else {
									deferredLabels.push(`<text x="${(left + bw + 6).toFixed(1)}" y="${cy.toFixed(1)}" fill="${palette.text}" font-family="${mono}" font-size="11">${esc(lbl)}</text>`);
								}
							} else {
								deferredLabels.push(`<text x="${(left - 6).toFixed(1)}" y="${cy.toFixed(1)}" text-anchor="end" fill="${palette.text}" font-family="${mono}" font-size="11">${esc(lbl)}</text>`);
							}
						}
					}
					continue;
				}

				if (tag === "BarY") {
					const xs = resolveChannel(pm.rows, pm.xSpec);
					const ys = resolveChannel(pm.rows, pm.ySpec);
					const y1s = pm.y1Spec !== undefined ? resolveChannel(pm.rows, pm.y1Spec) : undefined;
					const y2s = pm.y2Spec !== undefined ? resolveChannel(pm.rows, pm.y2Spec) : undefined;
					const groupCol = pm.fillChannel;
					const groups = Boolean(mp.grouped) && groupCol ? [...new Set(pm.rows.map((r) => String(r[groupCol] ?? "")))] : [];

					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						let x0: number;
						let bw: number;
						if (xScale.kind === "band") {
							const a = xScale.apply(String(xs[i] ?? ""));
							if (a === undefined) continue;
							x0 = a;
							bw = xScale.bandwidth;
							if (groups.length > 1 && groupCol) {
								const gi = groups.indexOf(String(pm.rows[i]?.[groupCol] ?? ""));
								if (gi >= 0) {
									const sub = bw / groups.length;
									x0 += gi * sub;
									bw = Math.max(2, sub - 3);
								}
							}
						} else {
							const px = scalePos(xScale, xs[i]);
							if (px === undefined) continue;
							bw = 14;
							x0 = px - bw / 2;
						}
						const stacked = pm.stackY?.get(i);
						const v1 = stacked ? stacked[0] : y1s ? Number(y1s[i]) : 0;
						const v2 = stacked ? stacked[1] : y2s ? Number(y2s[i]) : Number(ys[i]);
						if (!Number.isFinite(v1) || !Number.isFinite(v2) || Math.abs(v2 - v1) <= 1e-12) continue;
						const py1 = scalePos(yScale, v1);
						const py2 = scalePos(yScale, v2);
						if (py1 === undefined || py2 === undefined) continue;
						const bh = Math.max(1.5, Math.abs(py2 - py1));
						const top = py2 <= py1 ? py1 - bh : py1;
						const col = rowColor(pm, i, false);
						out.push(`<rect x="${x0.toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="${pm.stackY ? "0" : "2.5"}" fill="${col}"/>`);
					}
					continue;
				}

				if (tag === "RectY" || tag === "RectX" || tag === "Rect") {
					const x1s = pm.x1Spec !== undefined ? resolveChannel(pm.rows, pm.x1Spec) : undefined;
					const x2s = pm.x2Spec !== undefined ? resolveChannel(pm.rows, pm.x2Spec) : undefined;
					const y1s = pm.y1Spec !== undefined ? resolveChannel(pm.rows, pm.y1Spec) : undefined;
					const y2s = pm.y2Spec !== undefined ? resolveChannel(pm.rows, pm.y2Spec) : undefined;
					const xs = resolveChannel(pm.rows, pm.xSpec);
					const ys = resolveChannel(pm.rows, pm.ySpec);
					const isTint = Boolean(mp.tint || (mp.opacity !== undefined && Number(mp.opacity) < 0.6));

					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						const col = rowColor(pm, i, false);
						if (tag === "RectY" || (tag === "Rect" && x1s && x2s && !isTint)) {
							const px1 = x1s ? scalePos(xScale, x1s[i]) : scalePos(xScale, xs[i]);
							const px2 = x2s ? scalePos(xScale, x2s[i]) : px1 !== undefined ? px1 + 10 : undefined;
							const stacked = pm.stackY?.get(i);
							const vy1 = stacked ? stacked[0] : y1s ? Number(y1s[i]) : 0;
							const vy2 = stacked ? stacked[1] : y2s ? Number(y2s[i]) : Number(ys[i]);
							const py1 = scalePos(yScale, vy1);
							const py2 = scalePos(yScale, vy2);
							if (px1 === undefined || px2 === undefined || py1 === undefined || py2 === undefined) continue;
							const x0 = Math.min(px1, px2) + 1;
							const bw = Math.max(1.5, Math.abs(px2 - px1) - 2);
							const top = Math.min(py1, py2);
							const bh = Math.max(1.5, Math.abs(py2 - py1));
							out.push(`<rect x="${x0.toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="${pm.stackY ? "0" : "2"}" fill="${col}"/>`);
						} else {
							const sx1 = x1s ? scalePos(xScale, x1s[i]) : pX;
							const sx2 = x2s ? scalePos(xScale, x2s[i]) : pX + pW;
							const sy1 = y1s ? scalePos(yScale, y1s[i]) : pY + pH;
							const sy2 = y2s ? scalePos(yScale, y2s[i]) : pY;
							if (sx1 === undefined || sx2 === undefined || sy1 === undefined || sy2 === undefined) continue;
							const op = Number(mp.opacity ?? 0.16);
							out.push(`<rect x="${Math.min(sx1, sx2).toFixed(1)}" y="${Math.min(sy1, sy2).toFixed(1)}" width="${Math.abs(sx2 - sx1).toFixed(1)}" height="${Math.abs(sy2 - sy1).toFixed(1)}" fill="${col}" fill-opacity="${op.toFixed(2)}"/>`);
						}
					}
					continue;
				}

				if (tag === "AreaY" || tag === "Area") {
					const xs = resolveChannel(pm.rows, pm.xSpec);
					const ys = resolveChannel(pm.rows, pm.ySpec);
					const y1s = pm.y1Spec !== undefined ? resolveChannel(pm.rows, pm.y1Spec) : undefined;
					const y2s = pm.y2Spec !== undefined ? resolveChannel(pm.rows, pm.y2Spec) : undefined;
					const groupCol = pm.zChannel ?? pm.fillChannel ?? pm.strokeChannel;
					const groups = new Map<string, Array<{ px: number; yLo: number; yHi: number; color: string }>>();

					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						const px = scalePos(xScale, xs[i]);
						const stacked = pm.stackY?.get(i);
						const v1 = stacked ? stacked[0] : y1s ? Number(y1s[i]) : 0;
						const v2 = stacked ? stacked[1] : y2s ? Number(y2s[i]) : Number(ys[i]);
						const py1 = scalePos(yScale, v1);
						const py2 = scalePos(yScale, v2);
						if (px === undefined || py1 === undefined || py2 === undefined) continue;
						const gKey = groupCol ? String(pm.rows[i]?.[groupCol] ?? "") : "";
						const arr = groups.get(gKey) ?? [];
						arr.push({ px, yLo: Math.max(py1, py2), yHi: Math.min(py1, py2), color: rowColor(pm, i, false) });
						groups.set(gKey, arr);
					}
					const alpha = Number(mp.opacity ?? (pm.stackY ? 0.65 : 0.22));
					for (const pts of groups.values()) {
						pts.sort((a, b) => a.px - b.px);
						if (pts.length < 2) continue;
						const topEdge = pts.map((p) => `${p.px.toFixed(1)},${p.yHi.toFixed(1)}`).join(" L ");
						const botEdge = [...pts].reverse().map((p) => `${p.px.toFixed(1)},${p.yLo.toFixed(1)}`).join(" L ");
						out.push(`<path d="M ${topEdge} L ${botEdge} Z" fill="${pts[0]!.color}" fill-opacity="${alpha.toFixed(2)}"/>`);
					}
					continue;
				}

				if (tag === "LineY" || tag === "Line") {
					const xs = resolveChannel(pm.rows, pm.xSpec);
					const ys = resolveChannel(pm.rows, pm.ySpec);
					const groupCol = pm.zChannel ?? pm.strokeChannel ?? pm.fillChannel;
					const winSize = Number(mp.window) || 0;
					const showDots = Boolean(mp.marker || mp.dots);
					const seriesMap = new Map<string, { color: string; pts: Array<{ px: number; py: number; yNum: number }> }>();

					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						const px = scalePos(xScale, xs[i]);
						const py = scalePos(yScale, ys[i]);
						if (px === undefined || py === undefined) continue;
						const gKey = groupCol ? String(pm.rows[i]?.[groupCol] ?? "") : "";
						let entry = seriesMap.get(gKey);
						if (!entry) {
							entry = { color: rowColor(pm, i, true), pts: [] };
							seriesMap.set(gKey, entry);
						}
						entry.pts.push({ px, py, yNum: Number(ys[i]) });
					}

					for (const s of seriesMap.values()) {
						if (xKind === "numeric" && mp.sort !== false) s.pts.sort((a, b) => a.px - b.px);
						if (winSize > 1 && yScale.kind === "continuous") {
							const sm = applyWindow(s.pts.map((p) => p.yNum), winSize, "mean");
							for (let i = 0; i < s.pts.length; i++) s.pts[i]!.py = yScale.apply(sm[i]!);
						}
						if (s.pts.length >= 2) {
							const d = s.pts.map((p, idx) => `${idx === 0 ? "M" : "L"} ${p.px.toFixed(1)} ${p.py.toFixed(1)}`).join(" ");
							out.push(`<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`);
						}
						if (showDots) {
							for (const p of s.pts) {
								out.push(`<circle cx="${p.px.toFixed(1)}" cy="${p.py.toFixed(1)}" r="3.6" fill="${s.color}" stroke="${cardBg}" stroke-width="1.3"/>`);
							}
						}
					}
					continue;
				}

				if (tag === "Link") {
					const x1s = resolveChannel(pm.rows, pm.x1Spec ?? pm.xSpec);
					const x2s = resolveChannel(pm.rows, pm.x2Spec ?? pm.xSpec);
					const y1s = resolveChannel(pm.rows, pm.y1Spec ?? pm.ySpec);
					const y2s = resolveChannel(pm.rows, pm.y2Spec ?? pm.ySpec);
					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						const px1 = scalePos(xScale, x1s[i]);
						const px2 = scalePos(xScale, x2s[i]);
						const py1 = scalePos(yScale, y1s[i]);
						const py2 = scalePos(yScale, y2s[i]);
						if (px1 === undefined || px2 === undefined || py1 === undefined || py2 === undefined) continue;
						const col = pm.strokeLiteral ?? (pm.strokeChannel && colorScale ? colorScale.apply(pm.rows[i]?.[pm.strokeChannel]) : palette.muted);
						out.push(`<line x1="${px1.toFixed(1)}" y1="${py1.toFixed(1)}" x2="${px2.toFixed(1)}" y2="${py2.toFixed(1)}" stroke="${col}" stroke-width="2.2" stroke-linecap="round"/>`);
					}
					continue;
				}

				if (tag === "Dot") {
					const xs = resolveChannel(pm.rows, pm.xSpec);
					const ys = resolveChannel(pm.rows, pm.ySpec);
					const rs = pm.rChannel ? resolveChannel(pm.rows, pm.rChannel) : undefined;
					const syms = pm.symbolChannel ? resolveChannel(pm.rows, pm.symbolChannel) : undefined;
					const dense = pm.rows.length > 50;
					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						const px = scalePos(xScale, xs[i]);
						const py = scalePos(yScale, ys[i]);
						if (px === undefined || py === undefined) continue;
						const col = rowColor(pm, i, true);
						let rad = dense ? 3.2 : 4.6;
						if (rs && isNumVal(Number(rs[i]))) {
							const t = rMax === rMin ? 0.5 : Math.sqrt(Math.max(0, (Number(rs[i]) - rMin) / (rMax - rMin)));
							rad = 3 + t * 5.5;
						}
						const symIdx = syms && syms[i] !== undefined ? (symbolMap.get(String(syms[i])) ?? 0) : 0;
						if (dense && symIdx === 0) {
							out.push(`<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${rad.toFixed(1)}" fill="${col}" fill-opacity="0.82"/>`);
						} else {
							out.push(drawSymbolSvg(symIdx, px, py, rad, col, cardBg));
						}
					}
					continue;
				}

				if (tag === "BoxX" || tag === "BoxY") {
					const isHoriz = tag === "BoxX";
					const catVals = resolveChannel(pm.rows, isHoriz ? pm.ySpec : pm.xSpec);
					const numVals = resolveChannel(pm.rows, isHoriz ? pm.xSpec : pm.ySpec);
					const byCat = new Map<string, number[]>();
					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						const k = String(catVals[i] ?? "");
						const v = Number(numVals[i]);
						if (!Number.isFinite(v)) continue;
						const arr = byCat.get(k) ?? [];
						arr.push(v);
						byCat.set(k, arr);
					}
					const col = pm.fillLiteral ?? pm.strokeLiteral ?? palette.blue;
					for (const [cat, nums] of byCat.entries()) {
						const stats = computeBoxStats(cat, nums);
						if (!stats) continue;
						if (isHoriz) {
							const cy = scalePos(yScale, cat);
							const bh = yScale.kind === "band" ? Math.min(22, yScale.bandwidth * 0.72) : 16;
							const wLo = scalePos(xScale, stats.whiskerLow);
							const wHi = scalePos(xScale, stats.whiskerHigh);
							const q1 = scalePos(xScale, stats.q1);
							const med = scalePos(xScale, stats.median);
							const q3 = scalePos(xScale, stats.q3);
							if (cy === undefined || wLo === undefined || wHi === undefined || q1 === undefined || med === undefined || q3 === undefined) continue;
							out.push(`<line x1="${wLo.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${wHi.toFixed(1)}" y2="${cy.toFixed(1)}" stroke="${palette.muted}" stroke-width="1.5"/>`);
							out.push(`<line x1="${wLo.toFixed(1)}" y1="${(cy - bh * 0.35).toFixed(1)}" x2="${wLo.toFixed(1)}" y2="${(cy + bh * 0.35).toFixed(1)}" stroke="${palette.muted}" stroke-width="1.5"/>`);
							out.push(`<line x1="${wHi.toFixed(1)}" y1="${(cy - bh * 0.35).toFixed(1)}" x2="${wHi.toFixed(1)}" y2="${(cy + bh * 0.35).toFixed(1)}" stroke="${palette.muted}" stroke-width="1.5"/>`);
							out.push(`<rect x="${Math.min(q1, q3).toFixed(1)}" y="${(cy - bh / 2).toFixed(1)}" width="${Math.max(3, Math.abs(q3 - q1)).toFixed(1)}" height="${bh.toFixed(1)}" rx="2.5" fill="${col}" fill-opacity="0.82" stroke="${col}" stroke-width="1"/>`);
							out.push(`<line x1="${med.toFixed(1)}" y1="${(cy - bh / 2).toFixed(1)}" x2="${med.toFixed(1)}" y2="${(cy + bh / 2).toFixed(1)}" stroke="#ffffff" stroke-width="2.2"/>`);
							for (const o of stats.outliers) {
								const ox = scalePos(xScale, o);
								if (ox !== undefined) out.push(`<circle cx="${ox.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.4" fill="none" stroke="${palette.text}" stroke-width="1.5"/>`);
							}
						} else {
							const cx = scalePos(xScale, cat);
							const bw = xScale.kind === "band" ? Math.min(34, xScale.bandwidth * 0.55) : 22;
							const wLo = scalePos(yScale, stats.whiskerLow);
							const wHi = scalePos(yScale, stats.whiskerHigh);
							const q1 = scalePos(yScale, stats.q1);
							const med = scalePos(yScale, stats.median);
							const q3 = scalePos(yScale, stats.q3);
							if (cx === undefined || wLo === undefined || wHi === undefined || q1 === undefined || med === undefined || q3 === undefined) continue;
							out.push(`<line x1="${cx.toFixed(1)}" y1="${wLo.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${wHi.toFixed(1)}" stroke="${palette.muted}" stroke-width="1.5"/>`);
							out.push(`<line x1="${(cx - bw * 0.35).toFixed(1)}" y1="${wLo.toFixed(1)}" x2="${(cx + bw * 0.35).toFixed(1)}" y2="${wLo.toFixed(1)}" stroke="${palette.muted}" stroke-width="1.5"/>`);
							out.push(`<line x1="${(cx - bw * 0.35).toFixed(1)}" y1="${wHi.toFixed(1)}" x2="${(cx + bw * 0.35).toFixed(1)}" y2="${wHi.toFixed(1)}" stroke="${palette.muted}" stroke-width="1.5"/>`);
							out.push(`<rect x="${(cx - bw / 2).toFixed(1)}" y="${Math.min(q1, q3).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(3, Math.abs(q3 - q1)).toFixed(1)}" rx="2.5" fill="${col}" fill-opacity="0.82" stroke="${col}" stroke-width="1"/>`);
							out.push(`<line x1="${(cx - bw / 2).toFixed(1)}" y1="${med.toFixed(1)}" x2="${(cx + bw / 2).toFixed(1)}" y2="${med.toFixed(1)}" stroke="#ffffff" stroke-width="2.2"/>`);
							for (const o of stats.outliers) {
								const oy = scalePos(yScale, o);
								if (oy !== undefined) out.push(`<circle cx="${cx.toFixed(1)}" cy="${oy.toFixed(1)}" r="3.4" fill="none" stroke="${palette.text}" stroke-width="1.5"/>`);
							}
						}
					}
					continue;
				}

				if (tag === "TickX") {
					const xs = resolveChannel(pm.rows, pm.xSpec);
					const ys = pm.ySpec !== undefined ? resolveChannel(pm.rows, pm.ySpec) : undefined;
					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						const px = scalePos(xScale, xs[i]);
						if (px === undefined) continue;
						const col = pm.strokeLiteral ?? palette.text;
						if (ys && yScale.kind === "band") {
							const y0 = yScale.apply(String(ys[i] ?? ""));
							if (y0 === undefined) continue;
							out.push(`<line x1="${px.toFixed(1)}" y1="${(y0 - 3).toFixed(1)}" x2="${px.toFixed(1)}" y2="${(y0 + yScale.bandwidth + 3).toFixed(1)}" stroke="${col}" stroke-width="2.6" stroke-linecap="round"/>`);
						} else {
							out.push(`<line x1="${px.toFixed(1)}" y1="${(pY + pH - 8).toFixed(1)}" x2="${px.toFixed(1)}" y2="${(pY + pH).toFixed(1)}" stroke="${col}" stroke-width="2"/>`);
						}
					}
					continue;
				}

				if (tag === "TextMark") {
					const xs = resolveChannel(pm.rows, pm.xSpec);
					const ys = resolveChannel(pm.rows, pm.ySpec);
					const texts = pm.textChannel ? resolveChannel(pm.rows, pm.textChannel) : pm.rows.map((r) => r.text ?? pm.text ?? "");
					const dx = Number(mp.dx ?? 0) * 6;
					const dy = Number(mp.dy ?? 0) * 14;
					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						const px = scalePos(xScale, xs[i]);
						const py = scalePos(yScale, ys[i]);
						if (px === undefined || py === undefined) continue;
						const txt = String(texts[i] ?? "");
						if (!txt) continue;
						const col = pm.fillLiteral ?? pm.strokeLiteral ?? resolveColor(mp.color, palette) ?? palette.text;
						deferredLabels.push(`<text x="${(px + dx).toFixed(1)}" y="${(py + dy + 4).toFixed(1)}" fill="${col}" font-family="${font}" font-size="11.5" font-weight="${mp.bold ? "600" : "500"}">${esc(txt)}</text>`);
					}
				}
			}

			out.push(...deferredLabels);
		}
	}

	if (showXAxis && xAxisTitle) {
		out.push(`<text x="${W - rightMargin}" y="${totalH - 12}" text-anchor="end" fill="${palette.dim}" font-family="${font}" font-size="11">${esc(xAxisTitle)} →</text>`);
	}

	return [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${Math.round(totalH)}" viewBox="0 0 ${W} ${Math.round(totalH)}">`,
		defs.length > 0 ? `<defs>${defs.join("")}</defs>` : "",
		`<rect width="100%" height="100%" rx="12" fill="${outerBg}"/>`,
		`<rect x="8" y="8" width="${W - 16}" height="${Math.round(totalH) - 16}" rx="9" fill="${cardBg}" stroke="${palette.border}" stroke-opacity="0.7" stroke-width="1"/>`,
		...out,
		`</svg>`,
	]
		.filter(Boolean)
		.join("\n");
};

const evalElementProps = (el: ElementNode, scope: Scope): Record<string, unknown> => {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(el.props)) {
		if (v.kind === "expr") {
			out[k] = evalExpr(v.expr, scope);
		} else {
			out[k] = v.value;
		}
	}
	return out;
};

const collectText = (el: ElementNode, scope: Scope): string => {
	let s = "";
	for (const ch of el.children) {
		if (ch.type === "text") s += ch.value;
		else if (ch.type === "expr") {
			const val = evalExpr(ch.expr, scope);
			s += val === undefined || val === null ? "" : String(val);
		} else if (ch.type === "element") {
			s += collectText(ch, scope);
		}
	}
	return s.trim();
};

const findFirstPlot = (nodes: ElementNode["children"]): ElementNode | undefined => {
	for (const n of nodes) {
		if (n.type !== "element") continue;
		if (n.tag === "Plot") return n;
		const nested = findFirstPlot(n.children);
		if (nested) return nested;
	}
	return undefined;
};

/** Render an already-compiled <Plot> AST node directly to a High-DPI Vector SVG. */
export const renderPlotElementToHdSvg = (
	plotNode: ElementNode,
	scope: Scope,
	opts: HdSvgOptions = {},
): string => {
	const plotProps = evalElementProps(plotNode, scope);
	const marks: PlotMarkInput[] = [];
	for (const ch of plotNode.children) {
		if (ch.type !== "element") continue;
		marks.push({
			tag: ch.tag,
			props: evalElementProps(ch, scope),
			text: ch.tag === "TextMark" ? collectText(ch, scope) : undefined,
		});
	}
	return renderPlotHdSvgFromMarks(plotProps, marks, opts);
};

/**
 * Compile any ansiplot JSX string into a True High-DPI Vector SVG.
 * If the JSX contains a <Plot>, renders it natively as anti-aliased Retina vector graphics;
 * otherwise falls back seamlessly to CellBuffer.toSvg().
 */
export const renderJsxToHdSvg = (
	jsx: string,
	opts: HdSvgOptions & { scope?: Scope } = {},
): string => {
	const compiled = compileStreamingJsx(jsx);
	const scope = computeScope(compiled, opts.scope);
	const plotNode = compiled.root.tag === "Plot" ? compiled.root : findFirstPlot(compiled.root.children);
	if (!plotNode) {
		const res = renderJsx(jsx, { width: 76, theme: opts.theme, scope: opts.scope });
		return res.buffer.toSvg({ bg: getThemePalette(opts.theme).bg, fg: getThemePalette(opts.theme).text });
	}
	return renderPlotElementToHdSvg(plotNode, scope, opts);
};

export { renderPlotHdSvgFromMarks as renderPlotHdSvg };
