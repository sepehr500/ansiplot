/**
 * Observable Plot–inspired Grammar of Graphics renderer for Pi's 2D ANSI CellBuffer.
 *
 * One <Plot> container owns shared scales, auto-ticks, margins, grid, legends, and optional
 * small-multiple facets (fx / fy), while composable child marks draw in unified data space:
 *   LineY, Line, AreaY, Area, BarX, BarY, RectY, RectX, Rect, Dot, Cell,
 *   RuleX, RuleY, TickX, TickY, BoxX, BoxY, Link, TextMark
 */

import type { CellBuffer } from "../core/buffer.ts";
import { BrailleGrid } from "../core/canvas.ts";
import { resolveColor, type ThemePalette } from "../core/style.ts";
import { truncateToWidth, visibleWidth } from "../core/text.ts";
import {
	createBandScale,
	createColorScale,
	createContinuousScale,
	createPointScale,
	formatSingleValue,
	formatTickSet,
	formatTimeTicks,
	isTimeSeriesValues,
	mixHex,
	parseTimeValue,
	RADIUS_GLYPHS,
	SYMBOL_GLYPHS,
	type BandScale,
	type ColorScale,
	type ColorScaleConfig,
	type ContinuousScale,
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
	type BoxStats,
	type ReducerName,
	type Row,
} from "./transforms.ts";

export interface PlotMarkInput {
	tag: string;
	props: Record<string, unknown>;
	text?: string;
}

export interface PlotRenderOptions {
	width: number;
	height: number;
	props: Record<string, unknown>;
	marks: PlotMarkInput[];
	palette: ThemePalette;
	bg?: string;
}

interface PreparedMark {
	tag: string;
	props: Record<string, unknown>;
	rows: Row[];
	text?: string;
	// Channels (column name or constant)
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
	// Computed stacked intervals per row index
	stackY?: Map<number, [number, number]>;
	stackX?: Map<number, [number, number]>;
	// Computed box stats (for BoxX / BoxY)
	boxStats?: Array<{ facetKey: string; stats: BoxStats; colorVal?: unknown }>;
	// Facet keys per row
	fxVals?: string[];
	fyVals?: string[];
}

// Fractional block glyphs for 8x sub-cell resolution
const H_EIGHTHS = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉", "█"];
const V_EIGHTHS = ["", "▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];

const parseHexRgb = (hex: string): [number, number, number] => {
	if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return [21, 34, 44];
	return [
		Number.parseInt(hex.slice(1, 3), 16),
		Number.parseInt(hex.slice(3, 5), 16),
		Number.parseInt(hex.slice(5, 7), 16),
	];
};

const contrastTextOn = (bgHex: string): string => {
	const [r, g, b] = parseHexRgb(bgHex);
	const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
	return lum > 0.55 ? "#0f172a" : "#f8fafc";
};

const asScaleCfg = (v: unknown): PositionScaleConfig =>
	v && typeof v === "object" && !Array.isArray(v) ? (v as PositionScaleConfig) : {};

const asColorCfg = (v: unknown): ColorScaleConfig =>
	v && typeof v === "object" && !Array.isArray(v) ? (v as ColorScaleConfig) : {};

const isNumVal = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const parseColorOrChannel = (
	spec: unknown,
	rows: Row[],
	palette: ThemePalette,
): { literal?: string; channel?: string } => {
	if (typeof spec !== "string" || !spec.trim()) return {};
	const lit = resolveColor(spec, palette);
	if (lit) return { literal: lit };
	// If any row has this property name, treat as data channel
	if (rows.some((r) => Object.prototype.hasOwnProperty.call(r, spec))) {
		return { channel: spec };
	}
	// Otherwise still treat as channel name (e.g. from transform output)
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
	return scale.center(String(v));
};

// ---------- Horizontal & Vertical Fractional Bar Helpers ----------

const drawHorizontalBar = (
	buf: CellBuffer,
	xLeft: number,
	xRight: number,
	yRow: number,
	minCol: number,
	maxCol: number,
	color: string,
	bgHex: string,
): void => {
	const lo = Math.max(minCol, Math.min(xLeft, xRight));
	const hi = Math.min(maxCol + 1, Math.max(xLeft, xRight));
	if (hi - lo < 0.05) return;

	const startCell = Math.floor(lo);
	const endCell = Math.floor(hi);
	const leftFrac = lo - startCell;
	const rightFrac = hi - endCell;

	if (startCell === endCell) {
		const span = hi - lo;
		const eighths = Math.max(1, Math.min(8, Math.round(span * 8)));
		const distFromLeft = lo - startCell;
		const distFromRight = startCell + 1 - hi;
		if (distFromRight < distFromLeft && eighths < 8) {
			// Right-aligned fractional inside single cell via inverted fg/bg
			const blankEighths = Math.max(0, Math.min(7, 8 - eighths));
			const prev = buf.getCell(startCell, yRow);
			const leftBg = prev && prev.ch !== " " && prev.ch !== "·" && prev.ch !== "│" && prev.ch !== "┆" && prev.fg ? prev.fg : bgHex;
			if (blankEighths === 0) buf.setCell(startCell, yRow, "█", { fg: color, bg: bgHex });
			else buf.setCell(startCell, yRow, H_EIGHTHS[blankEighths]!, { fg: leftBg, bg: color });
		} else {
			buf.setCell(startCell, yRow, H_EIGHTHS[eighths]!, { fg: color, bg: bgHex });
		}
		return;
	}

	// Left edge cell (partial fill on the right side of startCell if lo is non-integer)
	if (leftFrac > 0.06) {
		const blankEighths = Math.max(1, Math.min(7, Math.round(leftFrac * 8)));
		// Seamless blend if a previous stacked bar already owns the left side of this cell!
		const prev = buf.getCell(startCell, yRow);
		const leftBg = prev && prev.ch !== " " && prev.ch !== "·" && prev.ch !== "│" && prev.ch !== "┆" && prev.fg ? prev.fg : bgHex;
		buf.setCell(startCell, yRow, H_EIGHTHS[blankEighths]!, { fg: leftBg, bg: color });
	} else {
		buf.setCell(startCell, yRow, "█", { fg: color, bg: bgHex });
	}

	// Full interior cells
	for (let c = startCell + 1; c < endCell; c++) {
		buf.setCell(c, yRow, "█", { fg: color, bg: bgHex });
	}

	// Right edge cell (partial fill on the left side of endCell)
	if (endCell <= maxCol && rightFrac > 0.06) {
		const fillEighths = Math.max(1, Math.min(8, Math.round(rightFrac * 8)));
		buf.setCell(endCell, yRow, H_EIGHTHS[fillEighths]!, { fg: color, bg: bgHex });
	}
};

/**
 * Draw a vertical bar spanning continuous cell-row coordinates [yTop..yBot] (where yTop <= yBot,
 * row 0 is top of plot and row H is bottom edge of plot).
 * Uses fractional 1/8 vertical blocks (▁▂▃▄▅▆▇█) at top edge, and inverted fg/bg 1/8 blocks at bottom edge!
 */
const drawVerticalBar = (
	buf: CellBuffer,
	colStart: number,
	colWidth: number,
	yTop: number,
	yBot: number,
	minRow: number,
	maxRow: number,
	color: string,
	bgHex: string,
): void => {
	const top = Math.max(minRow, Math.min(yTop, yBot));
	const bot = Math.min(maxRow + 1, Math.max(yTop, yBot));
	if (bot - top < 0.05 || colWidth <= 0) return;

	const topCell = Math.floor(top);
	const botCell = Math.floor(bot - 1e-6);

	for (let c = colStart; c < colStart + colWidth; c++) {
		if (topCell === botCell) {
			const frac = bot - top;
			const eighths = Math.max(1, Math.min(8, Math.round(frac * 8)));
			const distFromTop = top - topCell;
			const distFromBot = topCell + 1 - bot;
			if (distFromTop < distFromBot && eighths < 8) {
				// Top-aligned partial (e.g. negative bar hanging from y=0 OR top slice of a stacked bar)
				const blankEighths = Math.max(1, Math.min(7, 8 - eighths));
				const prev = buf.getCell(c, topCell);
				const lowerColor = prev && prev.ch !== " " && prev.ch !== "·" && prev.ch !== "─" && prev.ch !== "┄" && prev.fg ? prev.fg : bgHex;
				buf.setCell(c, topCell, V_EIGHTHS[blankEighths]!, { fg: lowerColor, bg: color });
			} else {
				buf.setCell(c, topCell, V_EIGHTHS[eighths]!, { fg: color, bg: bgHex });
			}
			continue;
		}

		// Top partial cell: filled from bottom of topCell upward by (1 - (top - topCell))
		const topFill = 1 - (top - topCell);
		const topEighths = Math.max(1, Math.min(8, Math.round(topFill * 8)));
		if (topCell >= minRow && topCell <= maxRow) {
			buf.setCell(c, topCell, V_EIGHTHS[topEighths]!, { fg: color, bg: bgHex });
		}

		// Full interior cells
		for (let r = topCell + 1; r < botCell; r++) {
			if (r >= minRow && r <= maxRow) buf.setCell(c, r, "█", { fg: color, bg: bgHex });
		}

		// Bottom partial cell: filled from top of botCell downward by (bot - botCell)
		const botFill = bot - botCell;
		if (botCell >= minRow && botCell <= maxRow) {
			if (botFill >= 0.94) {
				buf.setCell(c, botCell, "█", { fg: color, bg: bgHex });
			} else if (botFill > 0.06) {
				const blankBottom = Math.max(1, Math.min(7, Math.round((1 - botFill) * 8)));
				// Seamless blend if a lower stacked bar already painted the bottom half of this cell!
				const prev = buf.getCell(c, botCell);
				const lowerColor = prev && prev.ch !== " " && prev.ch !== "·" && prev.ch !== "─" && prev.ch !== "┄" && prev.fg ? prev.fg : bgHex;
				buf.setCell(c, botCell, V_EIGHTHS[blankBottom]!, { fg: lowerColor, bg: color });
			}
		}
	}
};

// ---------- Main <Plot> Paint Entrypoint ----------

export const paintPlot = (buf: CellBuffer, ox: number, oy: number, opts: PlotRenderOptions): void => {
	const { width, height, props: plotProps, marks: rawMarks, palette } = opts;
	const bgHex = opts.bg ?? palette.surface;
	if (width < 18 || height < 5) return;

	const plotData = normalizeRows(plotProps.data);
	const xCfg: PositionScaleConfig = {
		...asScaleCfg(plotProps.x),
		...(plotProps.xLabel !== undefined ? { label: String(plotProps.xLabel) } : {}),
		...(plotProps.xGrid !== undefined ? { grid: Boolean(plotProps.xGrid) } : {}),
		...(plotProps.xDomain !== undefined && Array.isArray(plotProps.xDomain) ? { domain: plotProps.xDomain } : {}),
	};
	const yCfg: PositionScaleConfig = {
		...asScaleCfg(plotProps.y),
		...(plotProps.yLabel !== undefined ? { label: String(plotProps.yLabel) } : {}),
		...(plotProps.yGrid !== undefined ? { grid: Boolean(plotProps.yGrid) } : {}),
		...(plotProps.yDomain !== undefined && Array.isArray(plotProps.yDomain) ? { domain: plotProps.yDomain } : {}),
		...(plotProps.prefix !== undefined && !asScaleCfg(plotProps.y).prefix ? { prefix: String(plotProps.prefix) } : {}),
		...(plotProps.unit !== undefined && !asScaleCfg(plotProps.y).unit ? { unit: String(plotProps.unit) } : {}),
		...(plotProps.zero !== undefined && asScaleCfg(plotProps.y).zero === undefined ? { zero: Boolean(plotProps.zero) } : {}),
		...(plotProps.percent !== undefined && asScaleCfg(plotProps.y).percent === undefined ? { percent: Boolean(plotProps.percent) } : {}),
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

	const colorCfg = asColorCfg(plotProps.color);
	if (plotProps.legend !== undefined && colorCfg.legend === undefined) {
		colorCfg.legend = Boolean(plotProps.legend);
	}
	if (typeof plotProps.scheme === "string" && !colorCfg.scheme) {
		colorCfg.scheme = plotProps.scheme;
	}

	const globalGrid = Boolean(plotProps.grid);
	const fxField = typeof plotProps.fx === "string" ? plotProps.fx : undefined;
	const fyField = typeof plotProps.fy === "string" ? plotProps.fy : undefined;

	// ---------- Pass 1: Prepare Marks, Transforms & Collect Domains ----------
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

	// Sort requests collected from marks (e.g. sort={{ y: "-x" }} or sort="desc")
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

		// RuleX / RuleY / Rect / TextMark literal-coordinate shorthand:
		// e.g. <RuleY y={0} />, <RuleX x="2026-03-15" />, <Rect x1="2026-03-01" x2="2026-03-20" tint />, <TextMark x="2026-03-15" y={80}>v2</TextMark>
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

		// Detect color literal vs data channel
		const fillParsed = parseColorOrChannel(mp.fill ?? (tag.startsWith("Bar") || tag.startsWith("Rect") || tag === "Cell" || tag.startsWith("Area") || tag.startsWith("Box") ? mp.color : undefined), rows, palette);
		const strokeParsed = parseColorOrChannel(mp.stroke ?? (tag.startsWith("Line") || tag === "Dot" || tag.startsWith("Rule") || tag.startsWith("Tick") || tag === "Link" ? mp.color : undefined), rows, palette);

		const groupField =
			typeof mp.z === "string"
				? mp.z
				: fillParsed.channel ?? strokeParsed.channel;
		const markFxField = typeof mp.fx === "string" ? mp.fx : fxField;
		const markFyField = typeof mp.fy === "string" ? mp.fy : fyField;

		// Apply declarative transforms: binX / binY / bin / groupX / groupY

		const binCfg = mp.binX ?? mp.binY ?? mp.bin;
		if (binCfg) {
			const isBinY = mp.binY !== undefined || tag === "RectX";
			const binField =
				typeof binCfg === "string"
					? binCfg
					: String(isBinY ? (ySpec ?? "value") : (xSpec ?? "value"));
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
			const reduce = (mp.reduce ?? (typeof mp.groupX === "string" && mp.groupX !== keyField ? mp.groupX : typeof mp.groupY === "string" && mp.groupY !== keyField ? mp.groupY : "count")) as ReducerName;
			const valueField = isGroupY ? (typeof xSpec === "string" ? xSpec : undefined) : (typeof ySpec === "string" ? ySpec : undefined);
			const outField = isGroupY ? (valueField ?? reduce) : (valueField ?? reduce);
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

		// Default shorthands if x/y omitted on 1D arrays
		if (tag === "LineY" || tag === "AreaY" || tag === "BarY") {
			if (xSpec === undefined && x1Spec === undefined && rows.length > 0 && "index" in rows[0]!) xSpec = "index";
			if (ySpec === undefined && y2Spec === undefined && rows.length > 0 && "value" in rows[0]!) ySpec = "value";
		}
		if (tag === "BarX") {
			if (ySpec === undefined && y1Spec === undefined && rows.length > 0 && "index" in rows[0]!) ySpec = "index";
			if (xSpec === undefined && x2Spec === undefined && rows.length > 0 && "value" in rows[0]!) xSpec = "value";
		}

		// Infer default axis labels from first column names
		if (!inferredXLabel && typeof xSpec === "string" && xSpec !== "index") inferredXLabel = xSpec;
		if (!inferredYLabel && typeof ySpec === "string" && ySpec !== "value") inferredYLabel = ySpec;

		// Scale type requirements implied by mark
		if (tag === "BarX" || tag === "BoxX") {
			requireYBand = true;
			if (tag === "BarX") preferXZero = true;
			if (tag === "BarX") legendShape = "bar";
		}
		if (tag === "BarY" || tag === "BoxY") {
			requireXBand = true;
			if (tag === "BarY") preferYZero = true;
			if (tag === "BarY") legendShape = "bar";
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

		// Facet membership per row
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

		// BoxX / BoxY compute quartiles right here so domain covers min/max + outliers!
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

		// Stacking detection for BarY, BarX, RectY, AreaY
		const explicitStack = mp.stack !== undefined ? Boolean(mp.stack) : undefined;
		const stackOffset = (mp.offset === "normalize" || mp.offset === "center" ? mp.offset : "zero") as "zero" | "normalize" | "center";
		const isGrouped = Boolean(mp.grouped);

		const xVals = resolveChannel(rows, xSpec);
		const yVals = resolveChannel(rows, ySpec);
		const x1Vals = x1Spec !== undefined ? resolveChannel(rows, x1Spec) : undefined;
		const x2Vals = x2Spec !== undefined ? resolveChannel(rows, x2Spec) : undefined;
		const y1Vals = y1Spec !== undefined ? resolveChannel(rows, y1Spec) : undefined;
		const y2Vals = y2Spec !== undefined ? resolveChannel(rows, y2Spec) : undefined;

		// Auto-detect duplicate keys when fillChannel is present (implicit stacking like Observable Plot)
		const shouldStackY =
			!isGrouped &&
			(tag === "BarY" || tag === "RectY" || tag === "AreaY") &&
			y1Spec === undefined &&
			y2Spec === undefined &&
			(explicitStack === true ||
				mp.offset !== undefined ||
				(explicitStack !== false && Boolean(fillParsed.channel) && (() => {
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
				(explicitStack !== false && Boolean(fillParsed.channel) && (() => {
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
			const keys = rows.map((_, i) => `${fxVals?.[i] ?? ""}\0${fyVals?.[i] ?? ""}\0${String(x1Vals ? `${x1Vals[i]}-${x2Vals?.[i]}` : xVals[i])}`);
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
			const keys = rows.map((_, i) => `${fxVals?.[i] ?? ""}\0${fyVals?.[i] ?? ""}\0${String(y1Vals ? `${y1Vals[i]}-${y2Vals?.[i]}` : yVals[i])}`);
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

		// Color / r / symbol domains
		const colorField = fillParsed.channel ?? strokeParsed.channel;
		if (colorField) {
			for (const v of resolveChannel(rows, colorField)) {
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

		// Parse sort prop: sort={{ y: "-x" }} or sort={{ x: "-y" }} or sort="desc" | "asc"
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
					sortXRequest = { order: desc ? "desc" : "asc", reduce: (so.reduce as ReducerName) ?? "sum", byField: desc ? so.x.slice(1) : so.x, limit: Number(so.limit) || undefined };
				}
				if (typeof so.y === "string") {
					const desc = so.y.startsWith("-");
					sortYRequest = { order: desc ? "desc" : "asc", reduce: (so.reduce as ReducerName) ?? "sum", byField: desc ? so.y.slice(1) : so.y, limit: Number(so.limit) || undefined };
				}
			}
		}

		prepared.push(pm);
	}

	if (prepared.length === 0) return;

	// ---------- Determine Scale Types & Domains ----------
	const xIsTime =
		xCfg.type === "time" ||
		(!requireXBand && xCfg.type === undefined && isTimeSeriesValues(xRawValues));
	const yIsTime =
		yCfg.type === "time" ||
		(!requireYBand && yCfg.type === undefined && isTimeSeriesValues(yRawValues));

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

	// Unique ordered domain helper
	const uniqueStrings = (vals: unknown[]): string[] => {
		const seen = new Set<string>();
		const out: string[] = [];
		for (const v of vals) {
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

	// Apply ordinal sorting if requested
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

	// Color, R, Symbol scales
	const colorScale: ColorScale | undefined =
		colorRawValues.length > 0 ? createColorScale(colorRawValues, palette, colorCfg, bgHex) : undefined;
	const rMin = rRawValues.length > 0 ? Math.min(...rRawValues) : 0;
	const rMax = rRawValues.length > 0 ? Math.max(...rRawValues) : 1;
	const symbolMap = new Map<string, string>();
	for (const s of uniqueStrings(symbolRawValues)) {
		symbolMap.set(s, SYMBOL_GLYPHS[symbolMap.size % SYMBOL_GLYPHS.length]!);
	}

	// Facets
	const fxValues = fxDomainSet.size > 0 ? [...fxDomainSet] : [""];
	const fyValues = fyDomainSet.size > 0 ? [...fyDomainSet] : [""];
	const hasFx = fxDomainSet.size > 1;
	const hasFy = fyDomainSet.size > 1;

	// ---------- Pass 2: Compute Header, Legend, Gutters, Facet Geometry ----------
	let curY = oy;
	const title = typeof plotProps.title === "string" ? plotProps.title : undefined;
	const subtitle = typeof plotProps.subtitle === "string" ? plotProps.subtitle : undefined;

	if (title || subtitle) {
		let tx = ox;
		if (title) {
			buf.drawText(tx, curY, width, title, { fg: palette.text, bg: bgHex, bold: true });
			tx += visibleWidth(title) + 2;
		}
		if (subtitle && tx < ox + width - 4) {
			buf.drawText(tx, curY, Math.max(0, ox + width - tx), subtitle, { fg: palette.dim, bg: bgHex });
		}
		curY++;
	}

	// Legend row (auto-shown when color or symbol scale encodes data, unless legend={false})
	const showLegend =
		colorCfg.legend !== false &&
		(Boolean(colorScale) || symbolMap.size > 0 || prepared.some((m) => typeof m.props.name === "string"));

	if (showLegend) {
		let lx = ox;
		if (colorScale && (colorScale.kind === "categorical" || colorScale.kind === "threshold")) {
			const swatches = colorScale.swatches();
			const glyph = legendShape === "line" ? "━ " : legendShape === "bar" ? "■ " : "● ";
			for (const sw of swatches) {
				const sym = symbolMap.get(sw.label) ? `${symbolMap.get(sw.label)} ` : glyph;
				const itemW = visibleWidth(sym) + visibleWidth(sw.label) + 3;
				if (lx + visibleWidth(sym) + 2 > ox + width) break;
				buf.drawText(lx, curY, 2, sym, { fg: sw.color, bg: bgHex, bold: true });
				buf.drawText(lx + 2, curY, Math.max(0, ox + width - lx - 2), sw.label, { fg: palette.muted, bg: bgHex });
				lx += itemW;
			}
			curY++;
		} else if (colorScale && (colorScale.kind === "sequential" || colorScale.kind === "diverging") && colorScale.ramp) {
			const dom = colorScale.domain as number[];
			const loLbl = formatSingleValue(dom[0] ?? 0);
			const hiLbl = formatSingleValue(dom[dom.length - 1] ?? 1);
			const prefixLbl = colorCfg.label ? `${colorCfg.label} ` : "";
			const rampW = Math.min(12, Math.max(6, Math.floor(width * 0.22)));
			const totalLegendW = visibleWidth(prefixLbl) + visibleWidth(loLbl) + 1 + rampW + 1 + visibleWidth(hiLbl);
			// Place flush-right on the title row when it fits cleanly (keeps the left Y-label column uncluttered!),
			// otherwise flush-right on its own row with 1 blank breathing row below.
			const titleEndX = title ? ox + visibleWidth(title) + (subtitle ? 2 + visibleWidth(subtitle) : 0) : ox;
			const fitsOnTitleRow = Boolean(title) && !subtitle && titleEndX + 2 + totalLegendW <= ox + width;
			const legendY = fitsOnTitleRow ? curY - 1 : curY;
			let rx = Math.max(ox, ox + width - totalLegendW);
			if (prefixLbl) {
				buf.drawText(rx, legendY, visibleWidth(prefixLbl), prefixLbl, { fg: palette.muted, bg: bgHex });
				rx += visibleWidth(prefixLbl);
			}
			buf.drawText(rx, legendY, visibleWidth(loLbl) + 1, `${loLbl} `, { fg: palette.dim, bg: bgHex });
			rx += visibleWidth(loLbl) + 1;
			for (let i = 0; i < rampW; i++) {
				const t = rampW <= 1 ? 1 : i / (rampW - 1);
				buf.setCell(rx + i, legendY, "▄", { fg: colorScale.ramp(t), bg: bgHex });
			}
			rx += rampW;
			buf.drawText(rx, legendY, visibleWidth(hiLbl) + 1, ` ${hiLbl}`, { fg: palette.dim, bg: bgHex });
			if (fitsOnTitleRow) {
				// Leave 1 clean breathing row between title+colorbar and top data row
				if (oy + height - curY >= 4) curY++;
			} else {
				curY++;
				if (oy + height - curY >= 4) curY++;
			}
		} else if (prepared.some((m) => typeof m.props.name === "string")) {
			for (const m of prepared) {
				const name = typeof m.props.name === "string" ? m.props.name : undefined;
				if (!name) continue;
				const c = m.strokeLiteral ?? m.fillLiteral ?? palette.accent;
				const g = m.tag.startsWith("Rule") ? "┄ " : m.tag.startsWith("Line") ? "━ " : m.tag.startsWith("Bar") || m.tag.startsWith("Rect") ? "■ " : "● ";
				if (lx + name.length + 2 > ox + width) break;
				buf.drawText(lx, curY, 2, g, { fg: c, bg: bgHex, bold: true });
				buf.drawText(lx + 2, curY, Math.max(0, ox + width - lx - 2), name, { fg: palette.muted, bg: bgHex });
				lx += name.length + 5;
			}
			curY++;
		}
	}

	// Top Y-axis label (Observable Plot style: crisp `↑ Label` above Y axis!)
	// Only auto-infer when plot has no title and column name is descriptive (avoids noisy `↑ v` or `↑ base`).
	const showYAxis = yCfg.axis !== null && yCfg.axis !== false && yCfg.axis !== "none";
	const showXAxis = xCfg.axis !== null && xCfg.axis !== false && xCfg.axis !== "none";
	const descriptiveInferredY =
		!title && inferredYLabel && inferredYLabel.length >= 3 && !/^(val|value|base|data)$/i.test(inferredYLabel)
			? inferredYLabel
			: undefined;
	const yAxisTitle = yCfg.label === null ? undefined : yCfg.label ?? (yKind === "numeric" ? descriptiveInferredY : undefined);
	const xAxisTitle = xCfg.label === null ? undefined : xCfg.label;

	if (showYAxis && yAxisTitle && curY < oy + height - 4) {
		buf.drawText(ox, curY, width, `↑ ${yAxisTitle}`, { fg: palette.dim, bg: bgHex });
		curY++;
	}

	// Reserve bottom rows for X-axis rule + ticks + optional X label
	const isCellPlot = prepared.some((m) => m.tag === "Cell");
	const xLabelRows = showXAxis && xAxisTitle ? 1 : 0;
	const xTickRows = showXAxis ? 1 : 0;
	const xRuleRows = showXAxis && !isCellPlot ? 1 : 0;
	const bottomReserve = xRuleRows + xTickRows + xLabelRows;
	const availH = Math.max(3, oy + height - curY - bottomReserve);

	// Facet row geometry
	const fyHeaderH = hasFy ? 1 : 0;
	const fyGap = hasFy ? 1 : 0;
	const panelH = Math.max(3, Math.floor((availH - (fyValues.length - 1) * fyGap - fyValues.length * fyHeaderH) / fyValues.length));

	const defaultYBandPad = isCellPlot ? 0 : 0.15;

	// Probe Y scale ticks to compute exact left gutter width
	const yTickCount = Math.max(2, Math.min(5, Math.floor((panelH + 1) / 2)));
	const probeYScale: PositionScale =
		yKind === "categorical"
			? yCfg.type === "point"
				? createPointScale(yCatDomain, [0, panelH - 1], { padding: yCfg.padding, align: yCfg.align, reverse: yCfg.reverse })
				: createBandScale(yCatDomain, [0, panelH], { padding: yCfg.padding ?? defaultYBandPad, paddingInner: yCfg.paddingInner, paddingOuter: yCfg.paddingOuter, align: yCfg.align, reverse: yCfg.reverse })
			: createContinuousScale(yNumExtent, [panelH - 1, 0], {
					type: (yCfg.type as "linear" | "log" | "symlog" | "time") ?? (yIsTime ? "time" : "linear"),
					nice: yCfg.nice ?? true,
					zero: yCfg.zero ?? preferYZero,
					reverse: yCfg.reverse,
					clamp: yCfg.clamp,
					percent: yCfg.percent,
					base: yCfg.base,
					constant: yCfg.constant,
					tickCount: yTickCount,
				});

	const rawYTicks = Array.isArray(yCfg.ticks)
		? yCfg.ticks
		: probeYScale.kind === "continuous"
			? probeYScale.ticks(typeof yCfg.ticks === "number" ? yCfg.ticks : yTickCount)
			: probeYScale.ticks();
	const fmtYTicks =
		probeYScale.kind === "continuous" && probeYScale.type === "time"
			? formatTimeTicks(rawYTicks.map((t) => toAxisNum(t, true) ?? 0))
			: formatTickSet(rawYTicks, { prefix: yCfg.prefix, unit: yCfg.unit, percent: yCfg.percent });

	const maxYLabelW = showYAxis ? Math.min(Math.floor(width * 0.28), Math.max(2, ...fmtYTicks.map((s) => visibleWidth(s)))) : 0;
	const leftGutterW = showYAxis ? maxYLabelW + 1 : 0; // +1 space before '│'
	const yRuleW = showYAxis ? 1 : 0;

	const fxGap = hasFx ? 2 : 0;
	const totalPlotAvailW = Math.max(8, width - leftGutterW - yRuleW - (fxValues.length - 1) * fxGap);
	const panelW = Math.max(6, Math.floor(totalPlotAvailW / fxValues.length));
	const fxHeaderH = hasFx ? 1 : 0;
	const effectivePanelH = Math.max(3, panelH - fxHeaderH);

	// ---------- Render Each Facet Panel ----------
	for (let fyIdx = 0; fyIdx < fyValues.length; fyIdx++) {
		const fyVal = fyValues[fyIdx]!;
		const rowTop = curY + fyIdx * (panelH + fyGap);

		if (hasFy) {
			buf.drawText(ox + leftGutterW + yRuleW, rowTop, totalPlotAvailW, fyVal, { fg: palette.text, bg: bgHex, bold: true });
		}

		for (let fxIdx = 0; fxIdx < fxValues.length; fxIdx++) {
			const fxVal = fxValues[fxIdx]!;
			const pX = ox + leftGutterW + yRuleW + fxIdx * (panelW + fxGap);
			const pY = rowTop + fyHeaderH + fxHeaderH;
			const pW = panelW;
			const pH = effectivePanelH;

			if (hasFx && fyIdx === 0) {
				const fxLbl = truncateToWidth(fxVal, pW, "…");
				const dx = Math.max(0, Math.floor((pW - visibleWidth(fxLbl)) / 2));
				buf.drawText(pX + dx, rowTop + fyHeaderH, pW, fxLbl, { fg: palette.muted, bg: bgHex, bold: true });
			}

			// Build panel-local X & Y scales (all sharing identical domains!)
			const defaultXBandPad = isCellPlot ? 0.04 : 0.15;
			const xScale: PositionScale =
				xKind === "categorical"
					? xCfg.type === "point" || (!requireXBand && prepared.every((m) => m.tag === "Dot" || m.tag === "LineY" || m.tag === "Line" || m.tag === "AreaY"))
						? createPointScale(xCatDomain, [pX, pX + pW - 1], { padding: xCfg.padding ?? 0.2, align: xCfg.align, reverse: xCfg.reverse })
						: createBandScale(xCatDomain, [pX, pX + pW], { padding: xCfg.padding ?? defaultXBandPad, paddingInner: xCfg.paddingInner, paddingOuter: xCfg.paddingOuter, align: xCfg.align, reverse: xCfg.reverse })
					: createContinuousScale(xNumExtent, [pX, pX + pW - 1], {
							type: (xCfg.type as "linear" | "log" | "symlog" | "time") ?? (xIsTime ? "time" : "linear"),
							nice: xCfg.nice ?? true,
							zero: xCfg.zero ?? preferXZero,
							reverse: xCfg.reverse,
							clamp: xCfg.clamp,
							percent: xCfg.percent,
							base: xCfg.base,
							constant: xCfg.constant,
							tickCount: Math.max(3, Math.min(7, Math.floor(pW / 10))),
						});

			// Note: for vertical BarY/RectY, continuous Y maps data into [pY + pH, pY] (continuous row edges) for 1/8 vertical precision!
			// For row-indexed points (Line, Dot, RuleY, Y-ticks), we map into [pY + pH - 1, pY].
			const yScale: PositionScale =
				yKind === "categorical"
					? yCfg.type === "point"
						? createPointScale(yCatDomain, [pY, pY + pH - 1], { padding: yCfg.padding, align: yCfg.align, reverse: yCfg.reverse })
						: createBandScale(yCatDomain, [pY, pY + pH], { padding: yCfg.padding ?? defaultYBandPad, paddingInner: yCfg.paddingInner, paddingOuter: yCfg.paddingOuter, align: yCfg.align, reverse: yCfg.reverse })
					: createContinuousScale(yNumExtent, [pY + pH - 1, pY], {
							type: (yCfg.type as "linear" | "log" | "symlog" | "time") ?? (yIsTime ? "time" : "linear"),
							nice: yCfg.nice ?? true,
							zero: yCfg.zero ?? preferYZero,
							reverse: yCfg.reverse,
							clamp: yCfg.clamp,
							percent: yCfg.percent,
							base: yCfg.base,
							constant: yCfg.constant,
							tickCount: yTickCount,
						});

			// Continuous bar edge scale for crisp 1/8 vertical blocks spanning full panel height [pY + pH .. pY]
			const yBarEdge = (v: number): number => {
				if (yScale.kind !== "continuous") return pY + pH;
				const [d0, d1] = yScale.domain;
				const u = (v - d0) / (d1 - d0 || 1);
				return pY + pH - u * pH;
			};
			// Continuous bar edge scale for crisp 1/8 horizontal blocks spanning [pX .. pX + pW]
			const xBarEdge = (v: number): number => {
				if (xScale.kind !== "continuous") return pX;
				const [d0, d1] = xScale.domain;
				const u = (v - d0) / (d1 - d0 || 1);
				return pX + u * pW;
			};

			// 1. Subtle Gridlines (behind all marks — clean & airy, never colliding with axis borders!)
			const isScatter = xKind === "numeric" && yKind === "numeric" && prepared.some((m) => m.tag === "Dot");
			const drawYGrid = yCfg.grid ?? (globalGrid && yKind === "numeric");
			const drawXGrid = xCfg.grid ?? (globalGrid && xKind === "numeric" && (yKind === "categorical" || isScatter));

			const yTickVals = Array.isArray(yCfg.ticks)
				? yCfg.ticks
				: yScale.kind === "continuous"
					? yScale.ticks(typeof yCfg.ticks === "number" ? yCfg.ticks : yTickCount)
					: yScale.ticks();
			const yTickLabels =
				yScale.kind === "continuous" && yScale.type === "time"
					? formatTimeTicks(yTickVals.map((t) => toAxisNum(t, true) ?? 0))
					: formatTickSet(yTickVals, { prefix: yCfg.prefix, unit: yCfg.unit, percent: yCfg.percent });

			const xTickCount = Math.max(2, Math.min(7, Math.floor(pW / 10)));
			const xTickVals = Array.isArray(xCfg.ticks)
				? xCfg.ticks
				: xScale.kind === "continuous"
					? xScale.ticks(typeof xCfg.ticks === "number" ? xCfg.ticks : xTickCount)
					: xScale.ticks();
			const xTickLabels =
				xScale.kind === "continuous" && xScale.type === "time"
					? formatTimeTicks(xTickVals.map((t) => toAxisNum(t, true) ?? 0))
					: formatTickSet(xTickVals, { prefix: xCfg.prefix, unit: xCfg.unit, percent: xCfg.percent });

			if (drawYGrid) {
				for (const tv of yTickVals) {
					const ry = scalePos(yScale, tv);
					if (ry === undefined) continue;
					const row = Math.round(ry);
					if (row < pY || row >= pY + pH) continue;
					for (let c = pX + 1; c < pX + pW; c += 2) {
						buf.setCell(c, row, "·", { fg: palette.border, bg: bgHex });
					}
				}
			}
			if (drawXGrid) {
				for (const tv of xTickVals) {
					const rx = scalePos(xScale, tv);
					if (rx === undefined) continue;
					const col = Math.round(rx);
					if (col <= pX || col >= pX + pW - 1) continue;
					for (let r = pY; r < pY + pH; r++) {
						buf.setCell(col, r, "·", { fg: palette.border, bg: bgHex });
					}
				}
			}

			// 2. Left Y-Axis (only on leftmost facet column)
			if (showYAxis && fxIdx === 0) {
				const axisCol = pX - 1;
				const usedRows = new Set<number>();
				if (!isCellPlot) {
					for (let r = pY; r < pY + pH; r++) {
						buf.setCell(axisCol, r, "│", { fg: palette.border, bg: bgHex });
					}
				}
				for (let i = 0; i < yTickVals.length; i++) {
					const pos = scalePos(yScale, yTickVals[i]);
					if (pos === undefined) continue;
					const row = Math.max(pY, Math.min(pY + pH - 1, Math.round(pos)));
					if (usedRows.has(row)) continue;
					usedRows.add(row);
					const rawLbl = yTickLabels[i] ?? "";
					const lbl = visibleWidth(rawLbl) > maxYLabelW ? truncateToWidth(rawLbl, maxYLabelW, "…") : rawLbl;
					const pad = Math.max(0, maxYLabelW - visibleWidth(lbl));
					buf.drawText(ox + pad, row, maxYLabelW, lbl, { fg: yKind === "categorical" ? palette.muted : palette.dim, bg: bgHex });
					if (yKind === "numeric") {
						buf.setCell(axisCol, row, "┤", { fg: palette.border, bg: bgHex });
					}
				}
			}

			// 3. Bottom X-Axis (on bottom facet row, or every row if only 1 fy)
			const drawBottomHere = showXAxis && fyIdx === fyValues.length - 1;
			if (drawBottomHere) {
				const ruleY = pY + pH;
				if (!isCellPlot) {
					if (showYAxis && fxIdx === 0) {
						buf.setCell(pX - 1, ruleY, "└", { fg: palette.border, bg: bgHex });
					}
					buf.drawText(pX, ruleY, pW, "─".repeat(pW), { fg: palette.border, bg: bgHex });
				}

				// Place X tick labels with greedy anti-collision
				const labelY = isCellPlot ? ruleY : ruleY + 1;
				let lastEnd = -Infinity;
				for (let i = 0; i < xTickVals.length; i++) {
					const pos = scalePos(xScale, xTickVals[i]);
					if (pos === undefined) continue;
					const col = Math.round(pos);
					if (col < pX || col >= pX + pW) continue;
					const rawLbl = xTickLabels[i] ?? "";
					const maxLblW = Math.max(3, Math.floor(pW / Math.min(xTickVals.length, 4)));
					const lbl = visibleWidth(rawLbl) > maxLblW ? truncateToWidth(rawLbl, maxLblW, "…") : rawLbl;
					const lw = visibleWidth(lbl);

					let lx = col - Math.floor(lw / 2);
					if (lx < pX) lx = pX;
					if (lx + lw > pX + pW) lx = Math.max(pX, pX + pW - lw);

					if (lx < lastEnd + 1) continue; // skip colliding label cleanly
					buf.drawText(lx, labelY, Math.max(0, pX + pW - lx), lbl, { fg: palette.dim, bg: bgHex });
					if (xKind === "numeric") buf.setCell(col, ruleY, "┬", { fg: palette.border, bg: bgHex });
					lastEnd = lx + lw;
				}
			}

			// ---------- 4. Paint Each Composable Mark in Layer Order ----------
			const matchesFacet = (pm: PreparedMark, rowIdx: number): boolean => {
				if (hasFx && pm.fxVals && pm.fxVals[rowIdx] !== fxVal) return false;
				if (hasFy && pm.fyVals && pm.fyVals[rowIdx] !== fyVal) return false;
				return true;
			};

			const rowColor = (pm: PreparedMark, rowIdx: number, preferStroke: boolean): string => {
				const ch = preferStroke ? (pm.strokeChannel ?? pm.fillChannel) : (pm.fillChannel ?? pm.strokeChannel);
				if (ch && colorScale) {
					return colorScale.apply(pm.rows[rowIdx]?.[ch]);
				}
				return (preferStroke ? pm.strokeLiteral ?? pm.fillLiteral : pm.fillLiteral ?? pm.strokeLiteral) ?? palette.accent;
			};

			// Deferred top-layer annotations (Rule labels so data curves never erase them!)
			const topAnnotations: Array<{ x: number; y: number; text: string; fg: string }> = [];
			const deferredBarXLabels: Array<{ px1: number; px2: number; v2: number; row: number; color: string; lbl: string }> = [];

			for (const pm of prepared) {
				const tag = pm.tag;
				const mp = pm.props;

				// ---- RuleY ----
				if (tag === "RuleY") {
					const ys = resolveChannel(pm.rows, pm.ySpec);
					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						const pos = scalePos(yScale, ys[i]);
						if (pos === undefined) continue;
						const row = Math.round(pos);
						if (row < pY || row >= pY + pH) continue;
						const isZero = Number(ys[i]) === 0 && !pm.strokeLiteral && !mp.label;
						const col = pm.strokeLiteral ?? (isZero ? palette.muted : palette.dim);
						const ch = mp.solid || isZero ? "─" : "┄";
						for (let c = pX; c < pX + pW; c++) {
							const existing = buf.getCell(c, row);
							if (existing && existing.ch !== " " && existing.ch !== "·") continue;
							buf.setCell(c, row, ch, { fg: col, bg: existing?.bg ?? bgHex });
						}
						if (typeof mp.label === "string" && mp.label) {
							const lbl = ` ${mp.label}`;
							const lx = Math.max(pX, pX + pW - visibleWidth(lbl));
							topAnnotations.push({ x: lx, y: row, text: lbl, fg: col });
						}
					}
					continue;
				}

				// ---- RuleX ----
				if (tag === "RuleX") {
					const xs = resolveChannel(pm.rows, pm.xSpec);
					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						const pos = scalePos(xScale, xs[i]);
						if (pos === undefined) continue;
						const col = Math.round(pos);
						if (col < pX || col >= pX + pW) continue;
						const isZero = Number(xs[i]) === 0 && !pm.strokeLiteral && !mp.label;
						const color = pm.strokeLiteral ?? (isZero ? palette.muted : palette.dim);
						const ch = mp.solid || isZero ? "│" : "┆";
						for (let r = pY; r < pY + pH; r++) {
							const existing = buf.getCell(col, r);
							if (existing && /[█▇▆▅▄▃▂▁▀▌▍▎▏]/.test(existing.ch)) {
								if (pm.strokeLiteral && existing.ch === "█" && existing.fg) {
									buf.setCell(col, r, ch, { fg: color, bg: existing.fg });
								}
								continue;
							}
							buf.setCell(col, r, ch, { fg: color, bg: existing?.bg ?? bgHex });
						}
						if (typeof mp.label === "string" && mp.label) {
							const lbl = ` ${mp.label}`;
							const lx = col + 1 + visibleWidth(lbl) <= pX + pW ? col + 1 : Math.max(pX, col - visibleWidth(lbl));
							topAnnotations.push({ x: lx, y: pY, text: lbl, fg: color });
						}
					}
					continue;
				}

				// ---- Cell (2D Categorical Heatmap) ----
				if (tag === "Cell") {
					const xs = resolveChannel(pm.rows, pm.xSpec);
					const ys = resolveChannel(pm.rows, pm.ySpec);
					const fills = pm.fillChannel ? resolveChannel(pm.rows, pm.fillChannel) : [];
					const showVal = Boolean(mp.label);

					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						if (xScale.kind !== "band" || yScale.kind !== "band") continue;
						const bx = xScale.cells(String(xs[i] ?? ""));
						const by = yScale.cells(String(ys[i] ?? ""));
						if (!bx || !by) continue;
						const x0 = bx.start;
						const x1 = bx.start + bx.span;
						const y0 = by.start;
						const y1 = by.start + by.span;
						const color = rowColor(pm, i, false);
						const cw = bx.span;
						const ch = by.span;

						for (let r = y0; r < y1 && r < pY + pH; r++) {
							for (let c = x0; c < x1 && c < pX + pW; c++) {
								if (showVal) {
									buf.setCell(c, r, " ", { bg: color });
								} else {
									buf.setCell(c, r, "█", { fg: color, bg: bgHex });
								}
							}
						}
						if (showVal && cw >= 2 && fills[i] !== undefined) {
							const txt = formatSingleValue(fills[i]);
							if (visibleWidth(txt) <= cw) {
								const tx = x0 + Math.round((cw - visibleWidth(txt)) / 2);
								const ty = by.center;
								buf.drawText(tx, ty, cw, txt, { fg: contrastTextOn(color), bg: color });
							}
						}
					}
					continue;
				}

				// ---- BarX (Horizontal Fractional 1/8 Bars — Positive, Negative, Stacked, Grouped) ----
				if (tag === "BarX") {
					const xs = resolveChannel(pm.rows, pm.xSpec);
					const ys = resolveChannel(pm.rows, pm.ySpec);
					const x1s = pm.x1Spec !== undefined ? resolveChannel(pm.rows, pm.x1Spec) : undefined;
					const x2s = pm.x2Spec !== undefined ? resolveChannel(pm.rows, pm.x2Spec) : undefined;
					const showLabels = Boolean(mp.label);

					// Optional grouping subdivision per Y band
					const groupCol = pm.fillChannel;
					const groups = Boolean(mp.grouped) && groupCol ? [...new Set(pm.rows.map((r) => String(r[groupCol] ?? "")))] : [];

					// Check if zero is strictly interior (diverging bars!) so bars start cleanly beside the zero hairline
					const hasInteriorZero =
						xScale.kind === "continuous" &&
						Math.min(xScale.domain[0], xScale.domain[1]) < 0 &&
						Math.max(xScale.domain[0], xScale.domain[1]) > 0;
					const zeroCol = hasInteriorZero ? Math.round(scalePos(xScale, 0) ?? pX) : pX;

					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						let rowStart: number;
						let rowSpan = 1;
						let labelRow: number;
						if (yScale.kind === "band") {
							const by = yScale.cells(String(ys[i] ?? ""));
							if (!by) continue;
							rowStart = by.start;
							rowSpan = by.span;
							labelRow = by.center;
							if (groups.length > 1 && groupCol) {
								const gi = groups.indexOf(String(pm.rows[i]?.[groupCol] ?? ""));
								if (gi >= 0) {
									const subH = Math.max(1, Math.floor(rowSpan / groups.length));
									rowStart = Math.min(pY + pH - 1, rowStart + Math.min(rowSpan - 1, gi * subH));
									rowSpan = subH;
									labelRow = rowStart + Math.floor((rowSpan - 1) / 2);
								}
							}
						} else {
							const py = scalePos(yScale, ys[i]);
							if (py === undefined) continue;
							rowStart = Math.round(py);
							labelRow = rowStart;
						}

						const stacked = pm.stackX?.get(i);
						const v1 = stacked ? stacked[0] : x1s ? Number(x1s[i]) : 0;
						const v2 = stacked ? stacked[1] : x2s ? Number(x2s[i]) : Number(xs[i]);
						if (!Number.isFinite(v1) || !Number.isFinite(v2)) continue;

						let px1 = xBarEdge(v1);
						let px2 = xBarEdge(v2);
						if (hasInteriorZero && !pm.stackX) {
							if (v1 === 0 && v2 > 0) px1 = zeroCol + 1;
							else if (v1 === 0 && v2 < 0) px1 = zeroCol;
						}
						const color = rowColor(pm, i, false);
						for (let r = rowStart; r < rowStart + rowSpan && r < pY + pH; r++) {
							drawHorizontalBar(buf, px1, px2, r, pX, pX + pW - 1, color, bgHex);
						}

						if (showLabels && !pm.stackX) {
							const lbl = formatSingleValue(v2, { prefix: xCfg.prefix, unit: xCfg.unit, percent: xCfg.percent });
							deferredBarXLabels.push({ px1, px2, v2, row: labelRow, color, lbl });
						}
					}
					continue;
				}

				// ---- BarY (Vertical Fractional 1/8 Bars — Positive, Negative, Stacked, Grouped) ----
				if (tag === "BarY") {
					const xs = resolveChannel(pm.rows, pm.xSpec);
					const ys = resolveChannel(pm.rows, pm.ySpec);
					const y1s = pm.y1Spec !== undefined ? resolveChannel(pm.rows, pm.y1Spec) : undefined;
					const y2s = pm.y2Spec !== undefined ? resolveChannel(pm.rows, pm.y2Spec) : undefined;

					const groupCol = pm.fillChannel;
					const groups = Boolean(mp.grouped) && groupCol ? [...new Set(pm.rows.map((r) => String(r[groupCol] ?? "")))] : [];

					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						let colStart: number;
						let colW = 1;
						if (xScale.kind === "band") {
							const bx = xScale.cells(String(xs[i] ?? ""));
							if (!bx) continue;
							colStart = bx.start;
							colW = bx.span;
							if (groups.length > 1 && groupCol) {
								const gi = groups.indexOf(String(pm.rows[i]?.[groupCol] ?? ""));
								if (gi >= 0) {
									const subW = Math.max(1, Math.floor(colW / groups.length));
									colStart = colStart + gi * subW;
									colW = Math.max(1, subW - (subW >= 3 ? 1 : 0));
								}
							}
						} else {
							const px = scalePos(xScale, xs[i]);
							if (px === undefined) continue;
							colStart = Math.round(px);
						}

						const stacked = pm.stackY?.get(i);
						const v1 = stacked ? stacked[0] : y1s ? Number(y1s[i]) : 0;
						const v2 = stacked ? stacked[1] : y2s ? Number(y2s[i]) : Number(ys[i]);
						if (!Number.isFinite(v1) || !Number.isFinite(v2) || Math.abs(v2 - v1) <= 1e-12) continue;

						const py1 = yBarEdge(v1);
						const py2 = yBarEdge(v2);
						const color = rowColor(pm, i, false);
						drawVerticalBar(buf, colStart, colW, Math.min(py1, py2), Math.max(py1, py2), pY, pY + pH - 1, color, bgHex);
					}
					continue;
				}

				// ---- RectY / RectX / Rect (Histograms, Range Bars, Shaded Regions) ----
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
						const color = rowColor(pm, i, false);

						if (tag === "RectY" || (tag === "Rect" && x1s && x2s && !isTint)) {
							const rx1 = x1s ? xBarEdge(Number(x1s[i])) : scalePos(xScale, xs[i]);
							const rx2 = x2s ? xBarEdge(Number(x2s[i])) : rx1 !== undefined ? rx1 + 1 : undefined;
							if (rx1 === undefined || rx2 === undefined) continue;
							const c0 = Math.max(pX, Math.round(Math.min(rx1, rx2)));
							const c1 = Math.min(pX + pW, Math.round(Math.max(rx1, rx2)));
							const rawW = Math.max(1, c1 - c0);
							// Clean 1-cell gap between wide histogram bins just like Observable Plot's inset: 0.5
							const inset = rawW >= 3 && mp.inset !== 0 ? 1 : 0;
							const stacked = pm.stackY?.get(i);
							const vy1 = stacked ? stacked[0] : y1s ? Number(y1s[i]) : 0;
							const vy2 = stacked ? stacked[1] : y2s ? Number(y2s[i]) : Number(ys[i]);
							if (!Number.isFinite(vy1) || !Number.isFinite(vy2)) continue;
							const py1 = yBarEdge(vy1);
							const py2 = yBarEdge(vy2);
							drawVerticalBar(buf, c0, Math.max(1, rawW - inset), Math.min(py1, py2), Math.max(py1, py2), pY, pY + pH - 1, color, bgHex);
						} else if (tag === "RectX") {
							const stacked = pm.stackX?.get(i);
							const vx1 = stacked ? stacked[0] : x1s ? Number(x1s[i]) : 0;
							const vx2 = stacked ? stacked[1] : x2s ? Number(x2s[i]) : Number(xs[i]);
							if (!Number.isFinite(vx1) || !Number.isFinite(vx2)) continue;
							const px1 = xBarEdge(vx1);
							const px2 = xBarEdge(vx2);
							if (yScale.kind === "band") {
								const by = yScale.cells(String(ys[i] ?? ""));
								if (!by) continue;
								for (let r = by.start; r < by.start + by.span && r < pY + pH; r++) {
									drawHorizontalBar(buf, px1, px2, r, pX, pX + pW - 1, color, bgHex);
								}
							} else {
								const ry1 = y1s ? yBarEdge(Number(y1s[i])) : scalePos(yScale, ys[i]);
								const ry2 = y2s ? yBarEdge(Number(y2s[i])) : ry1 !== undefined ? ry1 + 1 : undefined;
								if (ry1 === undefined || ry2 === undefined) continue;
								const r0 = Math.max(pY, Math.round(Math.min(ry1, ry2)));
								const r1 = Math.min(pY + pH, Math.max(r0 + 1, Math.round(Math.max(ry1, ry2))));
								for (let r = r0; r < r1; r++) {
									drawHorizontalBar(buf, px1, px2, r, pX, pX + pW - 1, color, bgHex);
								}
							}
						} else {
							// Shaded highlight region <Rect x1={...} x2={...} tint />
							const sx1 = x1s ? scalePos(xScale, x1s[i]) : undefined;
							const sx2 = x2s ? scalePos(xScale, x2s[i]) : undefined;
							const sy1 = y1s ? scalePos(yScale, y1s[i]) : undefined;
							const sy2 = y2s ? scalePos(yScale, y2s[i]) : undefined;
							const rx1 = sx1 !== undefined ? Math.round(sx1) : pX;
							const rx2 = sx2 !== undefined ? Math.round(sx2) : pX + pW;
							const ry1 = sy1 !== undefined ? Math.round(sy1) : pY + pH;
							const ry2 = sy2 !== undefined ? Math.round(sy2) : pY;
							const tintBg = mixHex(bgHex, color, Number(mp.opacity ?? 0.22));
							for (let r = Math.max(pY, Math.min(ry1, ry2)); r < Math.min(pY + pH, Math.max(ry1, ry2)); r++) {
								for (let c = Math.max(pX, Math.min(rx1, rx2)); c < Math.min(pX + pW, Math.max(rx1, rx2)); c++) {
									buf.setCell(c, r, " ", { bg: tintBg });
								}
							}
						}
					}
					continue;
				}

				// ---- AreaY / Area ----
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
						if (px === undefined || !Number.isFinite(v1) || !Number.isFinite(v2)) continue;
						const gKey = groupCol ? String(pm.rows[i]?.[groupCol] ?? "") : "";
						const arr = groups.get(gKey) ?? [];
						arr.push({ px, yLo: yBarEdge(Math.min(v1, v2)), yHi: yBarEdge(Math.max(v1, v2)), color: rowColor(pm, i, false) });
						groups.set(gKey, arr);
					}

					const alpha = Number(mp.opacity ?? (pm.stackY ? 0.55 : 0.25));
					// Stacked areas use 2x vertical half-block (`▀`) sub-rows; translucent confidence bands use cell-bg tint so overlaid LineY curves preserve the tint cleanly.
					if (pm.stackY) {
						const subH = pH * 2;
						const subColors: Array<string | null> = new Array(pW * subH).fill(null);
						for (const pts of groups.values()) {
							pts.sort((a, b) => a.px - b.px);
							if (pts.length === 0) continue;
							const color = pts[0]!.color;
							const fillBg = mixHex(bgHex, color, Math.max(0.12, Math.min(0.85, alpha)));

							for (let c = pX; c < pX + pW; c++) {
								if (c < Math.floor(pts[0]!.px) || c > Math.ceil(pts[pts.length - 1]!.px)) continue;
								let yLo = pts[0]!.yLo;
								let yHi = pts[0]!.yHi;
								if (pts.length > 1) {
									let idx = 0;
									while (idx < pts.length - 2 && pts[idx + 1]!.px < c) idx++;
									const a = pts[idx]!;
									const b = pts[idx + 1]!;
									const span = b.px - a.px;
									const t = span <= 1e-6 ? 0 : Math.max(0, Math.min(1, (c - a.px) / span));
									yLo = a.yLo + (b.yLo - a.yLo) * t;
									yHi = a.yHi + (b.yHi - a.yHi) * t;
								}
								const topS = Math.max(0, Math.round((Math.min(yLo, yHi) - pY) * 2));
								const botS = Math.min(subH - 1, Math.round((Math.max(yLo, yHi) - pY) * 2) - 1);
								for (let sr = topS; sr <= botS; sr++) {
									subColors[sr * pW + (c - pX)] = fillBg;
								}
							}
						}
						for (let r = 0; r < pH; r++) {
							for (let ci = 0; ci < pW; ci++) {
								const topC = subColors[(r * 2) * pW + ci];
								const botC = subColors[(r * 2 + 1) * pW + ci];
								if (!topC && !botC) continue;
								const prevBg = buf.getCell(pX + ci, pY + r)?.bg ?? bgHex;
								if (topC && botC && topC === botC) {
									buf.setCell(pX + ci, pY + r, " ", { bg: topC });
								} else if (topC && botC) {
									buf.setCell(pX + ci, pY + r, "▀", { fg: topC, bg: botC });
								} else if (topC) {
									buf.setCell(pX + ci, pY + r, "▀", { fg: topC, bg: prevBg });
								} else if (botC) {
									buf.setCell(pX + ci, pY + r, "▄", { fg: botC, bg: prevBg });
								}
							}
						}
					} else {
						for (const pts of groups.values()) {
							pts.sort((a, b) => a.px - b.px);
							if (pts.length === 0) continue;
							const color = pts[0]!.color;
							const fillBg = mixHex(bgHex, color, Math.max(0.12, Math.min(0.85, alpha)));

							for (let c = pX; c < pX + pW; c++) {
								if (c < Math.floor(pts[0]!.px) || c > Math.ceil(pts[pts.length - 1]!.px)) continue;
								let yLo = pts[0]!.yLo;
								let yHi = pts[0]!.yHi;
								if (pts.length > 1) {
									let idx = 0;
									while (idx < pts.length - 2 && pts[idx + 1]!.px < c) idx++;
									const a = pts[idx]!;
									const b = pts[idx + 1]!;
									const span = b.px - a.px;
									const t = span <= 1e-6 ? 0 : Math.max(0, Math.min(1, (c - a.px) / span));
									yLo = a.yLo + (b.yLo - a.yLo) * t;
									yHi = a.yHi + (b.yHi - a.yHi) * t;
								}
								const topR = Math.max(pY, Math.floor(Math.min(yLo, yHi)));
								const botR = Math.min(pY + pH - 1, Math.floor(Math.max(yLo, yHi) - 0.05));
								for (let r = topR; r <= botR; r++) {
									buf.setCell(c, r, " ", { bg: fillBg });
								}
							}
						}
					}
					continue;
				}

				// ---- LineY / Line ----
				if (tag === "LineY" || tag === "Line") {
					const xs = resolveChannel(pm.rows, pm.xSpec);
					const ys = resolveChannel(pm.rows, pm.ySpec);
					const groupCol = pm.zChannel ?? pm.strokeChannel ?? pm.fillChannel;
					const winSize = Number(mp.window) || 0;
					const showDots = Boolean(mp.marker || mp.dots);

					const seriesMap = new Map<string, { color: string; pts: Array<{ px: number; py: number; xNum: number; yNum: number }> }>();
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
						entry.pts.push({ px, py, xNum: Number(xs[i]), yNum: Number(ys[i]) });
					}

					const seriesList = [...seriesMap.values()];
					// Sort points by X if quantitative
					if (xKind === "numeric" && mp.sort !== false) {
						for (const s of seriesList) s.pts.sort((a, b) => a.px - b.px);
					}
					// Optional moving-average window smoothing
					if (winSize > 1 && yScale.kind === "continuous") {
						for (const s of seriesList) {
							const smoothed = applyWindow(s.pts.map((p) => p.yNum), winSize, "mean");
							for (let i = 0; i < s.pts.length; i++) {
								s.pts[i]!.yNum = smoothed[i]!;
								s.pts[i]!.py = yScale.apply(smoothed[i]!);
							}
						}
					}

					const maxPts = Math.max(0, ...seriesList.map((s) => s.pts.length));
					const explicitMode = mp.mode === "braille" || mp.mode === "box" ? mp.mode : "auto";
					const useBraille =
						explicitMode === "braille" ||
						(explicitMode === "auto" && (seriesList.length >= 3 || maxPts > pW * 1.5));

					if (useBraille) {
						const grid = new BrailleGrid(pW, pH);
						for (const s of seriesList) {
							const pts: Array<[number, number]> = s.pts.map((p) => [
								((p.px - pX) / Math.max(1, pW - 1)) * (grid.pxW - 1),
								((p.py - pY) / Math.max(1, pH - 1)) * (grid.pxH - 1),
							]);
							grid.polyline(pts, false, s.color);
						}
						grid.paintInto(buf, pX, pY, palette.accent);
					} else {
						// Unbroken box-drawing curves (╭─╮│╰─╯)
						for (const s of seriesList) {
							if (s.pts.length === 0) continue;
							if (s.pts.length === 1) {
								buf.setCell(Math.round(s.pts[0]!.px), Math.round(s.pts[0]!.py), "●", { fg: s.color, bold: true });
								continue;
							}
							const colMin = Math.max(pX, Math.round(s.pts[0]!.px));
							const colMax = Math.min(pX + pW - 1, Math.round(s.pts[s.pts.length - 1]!.px));
							const rowsAtCol: number[] = [];
							for (let c = colMin; c <= colMax; c++) {
								let idx = 0;
								while (idx < s.pts.length - 2 && s.pts[idx + 1]!.px < c) idx++;
								const a = s.pts[idx]!;
								const b = s.pts[idx + 1]!;
								const span = b.px - a.px;
								const t = span <= 1e-6 ? 0 : Math.max(0, Math.min(1, (c - a.px) / span));
								const py = a.py + (b.py - a.py) * t;
								rowsAtCol.push(Math.max(pY, Math.min(pY + pH - 1, Math.round(py))));
							}
							for (let k = 0; k < rowsAtCol.length; k++) {
								const col = colMin + k;
								const y0 = rowsAtCol[k]!;
								const y1 = k + 1 < rowsAtCol.length ? rowsAtCol[k + 1]! : y0;
								if (y0 === y1) {
									buf.setCell(col, y0, "─", { fg: s.color, bold: true });
								} else {
									const goingDown = y1 > y0;
									buf.setCell(col, y0, goingDown ? "╮" : "╯", { fg: s.color, bold: true });
									const lo = Math.min(y0, y1);
									const hi = Math.max(y0, y1);
									for (let r = lo + 1; r < hi; r++) {
										buf.setCell(col, r, "│", { fg: s.color, bold: true });
									}
									buf.setCell(col, y1, goingDown ? "╰" : "╭", { fg: s.color, bold: true });
								}
							}
						}
					}

					if (showDots) {
						for (const s of seriesList) {
							for (const p of s.pts) {
								const cx = Math.round(p.px);
								const cy = Math.round(p.py);
								if (cx >= pX && cx < pX + pW && cy >= pY && cy < pY + pH) {
									buf.setCell(cx, cy, "●", { fg: s.color, bold: true });
								}
							}
						}
					}
					continue;
				}

				// ---- Link (Dumbbell connectors & Slope lines) ----
				if (tag === "Link") {
					const x1s = resolveChannel(pm.rows, pm.x1Spec ?? pm.xSpec);
					const x2s = resolveChannel(pm.rows, pm.x2Spec ?? pm.xSpec);
					const y1s = resolveChannel(pm.rows, pm.y1Spec ?? pm.ySpec);
					const y2s = resolveChannel(pm.rows, pm.y2Spec ?? pm.ySpec);
					let braille: BrailleGrid | null = null;

					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						const px1 = scalePos(xScale, x1s[i]);
						const px2 = scalePos(xScale, x2s[i]);
						const py1 = scalePos(yScale, y1s[i]);
						const py2 = scalePos(yScale, y2s[i]);
						if (px1 === undefined || px2 === undefined || py1 === undefined || py2 === undefined) continue;
						const color = pm.strokeLiteral ?? (pm.strokeChannel && colorScale ? colorScale.apply(pm.rows[i]?.[pm.strokeChannel]) : palette.muted);

						if (Math.abs(py1 - py2) < 0.08) {
							const row = Math.round(py1);
							const c0 = Math.max(pX, Math.round(Math.min(px1, px2)));
							const c1 = Math.min(pX + pW - 1, Math.round(Math.max(px1, px2)));
							for (let c = c0; c <= c1; c++) buf.setCell(c, row, "─", { fg: color, bg: bgHex });
						} else if (Math.abs(px1 - px2) < 0.08) {
							const col = Math.round(px1);
							const r0 = Math.max(pY, Math.round(Math.min(py1, py2)));
							const r1 = Math.min(pY + pH - 1, Math.round(Math.max(py1, py2)));
							for (let r = r0; r <= r1; r++) buf.setCell(col, r, "│", { fg: color, bg: bgHex });
						} else {
							if (!braille) braille = new BrailleGrid(pW, pH);
							const bx1 = ((px1 - pX) / Math.max(1, pW - 1)) * (braille.pxW - 1);
							const bx2 = ((px2 - pX) / Math.max(1, pW - 1)) * (braille.pxW - 1);
							const by1 = ((py1 - pY) / Math.max(1, pH - 1)) * (braille.pxH - 1);
							const by2 = ((py2 - pY) / Math.max(1, pH - 1)) * (braille.pxH - 1);
							braille.line(bx1, by1, bx2, by2, color);
						}
					}
					if (braille) braille.paintInto(buf, pX, pY, palette.muted);
					continue;
				}

				// ---- Dot (Scatter, Bubble, Strip Plot) ----
				if (tag === "Dot") {
					const xs = resolveChannel(pm.rows, pm.xSpec);
					const ys = resolveChannel(pm.rows, pm.ySpec);
					const rs = pm.rChannel ? resolveChannel(pm.rows, pm.rChannel) : undefined;
					const syms = pm.symbolChannel ? resolveChannel(pm.rows, pm.symbolChannel) : undefined;
					const defaultGlyph = typeof mp.symbol === "string" && !pm.symbolChannel && mp.symbol.length <= 2 ? mp.symbol : "●";
					const useBraille = mp.mode === "braille" || (mp.mode !== "glyph" && !pm.rChannel && !pm.symbolChannel && pm.rows.length > 60);

					if (useBraille) {
						const grid = new BrailleGrid(pW, pH);
						for (let i = 0; i < pm.rows.length; i++) {
							if (!matchesFacet(pm, i)) continue;
							const px = scalePos(xScale, xs[i]);
							const py = scalePos(yScale, ys[i]);
							if (px === undefined || py === undefined) continue;
							const bx = ((px - pX) / Math.max(1, pW - 1)) * (grid.pxW - 1);
							const by = ((py - pY) / Math.max(1, pH - 1)) * (grid.pxH - 1);
							const col = rowColor(pm, i, true);
							grid.setPixel(bx, by, col);
							grid.setPixel(bx + 1, by, col);
						}
						grid.paintInto(buf, pX, pY, palette.accent);
					} else {
						for (let i = 0; i < pm.rows.length; i++) {
							if (!matchesFacet(pm, i)) continue;
							const px = scalePos(xScale, xs[i]);
							const py = scalePos(yScale, ys[i]);
							if (px === undefined || py === undefined) continue;
							const col = Math.round(px);
							const row = Math.round(py);
							if (col < pX || col >= pX + pW || row < pY || row >= pY + pH) continue;
							let glyph = defaultGlyph;
							if (syms && syms[i] !== undefined) {
								glyph = symbolMap.get(String(syms[i])) ?? defaultGlyph;
							} else if (rs && isNumVal(Number(rs[i]))) {
								const rv = Number(rs[i]);
								const t = rMax === rMin ? 0.5 : Math.sqrt(Math.max(0, (rv - rMin) / (rMax - rMin)));
								const tier = Math.max(0, Math.min(RADIUS_GLYPHS.length - 1, Math.round(t * (RADIUS_GLYPHS.length - 1))));
								glyph = RADIUS_GLYPHS[tier]!;
							}
							const color = rowColor(pm, i, true);
							buf.setCell(col, row, glyph, { fg: color, bold: glyph === "◉" || glyph === "●" });
						}
					}
					continue;
				}

				// ---- BoxX / BoxY (Tukey Box-and-Whisker Quantile Plot) ----
				if ((tag === "BoxX" || tag === "BoxY") && pm.boxStats) {
					const isBoxX = tag === "BoxX";
					const facetKey = `${hasFx ? fxVal : ""}\0${hasFy ? fyVal : ""}`;

					for (const item of pm.boxStats) {
						if ((hasFx || hasFy) && item.facetKey !== facetKey) continue;
						const st = item.stats;
						const color =
							item.colorVal !== undefined && colorScale
								? colorScale.apply(item.colorVal)
								: pm.fillLiteral ?? pm.strokeLiteral ?? palette.accent;
						const iqrBg = mixHex(bgHex, color, 0.55);

						if (isBoxX) {
							const cy = scalePos(yScale, st.category);
							if (cy === undefined) continue;
							const row = Math.round(cy);
							if (row < pY || row >= pY + pH) continue;
							const wLo = Math.round(scalePos(xScale, st.whiskerLow) ?? pX);
							const q1 = Math.round(scalePos(xScale, st.q1) ?? pX);
							const med = Math.round(scalePos(xScale, st.median) ?? pX);
							const q3 = Math.round(scalePos(xScale, st.q3) ?? pX);
							const wHi = Math.round(scalePos(xScale, st.whiskerHigh) ?? pX);

							// Whisker line + end caps
							for (let c = Math.max(pX, wLo); c <= Math.min(pX + pW - 1, wHi); c++) {
								buf.setCell(c, row, "─", { fg: palette.muted, bg: bgHex });
							}
							if (wLo >= pX && wLo < pX + pW) buf.setCell(wLo, row, "├", { fg: palette.muted, bg: bgHex });
							if (wHi >= pX && wHi < pX + pW) buf.setCell(wHi, row, "┤", { fg: palette.muted, bg: bgHex });

							// IQR filled block
							for (let c = Math.max(pX, q1); c <= Math.min(pX + pW - 1, q3); c++) {
								buf.setCell(c, row, "█", { fg: iqrBg, bg: bgHex });
							}
							// High-contrast median tick
							if (med >= pX && med < pX + pW) {
								buf.setCell(med, row, "┃", { fg: contrastTextOn(iqrBg), bg: iqrBg, bold: true });
							}
							// Outliers
							for (const ov of st.outliers) {
								const oxp = Math.round(scalePos(xScale, ov) ?? -1);
								if (oxp >= pX && oxp < pX + pW) buf.setCell(oxp, row, "○", { fg: palette.muted, bg: bgHex });
							}
						} else {
							const cx = scalePos(xScale, st.category);
							if (cx === undefined) continue;
							const col = Math.round(cx);
							if (col < pX || col >= pX + pW) continue;
							const boxHalf = xScale.kind === "band" && xScale.bandwidth >= 5 ? 1 : 0;
							const wLo = Math.round(scalePos(yScale, st.whiskerLow) ?? pY + pH - 1);
							const q1 = Math.round(scalePos(yScale, st.q1) ?? pY + pH - 1);
							const med = Math.round(scalePos(yScale, st.median) ?? pY);
							const q3 = Math.round(scalePos(yScale, st.q3) ?? pY);
							const wHi = Math.round(scalePos(yScale, st.whiskerHigh) ?? pY);

							// Whisker vertical line + caps
							for (let r = Math.max(pY, Math.min(wLo, wHi)); r <= Math.min(pY + pH - 1, Math.max(wLo, wHi)); r++) {
								buf.setCell(col, r, "│", { fg: palette.muted, bg: bgHex });
							}
							if (wHi >= pY && wHi < pY + pH) buf.setCell(col, wHi, "┬", { fg: palette.muted, bg: bgHex });
							if (wLo >= pY && wLo < pY + pH) buf.setCell(col, wLo, "┴", { fg: palette.muted, bg: bgHex });

							// IQR box
							for (let r = Math.max(pY, Math.min(q1, q3)); r <= Math.min(pY + pH - 1, Math.max(q1, q3)); r++) {
								for (let c = Math.max(pX, col - boxHalf); c <= Math.min(pX + pW - 1, col + boxHalf); c++) {
									buf.setCell(c, r, "█", { fg: iqrBg, bg: bgHex });
								}
							}
							// Median bar
							if (med >= pY && med < pY + pH) {
								for (let c = Math.max(pX, col - boxHalf); c <= Math.min(pX + pW - 1, col + boxHalf); c++) {
									buf.setCell(c, med, "━", { fg: contrastTextOn(iqrBg), bg: iqrBg, bold: true });
								}
							}
							// Outliers
							for (const ov of st.outliers) {
								const oyp = Math.round(scalePos(yScale, ov) ?? -1);
								if (oyp >= pY && oyp < pY + pH) buf.setCell(col, oyp, "○", { fg: palette.muted, bg: bgHex });
							}
						}
					}
					continue;
				}

				// ---- TickX / TickY (Rug plots & Bullet target markers) ----
				if (tag === "TickX") {
					const xs = resolveChannel(pm.rows, pm.xSpec);
					const ys = pm.ySpec !== undefined ? resolveChannel(pm.rows, pm.ySpec) : undefined;
					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						const px = scalePos(xScale, xs[i]);
						if (px === undefined) continue;
						const col = Math.round(px);
						if (col < pX || col >= pX + pW) continue;
						const color = rowColor(pm, i, true);
						if (ys && yScale.kind === "band") {
							const by = yScale.cells(String(ys[i] ?? ""));
							if (!by) continue;
							for (let r = by.start; r < by.start + by.span && r < pY + pH; r++) {
								buf.setCell(col, r, "┃", { fg: color, bold: true });
							}
						} else if (ys) {
							const py = scalePos(yScale, ys[i]);
							if (py !== undefined) buf.setCell(col, Math.round(py), "┃", { fg: color, bold: true });
						} else {
							buf.setCell(col, pY + pH - 1, "│", { fg: color });
						}
					}
					continue;
				}

				if (tag === "TickY") {
					const ys = resolveChannel(pm.rows, pm.ySpec);
					const xs = pm.xSpec !== undefined ? resolveChannel(pm.rows, pm.xSpec) : undefined;
					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						const py = scalePos(yScale, ys[i]);
						if (py === undefined) continue;
						const row = Math.round(py);
						if (row < pY || row >= pY + pH) continue;
						const color = rowColor(pm, i, true);
						if (xs && xScale.kind === "band") {
							const bx = xScale.cells(String(xs[i] ?? ""));
							if (!bx) continue;
							for (let c = bx.start; c < bx.start + bx.span && c < pX + pW; c++) {
								buf.setCell(c, row, "━", { fg: color, bold: true });
							}
						} else {
							buf.setCell(pX, row, "─", { fg: color });
						}
					}
					continue;
				}

				// ---- TextMark (Data-space Callouts & Annotations) ----
				if (tag === "TextMark") {
					const xs = resolveChannel(pm.rows, pm.xSpec);
					const ys = resolveChannel(pm.rows, pm.ySpec);
					const texts = pm.textChannel ? resolveChannel(pm.rows, pm.textChannel) : pm.rows.map((r) => r.text ?? pm.text ?? "");
					const dx = Number(mp.dx ?? 0);
					const dy = Number(mp.dy ?? 0);
					const align = String(mp.align ?? "left");
					for (let i = 0; i < pm.rows.length; i++) {
						if (!matchesFacet(pm, i)) continue;
						const px = scalePos(xScale, xs[i]);
						const py = scalePos(yScale, ys[i]);
						if (px === undefined || py === undefined) continue;
						const txt = String(texts[i] ?? "");
						if (!txt) continue;
						const tw = visibleWidth(txt);
						let tx = Math.round(px) + dx;
						if (align === "center") tx -= Math.floor(tw / 2);
						else if (align === "right") tx -= tw;
						tx = Math.max(pX, Math.min(pX + pW - tw, tx));
						const ty = Math.max(pY, Math.min(pY + pH - 1, Math.round(py) + dy));
						const color = pm.fillLiteral ?? pm.strokeLiteral ?? resolveColor(mp.color, palette) ?? palette.text;
						buf.drawText(tx, ty, Math.max(0, pX + pW - tx), txt, { fg: color, bold: Boolean(mp.bold) });
					}
				}
			}

			// Paint deferred BarX labels after TickX/RuleX so labels automatically dodge vertical tick markers (`┃`/`│`)
			for (const bl of deferredBarXLabels) {
				const lw = visibleWidth(bl.lbl);
				const spanHasMarker = (startX: number): number => {
					for (let cx = startX; cx < startX + lw; cx++) {
						const ch = buf.getCell(cx, bl.row)?.ch;
						if (ch === "┃" || ch === "│" || ch === "┆" || ch === "●" || ch === "◆") return cx;
					}
					return -1;
				};
				if (bl.v2 >= 0) {
					const barStart = Math.floor(Math.min(bl.px1, bl.px2));
					const barEnd = Math.max(bl.px1, bl.px2);
					const outX = Math.ceil(barEnd) + 1;
					if (outX + lw <= pX + pW && spanHasMarker(outX) === -1) {
						const curBg = buf.getCell(outX, bl.row)?.bg ?? bgHex;
						buf.drawText(outX, bl.row, lw, bl.lbl, { fg: palette.text, bg: curBg });
					} else {
						// Fit cleanly inside the bar, dodging any TickX marker (`┃`) if one lands near the right tip!
						let inX = Math.max(barStart + 1, Math.floor(barEnd) - lw - 1);
						const hit = spanHasMarker(inX);
						if (hit >= 0) {
							inX = Math.max(barStart + 1, hit - lw - 1);
						}
						if (inX + lw <= pX + pW) {
							buf.drawText(inX, bl.row, lw, bl.lbl, { fg: contrastTextOn(bl.color), bg: bl.color, bold: true });
						}
					}
				} else {
					const lx = Math.floor(Math.min(bl.px1, bl.px2)) - lw - 1;
					if (lx >= pX && spanHasMarker(lx) === -1) {
						buf.drawText(lx, bl.row, lw, bl.lbl, { fg: palette.text, bg: bgHex });
					}
				}
			}

			// Paint deferred Rule annotations on top so curves never overwrite reference labels (preserving any tinted bg underneath!)
			for (const ann of topAnnotations) {
				for (let k = 0; k < ann.text.length && ann.x + k < pX + pW; k++) {
					const ch = ann.text[k]!;
					const cellBg = buf.getCell(ann.x + k, ann.y)?.bg ?? bgHex;
					buf.setCell(ann.x + k, ann.y, ch, { fg: ann.fg, bg: cellBg });
				}
			}
		}
	}

	// Bottom X-axis title (Observable Plot style: right-aligned `Label →`)
	if (showXAxis && xAxisTitle) {
		const lbl = `${xAxisTitle} →`;
		const lx = Math.max(ox + leftGutterW + yRuleW, ox + width - visibleWidth(lbl));
		buf.drawText(lx, oy + height - 1, Math.max(0, ox + width - lx), lbl, { fg: palette.dim, bg: bgHex });
	}
};
