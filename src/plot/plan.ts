/**
 * Pure Plot Planning IR (`planPlot`).
 *
 * Single source of truth shared by BOTH the ANSI CellBuffer painter (`render.ts`)
 * and the Retina High-DPI Vector SVG painter (`hd-svg.ts`):
 *   - Normalizes raw mark rows & literal coordinates (numbers, ISO dates, categorical bands)
 *   - Applies declarative transforms (`binX`/`binY`, `groupX`/`groupY`, `stack`, `sort`, Tukey box stats)
 *   - Infers scale kinds (`linear`/`log`/`symlog`/`time`/`band`/`point`), domains, color/r/symbol scales, and `fx`/`fy` facets
 *
 * Zero rendering side effects. One fix here fixes both ANSI and HD Kitty / SVG permanently.
 */

import { resolveColor, type ThemePalette } from "../core/style.ts";
import {
	createColorScale,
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
	computeBoxStats,
	computeStack,
	normalizeRows,
	resolveChannel,
	sortOrdinalDomain,
	type BoxStats,
	type ReducerName,
	type Row,
} from "./transforms.ts";

export interface PlotMarkInput {
	tag: string;
	props: Record<string, unknown>;
	text?: string;
}

export interface PreparedMark {
	tag: string;
	props: Record<string, unknown>;
	rows: Row[];
	text?: string;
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
	boxStats?: Array<{ facetKey: string; stats: BoxStats; colorVal?: unknown }>;
}

export interface PlotPlan {
	prepared: PreparedMark[];
	title?: string;
	subtitle?: string;
	xCfg: PositionScaleConfig;
	yCfg: PositionScaleConfig;
	colorCfg: ColorScaleConfig;
	globalGrid: boolean;
	xKind: "numeric" | "categorical";
	yKind: "numeric" | "categorical";
	xIsTime: boolean;
	yIsTime: boolean;
	xCatDomain: string[];
	yCatDomain: string[];
	xNumExtent: [number, number];
	yNumExtent: [number, number];
	preferXZero: boolean;
	preferYZero: boolean;
	requireXBand: boolean;
	requireYBand: boolean;
	isCellPlot: boolean;
	inferredXLabel?: string;
	inferredYLabel?: string;
	legendShape: "line" | "bar" | "dot";
	colorScale?: ColorScale;
	rMin: number;
	rMax: number;
	symbolMap: Map<string, string>;
	symbolOrder: string[];
	fxValues: string[];
	fyValues: string[];
	hasFx: boolean;
	hasFy: boolean;
	showLegend: boolean;
	showXAxis: boolean;
	showYAxis: boolean;
}

export const SYMBOL_GLYPHS = ["●", "◆", "▲", "■", "✕", "○", "◇", "△"];

export const isNumVal = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export const toAxisNum = (v: unknown, isTime: boolean): number | undefined => {
	if (isTime) return parseTimeValue(v) ?? (isNumVal(v) ? v : undefined);
	return isNumVal(v) ? v : undefined;
};

export const scalePos = (scale: PositionScale, v: unknown): number | undefined => {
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
	return scale.kind === "band" ? scale.center(s) : scale.apply(s);
};

export const scalePosContinuousCenter = (scale: PositionScale, v: unknown): number | undefined => {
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

export const matchesFacet = (
	pm: PreparedMark,
	rowIdx: number,
	hasFx: boolean,
	fxVal: string,
	hasFy: boolean,
	fyVal: string,
): boolean => {
	if (hasFx && pm.fxVals && pm.fxVals[rowIdx] !== fxVal) return false;
	if (hasFy && pm.fyVals && pm.fyVals[rowIdx] !== fyVal) return false;
	return true;
};

export const resolveMarkRowColor = (
	pm: PreparedMark,
	rowIdx: number,
	preferStroke: boolean,
	colorScale: ColorScale | undefined,
	palette: ThemePalette,
): string => {
	const lit = preferStroke ? pm.strokeLiteral ?? pm.fillLiteral : pm.fillLiteral ?? pm.strokeLiteral;
	if (lit) return lit;
	const ch = preferStroke ? pm.strokeChannel ?? pm.fillChannel : pm.fillChannel ?? pm.strokeChannel;
	if (ch && colorScale) return colorScale.apply(pm.rows[rowIdx]?.[ch]);
	return palette.accent;
};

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

export const inferChannelKind = (vals: unknown[]): "numeric" | "categorical" => {
	const defined = vals.filter((v) => v !== null && v !== undefined && v !== "");
	if (defined.length === 0) return "numeric";
	return defined.every((v) => typeof v === "number" && Number.isFinite(v)) ? "numeric" : "categorical";
};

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

export const planPlot = (
	plotProps: Record<string, unknown>,
	rawMarks: PlotMarkInput[],
	palette: ThemePalette,
	bgHex: string,
): PlotPlan | null => {
	const plotData = normalizeRows(plotProps.data);
	const xBase = asScaleCfg(plotProps.x);
	const yBase = asScaleCfg(plotProps.y);
	const xCfg: PositionScaleConfig = {
		...xBase,
		...(plotProps.xLabel !== undefined ? { label: String(plotProps.xLabel) } : {}),
		...(plotProps.xGrid !== undefined ? { grid: Boolean(plotProps.xGrid) } : {}),
		...(plotProps.xDomain !== undefined && Array.isArray(plotProps.xDomain) ? { domain: plotProps.xDomain } : {}),
	};
	const yCfg: PositionScaleConfig = {
		...yBase,
		...(plotProps.yLabel !== undefined ? { label: String(plotProps.yLabel) } : {}),
		...(plotProps.yGrid !== undefined ? { grid: Boolean(plotProps.yGrid) } : {}),
		...(plotProps.yDomain !== undefined && Array.isArray(plotProps.yDomain) ? { domain: plotProps.yDomain } : {}),
		...(plotProps.prefix !== undefined && !yBase.prefix ? { prefix: String(plotProps.prefix) } : {}),
		...(plotProps.unit !== undefined && !yBase.unit ? { unit: String(plotProps.unit) } : {}),
		...(plotProps.zero !== undefined && yBase.zero === undefined ? { zero: Boolean(plotProps.zero) } : {}),
		...(plotProps.percent !== undefined && yBase.percent === undefined ? { percent: Boolean(plotProps.percent) } : {}),
	};
	if (plotProps.yMin !== undefined || plotProps.yMax !== undefined) {
		yCfg.domain = [
			plotProps.yMin !== undefined ? Number(plotProps.yMin) : undefined,
			plotProps.yMax !== undefined ? Number(plotProps.yMax) : undefined,
		];
	}
	if (plotProps.xMin !== undefined || plotProps.xMax !== undefined) {
		xCfg.domain = [
			plotProps.xMin !== undefined ? Number(plotProps.xMin) : undefined,
			plotProps.xMax !== undefined ? Number(plotProps.xMax) : undefined,
		];
	}
	const colorCfg: ColorScaleConfig = { ...asColorCfg(plotProps.color) };
	if (plotProps.legend !== undefined && colorCfg.legend === undefined) {
		colorCfg.legend = Boolean(plotProps.legend);
	}
	if (typeof plotProps.scheme === "string" && !colorCfg.scheme) {
		colorCfg.scheme = plotProps.scheme;
	}
	const globalGrid = Boolean(plotProps.grid);
	const fxField = typeof plotProps.fx === "string" ? plotProps.fx : undefined;
	const fyField = typeof plotProps.fy === "string" ? plotProps.fy : undefined;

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
	let inferredXLabel: string | undefined;
	let inferredYLabel: string | undefined;
	let legendShape: "line" | "bar" | "dot" = "dot";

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

		// RuleX / RuleY / Rect / TextMark literal-coordinate shorthand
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

		// Declarative transforms: binX / binY / bin / groupX / groupY
		const binCfg = mp.binX ?? mp.binY ?? mp.bin;
		if (binCfg) {
			const isBinY = mp.binY !== undefined || tag === "RectX";
			const binField = typeof binCfg === "string" ? binCfg : String(isBinY ? (ySpec ?? "value") : (xSpec ?? "value"));
			const cfgObj = binCfg && typeof binCfg === "object" ? (binCfg as Record<string, unknown>) : {};
			const thresholds = Number(mp.thresholds ?? cfgObj.thresholds) || undefined;
			const reduce = (mp.reduce ?? cfgObj.reduce ?? "count") as ReducerName;
			const valueField = typeof cfgObj.value === "string" ? cfgObj.value : undefined;
			rows = applyBin(rows, {
				field: binField,
				valueField,
				groupField,
				facetField: markFxField ?? markFyField,
				thresholds,
				reduce,
				axis: isBinY ? "y" : "x",
			});
			if (isBinY) {
				y1Spec = "y1";
				y2Spec = "y2";
				xSpec = "x";
				inferredYLabel ??= binField;
				inferredXLabel ??= reduce;
			} else {
				x1Spec = "x1";
				x2Spec = "x2";
				ySpec = "y";
				inferredXLabel ??= binField;
				inferredYLabel ??= reduce;
			}
		} else if (mp.groupX || mp.groupY) {
			const isGroupY = Boolean(mp.groupY);
			const keyField = String(isGroupY ? (ySpec ?? mp.groupY) : (xSpec ?? mp.groupX));
			const reduce = (mp.reduce ??
				(typeof mp.groupX === "string" && mp.groupX !== keyField
					? mp.groupX
					: typeof mp.groupY === "string" && mp.groupY !== keyField
						? mp.groupY
						: "count")) as ReducerName;
			const valueField = isGroupY ? (typeof xSpec === "string" ? xSpec : undefined) : (typeof ySpec === "string" ? ySpec : undefined);
			const outField = valueField ?? reduce;
			rows = applyGroup(rows, {
				keyField,
				valueField,
				groupField,
				facetField: markFxField ?? markFyField,
				reduce,
				outputField: outField,
			});
			if (isGroupY) {
				ySpec = keyField;
				xSpec = outField;
			} else {
				xSpec = keyField;
				ySpec = outField;
			}
		}

		// Default shorthands on 1D arrays
		if (tag === "LineY" || tag === "AreaY" || tag === "BarY") {
			if (xSpec === undefined && x1Spec === undefined && rows.length > 0 && "index" in rows[0]!) xSpec = "index";
			if (ySpec === undefined && y2Spec === undefined && rows.length > 0 && "value" in rows[0]!) ySpec = "value";
		}
		if (tag === "BarX") {
			if (ySpec === undefined && y1Spec === undefined && rows.length > 0 && "index" in rows[0]!) ySpec = "index";
			if (xSpec === undefined && x2Spec === undefined && rows.length > 0 && "value" in rows[0]!) xSpec = "value";
		}

		if (!inferredXLabel && typeof xSpec === "string" && xSpec !== "index") inferredXLabel = xSpec;
		if (!inferredYLabel && typeof ySpec === "string" && ySpec !== "value") inferredYLabel = ySpec;

		if (tag === "BarX" || tag === "BoxX") {
			requireYBand = true;
			if (tag === "BarX") {
				preferXZero = true;
				legendShape = "bar";
			}
		}
		if (tag === "BarY" || tag === "BoxY") {
			requireXBand = true;
			if (tag === "BarY") {
				preferYZero = true;
				legendShape = "bar";
			}
		}
		if (tag === "RectY") {
			preferYZero = true;
			legendShape = "bar";
		}
		if (tag === "RectX") {
			if (y1Spec === undefined && y2Spec === undefined && ySpec !== undefined) {
				const ys = resolveChannel(rows, ySpec);
				if (inferChannelKind(ys) === "categorical") requireYBand = true;
			}
			legendShape = "bar";
		}
		if (tag === "Cell") {
			requireXBand = true;
			requireYBand = true;
			legendShape = "bar";
		}
		if (tag === "LineY" || tag === "Line") legendShape = "line";
		if (tag === "AreaY" || tag === "Area") {
			if (y1Spec === undefined) preferYZero = true;
			legendShape = "bar";
		}

		const fxVals = markFxField ? rows.map((r) => String(r[markFxField] ?? "")) : undefined;
		const fyVals = markFyField ? rows.map((r) => String(r[markFyField] ?? "")) : undefined;
		if (fxVals) for (const v of fxVals) if (v !== "") fxDomainSet.add(v);
		if (fyVals) for (const v of fyVals) if (v !== "") fyDomainSet.add(v);

		const pm: PreparedMark = {
			tag,
			props: mp,
			rows,
			text: m.text,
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
			symbolChannel: typeof mp.symbol === "string" ? mp.symbol : undefined,
			textChannel: typeof mp.text === "string" ? mp.text : undefined,
			fxVals,
			fyVals,
		};

		// BoxX / BoxY compute Tukey quartiles + outliers once for both painters
		if (tag === "BoxX" || tag === "BoxY") {
			const isBoxX = tag === "BoxX";
			const catSpec = isBoxX ? ySpec : xSpec;
			const valSpec = isBoxX ? xSpec : ySpec;
			const cats = resolveChannel(rows, catSpec);
			const vals = resolveChannel(rows, valSpec);
			const colSpec = fillParsed.channel ?? strokeParsed.channel;
			const colVals = colSpec ? resolveChannel(rows, colSpec) : [];

			const buckets = new Map<string, { facetKey: string; cat: string; nums: number[]; colorVal?: unknown }>();
			for (let i = 0; i < rows.length; i++) {
				const cat = cats[i];
				const v = Number(vals[i]);
				if (cat === undefined || cat === null || !Number.isFinite(v)) continue;
				const fk = `${fxVals?.[i] ?? ""}\0${fyVals?.[i] ?? ""}`;
				const key = `${fk}\0${String(cat)}`;
				let b = buckets.get(key);
				if (!b) {
					b = { facetKey: fk, cat: String(cat), nums: [], colorVal: colVals[i] };
					buckets.set(key, b);
				}
				b.nums.push(v);
			}
			pm.boxStats = [];
			for (const b of buckets.values()) {
				const st = computeBoxStats(b.cat, b.nums);
				if (!st) continue;
				pm.boxStats.push({ facetKey: b.facetKey, stats: st, colorVal: b.colorVal });
				if (isBoxX) {
					yRawValues.push(st.category);
					xRawValues.push(st.min, st.max);
				} else {
					xRawValues.push(st.category);
					yRawValues.push(st.min, st.max);
				}
				if (b.colorVal !== undefined) colorRawValues.push(b.colorVal);
			}
			prepared.push(pm);
			continue;
		}

		// Stacking detection for BarY, BarX, RectY, RectX, AreaY
		const explicitStack = mp.stack !== undefined ? Boolean(mp.stack) : undefined;
		const stackOffset = (mp.offset === "normalize" || mp.offset === "center" ? mp.offset : "zero") as
			| "zero"
			| "normalize"
			| "center";
		const isGrouped = Boolean(mp.grouped);

		const xVals = resolveChannel(rows, xSpec);
		const yVals = resolveChannel(rows, ySpec);
		const x1Vals = x1Spec !== undefined ? resolveChannel(rows, x1Spec) : undefined;
		const x2Vals = x2Spec !== undefined ? resolveChannel(rows, x2Spec) : undefined;
		const y1Vals = y1Spec !== undefined ? resolveChannel(rows, y1Spec) : undefined;
		const y2Vals = y2Spec !== undefined ? resolveChannel(rows, y2Spec) : undefined;

		const shouldStackY =
			!isGrouped &&
			(tag === "BarY" || tag === "RectY" || tag === "AreaY") &&
			y1Spec === undefined &&
			y2Spec === undefined &&
			(explicitStack === true ||
				mp.offset !== undefined ||
				(explicitStack !== false &&
					Boolean(fillParsed.channel) &&
					(() => {
						const seen = new Set<string>();
						for (let i = 0; i < rows.length; i++) {
							const k = `${fxVals?.[i] ?? ""}\0${fyVals?.[i] ?? ""}\0${String(x1Vals ? x1Vals[i] : xVals[i])}`;
							if (seen.has(k)) return true;
							seen.add(k);
						}
						return false;
					})()));

		const shouldStackX =
			!isGrouped &&
			(tag === "BarX" || tag === "RectX") &&
			x1Spec === undefined &&
			x2Spec === undefined &&
			(explicitStack === true ||
				mp.offset !== undefined ||
				(explicitStack !== false &&
					Boolean(fillParsed.channel) &&
					(() => {
						const seen = new Set<string>();
						for (let i = 0; i < rows.length; i++) {
							const k = `${fxVals?.[i] ?? ""}\0${fyVals?.[i] ?? ""}\0${String(y1Vals ? y1Vals[i] : yVals[i])}`;
							if (seen.has(k)) return true;
							seen.add(k);
						}
						return false;
					})()));

		const isAnnotationMark = tag === "RuleX" || tag === "RuleY" || tag === "TextMark";
		const pushDomainVal = (arr: unknown[], v: unknown) => {
			if (v === undefined || v === null) return;
			if (isAnnotationMark && typeof v === "string" && parseTimeValue(v) === undefined) return;
			arr.push(v);
		};

		if (shouldStackY) {
			const keys = rows.map(
				(_, i) => `${fxVals?.[i] ?? ""}\0${fyVals?.[i] ?? ""}\0${String(x1Vals ? `${x1Vals[i]}-${x2Vals?.[i]}` : xVals[i])}`,
			);
			const nums = yVals.map((v) => Number(v));
			const stacked = computeStack(keys, nums, stackOffset);
			pm.stackY = new Map();
			for (const s of stacked) {
				pm.stackY.set(s.rowIndex, [s.v1, s.v2]);
				yRawValues.push(s.v1, s.v2);
			}
			if (stackOffset === "normalize" && yCfg.percent === undefined) yCfg.percent = true;
		} else {
			for (const v of yVals) pushDomainVal(yRawValues, v);
			if (y1Vals) for (const v of y1Vals) pushDomainVal(yRawValues, v);
			if (y2Vals) for (const v of y2Vals) pushDomainVal(yRawValues, v);
		}

		if (shouldStackX) {
			const keys = rows.map(
				(_, i) => `${fxVals?.[i] ?? ""}\0${fyVals?.[i] ?? ""}\0${String(y1Vals ? `${y1Vals[i]}-${y2Vals?.[i]}` : yVals[i])}`,
			);
			const nums = xVals.map((v) => Number(v));
			const stacked = computeStack(keys, nums, stackOffset);
			pm.stackX = new Map();
			for (const s of stacked) {
				pm.stackX.set(s.rowIndex, [s.v1, s.v2]);
				xRawValues.push(s.v1, s.v2);
			}
			if (stackOffset === "normalize" && xCfg.percent === undefined) xCfg.percent = true;
		} else {
			for (const v of xVals) pushDomainVal(xRawValues, v);
			if (x1Vals) for (const v of x1Vals) pushDomainVal(xRawValues, v);
			if (x2Vals) for (const v of x2Vals) pushDomainVal(xRawValues, v);
		}

		const cChan = fillParsed.channel ?? strokeParsed.channel;
		if (cChan) {
			for (const v of resolveChannel(rows, cChan)) {
				if (v !== undefined && v !== null) colorRawValues.push(v);
			}
		}
		if (pm.rChannel) {
			for (const v of resolveChannel(rows, pm.rChannel)) {
				const n = Number(v);
				if (Number.isFinite(n)) rRawValues.push(n);
			}
		}
		if (pm.symbolChannel) {
			for (const v of resolveChannel(rows, pm.symbolChannel)) {
				if (v !== undefined && v !== null) symbolRawValues.push(String(v));
			}
		}

		if (mp.sort) {
			if (typeof mp.sort === "string") {
				const order = mp.sort === "asc" || mp.sort === "ascending" ? "asc" : "desc";
				if (tag === "BarX" || tag === "BoxX") {
					sortYRequest = { order, reduce: "sum", byField: String(xSpec ?? "x"), limit: Number(mp.limit) || undefined };
				} else if (tag === "BarY" || tag === "BoxY") {
					sortXRequest = { order, reduce: "sum", byField: String(ySpec ?? "y"), limit: Number(mp.limit) || undefined };
				}
			} else if (typeof mp.sort === "object") {
				const so = mp.sort as Record<string, unknown>;
				if (typeof so.x === "string") {
					const desc = so.x.startsWith("-");
					sortXRequest = {
						order: desc ? "desc" : "asc",
						reduce: (so.reduce as ReducerName) ?? "sum",
						byField: desc ? so.x.slice(1) : so.x,
						limit: Number(so.limit) || undefined,
					};
				}
				if (typeof so.y === "string") {
					const desc = so.y.startsWith("-");
					sortYRequest = {
						order: desc ? "desc" : "asc",
						reduce: (so.reduce as ReducerName) ?? "sum",
						byField: desc ? so.y.slice(1) : so.y,
						limit: Number(so.limit) || undefined,
					};
				}
			}
		}

		prepared.push(pm);
	}

	if (prepared.length === 0) return null;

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
			const ys = resolveChannel(pm.rows, pm.ySpec);
			const xs = resolveChannel(pm.rows, pm.xSpec);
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

	const colorScale = colorRawValues.length > 0 ? createColorScale(colorRawValues, palette, colorCfg, bgHex) : undefined;
	const rMin = rRawValues.length > 0 ? Math.min(...rRawValues) : 0;
	const rMax = rRawValues.length > 0 ? Math.max(...rRawValues) : 1;
	const symbolOrder = uniqueStrings(symbolRawValues);
	const symbolMap = new Map<string, string>();
	for (const s of symbolOrder) {
		symbolMap.set(s, SYMBOL_GLYPHS[symbolMap.size % SYMBOL_GLYPHS.length]!);
	}

	const fxValues = fxDomainSet.size > 0 ? [...fxDomainSet] : [""];
	const fyValues = fyDomainSet.size > 0 ? [...fyDomainSet] : [""];
	const hasFx = fxDomainSet.size > 1;
	const hasFy = fyDomainSet.size > 1;

	const showLegend =
		colorCfg.legend !== false &&
		(Boolean(colorScale) || symbolMap.size > 0 || prepared.some((m) => typeof m.props.name === "string"));

	return {
		prepared,
		title: typeof plotProps.title === "string" ? plotProps.title : undefined,
		subtitle: typeof plotProps.subtitle === "string" ? plotProps.subtitle : undefined,
		xCfg,
		yCfg,
		colorCfg,
		globalGrid,
		xKind,
		yKind,
		xIsTime,
		yIsTime,
		xCatDomain,
		yCatDomain,
		xNumExtent,
		yNumExtent,
		preferXZero,
		preferYZero,
		requireXBand,
		requireYBand,
		isCellPlot: prepared.some((m) => m.tag === "Cell"),
		inferredXLabel,
		inferredYLabel,
		legendShape,
		colorScale,
		rMin,
		rMax,
		symbolMap,
		symbolOrder,
		fxValues,
		fyValues,
		hasFx,
		hasFy,
		showLegend,
		showXAxis: xCfg.axis !== null && xCfg.axis !== false && xCfg.axis !== "none",
		showYAxis: yCfg.axis !== null && yCfg.axis !== false && yCfg.axis !== "none",
	};
};
