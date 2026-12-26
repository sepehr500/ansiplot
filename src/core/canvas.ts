/**
 * Arbitrary terminal graphics primitives painted straight into CellBuffer:
 *   - BrailleCanvas (<Canvas>): 2x4 sub-pixel Unicode Braille (U+2800..U+28FF)
 *     supporting Line, Circle, Ellipse, Rect, Polyline, Arc, Dot, Label
 *   - HalfBlockCanvas (<PixelCanvas>): 1x2 full-RGB pixel grid using '▀' (top=fg, bottom=bg)
 *   - BigText (<BigText>): crisp 3-row Unicode block hero numbers/text ('█▀▄')
 *   - Sparkline (<Sparkline>): '▁▂▃▄▅▆▇█'
 */

import type { CellBuffer } from "./buffer.ts";

// Braille dot bit positions for (dx in 0..1, dy in 0..3)
const BRAILLE_BITS = [
	[0x01, 0x08],
	[0x02, 0x10],
	[0x04, 0x20],
	[0x40, 0x80],
] as const;

export class BrailleGrid {
	readonly cols: number;
	readonly rows: number;
	readonly pxW: number;
	readonly pxH: number;
	private readonly bits: Uint8Array;
	private readonly colors: Array<string | undefined>;

	constructor(cols: number, rows: number) {
		this.cols = Math.max(1, Math.floor(cols));
		this.rows = Math.max(1, Math.floor(rows));
		this.pxW = this.cols * 2;
		this.pxH = this.rows * 4;
		this.bits = new Uint8Array(this.cols * this.rows);
		this.colors = new Array<string | undefined>(this.cols * this.rows);
	}

	setPixel(px: number, py: number, color?: string): void {
		const ix = Math.round(px);
		const iy = Math.round(py);
		if (ix < 0 || iy < 0 || ix >= this.pxW || iy >= this.pxH) return;
		const cx = Math.floor(ix / 2);
		const cy = Math.floor(iy / 4);
		const dx = ix % 2;
		const dy = iy % 4;
		const idx = cy * this.cols + cx;
		this.bits[idx] = (this.bits[idx] ?? 0) | BRAILLE_BITS[dy]![dx]!;
		if (color) this.colors[idx] = color;
	}

	line(x0: number, y0: number, x1: number, y1: number, color?: string): void {
		let ix0 = Math.round(x0);
		let iy0 = Math.round(y0);
		const ix1 = Math.round(x1);
		const iy1 = Math.round(y1);
		const dx = Math.abs(ix1 - ix0);
		const dy = Math.abs(iy1 - iy0);
		const sx = ix0 < ix1 ? 1 : -1;
		const sy = iy0 < iy1 ? 1 : -1;
		let err = dx - dy;

		for (let guard = 0; guard < 4000; guard++) {
			this.setPixel(ix0, iy0, color);
			if (ix0 === ix1 && iy0 === iy1) break;
			const e2 = 2 * err;
			if (e2 > -dy) {
				err -= dy;
				ix0 += sx;
			}
			if (e2 < dx) {
				err += dx;
				iy0 += sy;
			}
		}
	}

	rect(x: number, y: number, w: number, h: number, fill: boolean, color?: string): void {
		const x0 = Math.round(x);
		const y0 = Math.round(y);
		const x1 = Math.round(x + w);
		const y1 = Math.round(y + h);
		if (fill) {
			for (let py = y0; py <= y1; py++) {
				for (let px = x0; px <= x1; px++) this.setPixel(px, py, color);
			}
		} else {
			this.line(x0, y0, x1, y0, color);
			this.line(x1, y0, x1, y1, color);
			this.line(x1, y1, x0, y1, color);
			this.line(x0, y1, x0, y0, color);
		}
	}

	ellipse(cx: number, cy: number, rx: number, ry: number, fill: boolean, color?: string): void {
		if (rx <= 0 || ry <= 0) return;
		if (fill) {
			const x0 = Math.floor(cx - rx);
			const x1 = Math.ceil(cx + rx);
			const y0 = Math.floor(cy - ry);
			const y1 = Math.ceil(cy + ry);
			for (let py = y0; py <= y1; py++) {
				for (let px = x0; px <= x1; px++) {
					const nx = (px - cx) / rx;
					const ny = (py - cy) / ry;
					if (nx * nx + ny * ny <= 1) this.setPixel(px, py, color);
				}
			}
		} else {
			const steps = Math.max(24, Math.ceil(Math.PI * 2 * Math.max(rx, ry) * 1.5));
			for (let i = 0; i < steps; i++) {
				const a = (i / steps) * Math.PI * 2;
				this.setPixel(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry, color);
			}
		}
	}

	arc(cx: number, cy: number, r: number, startDeg: number, endDeg: number, color?: string): void {
		if (r <= 0) return;
		const a0 = (startDeg * Math.PI) / 180;
		const a1 = (endDeg * Math.PI) / 180;
		const steps = Math.max(16, Math.ceil(Math.abs(a1 - a0) * r * 2));
		for (let i = 0; i <= steps; i++) {
			const a = a0 + ((a1 - a0) * i) / steps;
			this.setPixel(cx + Math.cos(a) * r, cy + Math.sin(a) * r, color);
		}
	}

	polyline(points: Array<[number, number]>, closed: boolean, color?: string): void {
		if (points.length === 0) return;
		if (points.length === 1) {
			this.setPixel(points[0]![0], points[0]![1], color);
			return;
		}
		for (let i = 0; i < points.length - 1; i++) {
			this.line(points[i]![0], points[i]![1], points[i + 1]![0], points[i + 1]![1], color);
		}
		if (closed && points.length > 2) {
			const last = points[points.length - 1]!;
			this.line(last[0], last[1], points[0]![0], points[0]![1], color);
		}
	}

	paintInto(buf: CellBuffer, ox: number, oy: number, defaultFg?: string, bg?: string): void {
		for (let cy = 0; cy < this.rows; cy++) {
			for (let cx = 0; cx < this.cols; cx++) {
				const idx = cy * this.cols + cx;
				const mask = this.bits[idx] ?? 0;
				if (mask === 0) continue;
				const ch = String.fromCharCode(0x2800 + mask);
				buf.setCell(ox + cx, oy + cy, ch, { fg: this.colors[idx] ?? defaultFg, bg });
			}
		}
	}
}

export class HalfBlockGrid {
	readonly cols: number;
	readonly rows: number;
	readonly pxW: number;
	readonly pxH: number;
	private readonly pixels: Array<string | undefined>;

	constructor(cols: number, rows: number) {
		this.cols = Math.max(1, Math.floor(cols));
		this.rows = Math.max(1, Math.floor(rows));
		this.pxW = this.cols;
		this.pxH = this.rows * 2;
		this.pixels = new Array<string | undefined>(this.pxW * this.pxH);
	}

	setPixel(px: number, py: number, color: string): void {
		const ix = Math.round(px);
		const iy = Math.round(py);
		if (ix < 0 || iy < 0 || ix >= this.pxW || iy >= this.pxH) return;
		this.pixels[iy * this.pxW + ix] = color;
	}

	fillRect(x: number, y: number, w: number, h: number, color: string): void {
		const x0 = Math.max(0, Math.floor(x));
		const y0 = Math.max(0, Math.floor(y));
		const x1 = Math.min(this.pxW, Math.ceil(x + w));
		const y1 = Math.min(this.pxH, Math.ceil(y + h));
		for (let py = y0; py < y1; py++) {
			for (let px = x0; px < x1; px++) this.pixels[py * this.pxW + px] = color;
		}
	}

	circle(cx: number, cy: number, r: number, color: string): void {
		const x0 = Math.max(0, Math.floor(cx - r));
		const x1 = Math.min(this.pxW - 1, Math.ceil(cx + r));
		const y0 = Math.max(0, Math.floor(cy - r));
		const y1 = Math.min(this.pxH - 1, Math.ceil(cy + r));
		for (let py = y0; py <= y1; py++) {
			for (let px = x0; px <= x1; px++) {
				const dx = px - cx;
				const dy = py - cy;
				if (dx * dx + dy * dy <= r * r) this.pixels[py * this.pxW + px] = color;
			}
		}
	}

	paintInto(buf: CellBuffer, ox: number, oy: number, fallbackBg?: string): void {
		for (let cy = 0; cy < this.rows; cy++) {
			for (let cx = 0; cx < this.cols; cx++) {
				const top = this.pixels[cy * 2 * this.pxW + cx];
				const bot = this.pixels[(cy * 2 + 1) * this.pxW + cx];
				if (!top && !bot) continue;
				if (top && bot) {
					buf.setCell(ox + cx, oy + cy, "▀", { fg: top, bg: bot });
				} else if (top) {
					buf.setCell(ox + cx, oy + cy, "▀", { fg: top, bg: fallbackBg });
				} else if (bot) {
					buf.setCell(ox + cx, oy + cy, "▄", { fg: bot, bg: fallbackBg });
				}
			}
		}
	}
}

// Clean 3-row Unicode block glyphs for hero KPIs like "53°F", "$20", "+12.4%"
const BIG_FONT: Record<string, [string, string, string]> = {
	"0": ["█▀█", "█ █", "▀▀▀"],
	"1": ["▀█ ", " █ ", "▀▀▀"],
	"2": ["▀▀█", "█▀▀", "▀▀▀"],
	"3": ["▀▀█", " ▀█", "▀▀▀"],
	"4": ["█ █", "▀▀█", "  ▀"],
	"5": ["█▀▀", "▀▀█", "▀▀▀"],
	"6": ["█▀▀", "█▀█", "▀▀▀"],
	"7": ["▀▀█", "  █", "  ▀"],
	"8": ["█▀█", "█▀█", "▀▀▀"],
	"9": ["█▀█", "▀▀█", "▀▀▀"],
	A: ["█▀█", "█▀█", "▀ ▀"],
	B: ["█▀▄", "█▀▄", "▀▀ "],
	C: ["█▀▀", "█  ", "▀▀▀"],
	D: ["█▀▄", "█ █", "▀▀ "],
	E: ["█▀▀", "█▀ ", "▀▀▀"],
	F: ["█▀▀", "█▀ ", "▀  "],
	G: ["█▀▀", "█ █", "▀▀▀"],
	H: ["█ █", "█▀█", "▀ ▀"],
	I: ["▀█▀", " █ ", "▀▀▀"],
	J: ["  █", "  █", "▀▀ "],
	K: ["█ █", "█▀▄", "▀ ▀"],
	L: ["█  ", "█  ", "▀▀▀"],
	M: ["█▄█", "█ █", "▀ ▀"],
	N: ["█▀█", "█ █", "▀ ▀"],
	O: ["█▀█", "█ █", "▀▀▀"],
	P: ["█▀█", "█▀▀", "▀  "],
	Q: ["█▀█", "█▄█", "  ▀"],
	R: ["█▀█", "█▀▄", "▀ ▀"],
	S: ["█▀▀", "▀▀█", "▀▀▀"],
	T: ["▀█▀", " █ ", " ▀ "],
	U: ["█ █", "█ █", "▀▀▀"],
	V: ["█ █", "█ █", " ▀ "],
	W: ["█ █", "█▄█", "▀ ▀"],
	X: ["█ █", " ▀▄", "▀ ▀"],
	Y: ["█ █", " ▀█", "▀▀ "],
	Z: ["▀▀█", "▄▀ ", "▀▀▀"],
	"°": ["▀█", "  ", "  "],
	".": ["  ", "  ", "▀ "],
	",": ["  ", "  ", "▄ "],
	":": ["▄ ", "▄ ", "  "],
	"%": ["▀▄", "▄▀", "  "],
	"$": ["▄█▄", "▀▀█", "▀▀ "],
	"+": ["   ", "▄█▄", " ▀ "],
	"-": ["   ", "▀▀▀", "   "],
	"/": ["  █", " █ ", "▀  "],
	" ": ["  ", "  ", "  "],
};

export const renderBigTextLines = (text: string): [string, string, string] => {
	const r0: string[] = [];
	const r1: string[] = [];
	const r2: string[] = [];
	for (const ch of text.toUpperCase()) {
		const g = BIG_FONT[ch];
		if (g) {
			r0.push(g[0]);
			r1.push(g[1]);
			r2.push(g[2]);
		} else {
			r0.push(" ");
			r1.push(ch);
			r2.push(" ");
		}
	}
	return [r0.join(" "), r1.join(" "), r2.join(" ")];
};

const SPARK_CHARS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];

const EIGHTH_BLOCKS = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉", "█"];

export const renderSmoothBar = (fraction: number, width: number): string => {
	const clamped = Math.max(0, Math.min(1, fraction));
	const totalEighths = Math.round(clamped * width * 8);
	const full = Math.floor(totalEighths / 8);
	const rem = totalEighths % 8;
	return "█".repeat(full) + (rem > 0 ? EIGHTH_BLOCKS[rem]! : "");
};

export interface LineChartSeries {
	name?: string;
	values: number[];
	color?: string;
}

export interface LineChartOptions {
	width: number;
	height: number;
	series: LineChartSeries[];
	xLabels?: string[];
	yMin?: number;
	yMax?: number;
	prefix?: string;
	unit?: string;
	refLine?: { value: number; label?: string; color?: string };
	highlightIndex?: number;
	mode?: "smooth" | "braille";
	palette: {
		text: string;
		muted: string;
		dim: string;
		border: string;
		accent: string;
		blue: string;
		teal: string;
		success: string;
		warning: string;
	};
	bg?: string;
}

const fmtAxisNum = (v: number, prefix = "", unit = "", scaleMax?: number): string => {
	const abs = Math.abs(v);
	const ref = scaleMax ?? abs;
	const body =
		abs >= 1000
			? `${(v / 1000).toFixed(1)}k`
			: abs === 0
				? prefix === "$" && ref < 10
					? "0.00"
					: "0"
				: abs >= 10
					? String(Math.round(v))
					: abs >= 1
						? v.toFixed(abs % 1 === 0 ? 0 : 2).replace(/0$/, "")
						: v.toFixed(2);
	return `${prefix}${body}${unit}`;
};

/**
 * First-class terminal LineChart with dedicated left Y-axis gutter, top legend,
 * clean bottom X-axis, optional horizontal reference line, and ZERO label/curve collisions.
 * Default mode="smooth" draws unbroken crisp Unicode box-drawing curves (╭─╮│╰─╯, asciichart style).
 */
export const paintLineChart = (buf: CellBuffer, ox: number, oy: number, opts: LineChartOptions): void => {
	const { width, height, series, xLabels, prefix = "", unit = "", refLine, highlightIndex, mode = "smooth", palette, bg } = opts;
	if (width < 16 || height < 4 || series.length === 0) return;

	const allVals = series.flatMap((s) => s.values).filter(Number.isFinite);
	if (refLine && Number.isFinite(refLine.value)) allVals.push(refLine.value);
	if (allVals.length === 0) return;

	const rawMin = opts.yMin !== undefined ? opts.yMin : Math.min(...allVals);
	const rawMax = opts.yMax !== undefined ? opts.yMax : Math.max(...allVals);
	const yMin = rawMin;
	const yMax = rawMax === rawMin ? rawMin + 1 : rawMax;
	const span = yMax - yMin;

	const hasLegend = series.some((s) => s.name) || Boolean(refLine?.label);
	const legendRows = hasLegend ? 1 : 0;
	const xAxisRows = xLabels && xLabels.length > 0 ? 1 : 0;
	const plotH = Math.max(3, height - legendRows - xAxisRows - 1); // -1 for X-axis rule

	const yTopLabel = fmtAxisNum(yMax, prefix, unit, yMax);
	const yMidLabel = fmtAxisNum((yMin + yMax) / 2, prefix, unit, yMax);
	const yBotLabel = fmtAxisNum(yMin, prefix, unit, yMax);
	const gutterW = Math.max(yTopLabel.length, yMidLabel.length, yBotLabel.length) + 1;
	const plotX = ox + gutterW + 1; // +1 for '│' axis
	const plotY = oy + legendRows;
	const plotW = Math.max(8, width - gutterW - 1);

	const seriesColors = [palette.accent, palette.blue, palette.teal, palette.success, palette.warning];

	// 1. Top legend row (never collides with data!)
	if (hasLegend) {
		let lx = ox;
		for (let i = 0; i < series.length; i++) {
			const s = series[i]!;
			if (!s.name) continue;
			const c = s.color ?? seriesColors[i % seriesColors.length]!;
			buf.drawText(lx, oy, 2, "━ ", { fg: c, bg, bold: true });
			lx += 2;
			buf.drawText(lx, oy, Math.max(0, ox + width - lx), s.name, { fg: palette.text, bg });
			lx += s.name.length + 3;
		}
		if (refLine?.label) {
			const rc = refLine.color ?? palette.dim;
			buf.drawText(lx, oy, 2, "┄ ", { fg: rc, bg });
			lx += 2;
			buf.drawText(lx, oy, Math.max(0, ox + width - lx), refLine.label, { fg: palette.muted, bg });
		}
	}

	// 2. Left Y-axis gutter + vertical rule + bottom horizontal rule
	const midRow = Math.floor((plotH - 1) / 2);
	for (let r = 0; r < plotH; r++) {
		const isTop = r === 0;
		const isMid = r === midRow && plotH >= 5;
		const isBot = r === plotH - 1;
		const tick = isTop ? yTopLabel : isMid ? yMidLabel : isBot ? yBotLabel : "";
		if (tick) {
			const pad = Math.max(0, gutterW - 1 - tick.length);
			buf.drawText(ox + pad, plotY + r, tick.length, tick, { fg: palette.dim, bg });
		}
		buf.setCell(ox + gutterW, plotY + r, isTop || isMid ? "┤" : "│", { fg: palette.border, bg });
	}
	buf.setCell(ox + gutterW, plotY + plotH, "└", { fg: palette.border, bg });
	buf.drawText(plotX, plotY + plotH, plotW, "─".repeat(plotW), { fg: palette.border, bg });

	// 3. Optional horizontal reference line (drawn behind series)
	if (refLine && Number.isFinite(refLine.value)) {
		const refNorm = (refLine.value - yMin) / span;
		const refRow = Math.max(0, Math.min(plotH - 1, Math.round((1 - refNorm) * (plotH - 1))));
		buf.drawText(plotX, plotY + refRow, plotW, "┄".repeat(plotW), { fg: refLine.color ?? palette.dim, bg });
	}

	// 4. Plot series
	const sampleAt = (vals: number[], col: number): number => {
		if (vals.length === 1) return vals[0]!;
		const t = plotW <= 1 ? 0 : (col / (plotW - 1)) * (vals.length - 1);
		const i0 = Math.floor(t);
		const i1 = Math.min(vals.length - 1, i0 + 1);
		const frac = t - i0;
		return vals[i0]! * (1 - frac) + vals[i1]! * frac;
	};

	if (mode === "braille") {
		const grid = new BrailleGrid(plotW, plotH);
		for (let si = 0; si < series.length; si++) {
			const s = series[si]!;
			if (s.values.length === 0) continue;
			const colColor = s.color ?? seriesColors[si % seriesColors.length]!;
			const pts: Array<[number, number]> = [];
			const totalPxX = grid.pxW - 1;
			const totalPxY = grid.pxH - 1;
			for (let i = 0; i < s.values.length; i++) {
				const px = s.values.length === 1 ? 0 : (i / (s.values.length - 1)) * totalPxX;
				const norm = Math.max(0, Math.min(1, (s.values[i]! - yMin) / span));
				const py = (1 - norm) * totalPxY;
				pts.push([px, py]);
			}
			// Draw 2px-thick curve so Braille looks crisp instead of faint!
			grid.polyline(pts, false, colColor);
			grid.polyline(
				pts.map(([x, y]) => [x, Math.max(0, y - 1)]),
				false,
				colColor,
			);
		}
		grid.paintInto(buf, plotX, plotY, palette.accent, bg);
	} else {
		// Unbroken continuous Unicode box-drawing curve (asciichart style — razor sharp!)
		for (let si = 0; si < series.length; si++) {
			const s = series[si]!;
			if (s.values.length === 0) continue;
			const colColor = s.color ?? seriesColors[si % seriesColors.length]!;

			const rows: number[] = [];
			for (let c = 0; c < plotW; c++) {
				const v = sampleAt(s.values, c);
				const norm = Math.max(0, Math.min(1, (v - yMin) / span));
				rows.push(Math.round((1 - norm) * (plotH - 1)));
			}

			for (let c = 0; c < plotW; c++) {
				const y0 = rows[c]!;
				const y1 = c + 1 < plotW ? rows[c + 1]! : y0;

				if (y0 === y1) {
					buf.setCell(plotX + c, plotY + y0, "─", { fg: colColor, bg, bold: true });
				} else {
					const goingDown = y1 > y0;
					buf.setCell(plotX + c, plotY + y0, goingDown ? "╮" : "╯", { fg: colColor, bg, bold: true });
					const lo = Math.min(y0, y1);
					const hi = Math.max(y0, y1);
					for (let r = lo + 1; r < hi; r++) {
						buf.setCell(plotX + c, plotY + r, "│", { fg: colColor, bg, bold: true });
					}
					buf.setCell(plotX + c, plotY + y1, goingDown ? "╰" : "╭", { fg: colColor, bg, bold: true });
				}
			}

			// Optional highlighted point marker (e.g. live scrubbed slider position!)
			if (si === 0 && highlightIndex !== undefined && s.values.length > 1) {
				const clamped = Math.max(0, Math.min(s.values.length - 1, highlightIndex));
				const hc = Math.round((clamped / (s.values.length - 1)) * (plotW - 1));
				const hy = rows[hc] ?? 0;
				buf.setCell(plotX + hc, plotY + hy, "●", { fg: palette.text, bg, bold: true });
			}
		}
	}

	// 5. Bottom X-axis labels cleanly distributed with zero clipping
	if (xLabels && xLabels.length > 0) {
		const labelY = plotY + plotH + 1;
		for (let i = 0; i < xLabels.length; i++) {
			const lbl = xLabels[i]!;
			const frac = xLabels.length === 1 ? 0 : i / (xLabels.length - 1);
			let lx = plotX + Math.round(frac * (plotW - 1));
			if (i === xLabels.length - 1) lx = plotX + Math.max(0, plotW - lbl.length);
			else if (i > 0) lx = Math.max(plotX, Math.min(plotX + plotW - lbl.length, lx - Math.floor(lbl.length / 2)));
			buf.drawText(lx, labelY, Math.max(0, plotX + plotW - lx), lbl, { fg: palette.dim, bg });
		}
	}
};

export interface TimelineLane {
	label: string;
	start: number;
	end: number;
	color?: string;
	note?: string;
}

export const paintTimeline = (
	buf: CellBuffer,
	ox: number,
	oy: number,
	width: number,
	lanes: TimelineLane[],
	opts: {
		max?: number;
		unit?: string;
		palette: LineChartOptions["palette"];
		bg?: string;
	},
): void => {
	if (lanes.length === 0 || width < 20) return;
	const { unit = "", palette, bg } = opts;
	const maxVal = Math.max(1e-6, opts.max ?? Math.max(...lanes.map((l) => l.end)));
	const labelW = Math.min(Math.floor(width * 0.3), Math.max(6, ...lanes.map((l) => l.label.length)));
	const notes = lanes.map((l) => l.note ?? `${fmtAxisNum(l.end - l.start, "", unit)}`);
	const noteW = Math.min(12, Math.max(4, ...notes.map((n) => n.length)));
	const trackX = ox + labelW + 2;
	const trackW = Math.max(8, width - labelW - noteW - 4);
	const tones = [palette.accent, palette.blue, palette.teal, palette.success, palette.warning];

	for (let i = 0; i < lanes.length; i++) {
		const lane = lanes[i]!;
		const rowY = oy + i;
		const c = lane.color ?? tones[i % tones.length]!;
		const lbl = lane.label.length > labelW ? `${lane.label.slice(0, Math.max(1, labelW - 1))}…` : lane.label;
		buf.drawText(ox, rowY, labelW, lbl, { fg: palette.muted, bg });

		// Subtle track rail
		buf.drawText(trackX, rowY, trackW, "·".repeat(trackW), { fg: palette.border, bg });

		const sFrac = Math.max(0, Math.min(1, lane.start / maxVal));
		const eFrac = Math.max(sFrac, Math.min(1, lane.end / maxVal));
		const sx = Math.floor(sFrac * trackW);
		const ex = Math.max(sx + 1, Math.min(trackW, Math.round(eFrac * trackW)));
		const barLen = Math.max(1, ex - sx);
		buf.drawText(trackX + sx, rowY, barLen, "█".repeat(barLen), { fg: c, bg });

		const note = notes[i]!;
		buf.drawText(trackX + trackW + 2, rowY, noteW, note, { fg: palette.text, bg, bold: i === 0 });
	}

	// Axis ticks row beneath lanes
	const axisY = oy + lanes.length;
	const startLbl = `0${unit}`;
	const midLbl = fmtAxisNum(maxVal / 2, "", unit);
	const endLbl = fmtAxisNum(maxVal, "", unit);
	buf.drawText(trackX, axisY, startLbl.length, startLbl, { fg: palette.dim, bg });
	buf.drawText(trackX + Math.max(0, Math.floor((trackW - midLbl.length) / 2)), axisY, midLbl.length, midLbl, { fg: palette.dim, bg });
	buf.drawText(trackX + Math.max(0, trackW - endLbl.length), axisY, endLbl.length, endLbl, { fg: palette.dim, bg });
};

export interface FlowStep {
	title: string;
	sub?: string;
	color?: string;
}

export const paintFlow = (
	buf: CellBuffer,
	ox: number,
	oy: number,
	width: number,
	steps: FlowStep[],
	palette: LineChartOptions["palette"],
	bg?: string,
): void => {
	if (steps.length === 0 || width < 16) return;
	const arrowW = 3; // "─▶ " or "──▶"
	const count = steps.length;
	const totalArrows = (count - 1) * arrowW;
	const boxW = Math.max(10, Math.floor((width - totalArrows) / count));
	const hasSub = steps.some((s) => Boolean(s.sub));
	const boxH = hasSub ? 4 : 3;

	let cx = ox;
	for (let i = 0; i < count; i++) {
		const st = steps[i]!;
		const w = i === count - 1 ? Math.max(8, Math.min(boxW, ox + width - cx)) : boxW;
		if (cx + 6 > ox + width) break;
		const borderFg = st.color ?? palette.border;
		buf.drawBorder(cx, oy, w, boxH, "round", borderFg, bg);
		const innerW = Math.max(1, w - 4);
		const title = st.title.length > innerW ? `${st.title.slice(0, Math.max(1, innerW - 1))}…` : st.title;
		buf.drawText(cx + 2, oy + 1, innerW, title, { fg: st.color ?? palette.text, bg, bold: true });
		if (hasSub && st.sub) {
			const sub = st.sub.length > innerW ? `${st.sub.slice(0, Math.max(1, innerW - 1))}…` : st.sub;
			buf.drawText(cx + 2, oy + 2, innerW, sub, { fg: palette.dim, bg });
		}
		cx += w;
		if (i < count - 1 && cx + arrowW <= ox + width) {
			const midY = oy + Math.floor(boxH / 2);
			buf.drawText(cx, midY, arrowW, "──▶", { fg: palette.dim, bg });
			cx += arrowW;
		}
	}
};

export interface TreeNodeItem {
	label: string;
	note?: string;
	color?: string;
	children?: TreeNodeItem[];
}

export const flattenTreeLines = (
	nodes: TreeNodeItem[],
	prefix = "",
): Array<{ connector: string; label: string; note?: string; color?: string }> => {
	const out: Array<{ connector: string; label: string; note?: string; color?: string }> = [];
	for (let i = 0; i < nodes.length; i++) {
		const n = nodes[i]!;
		const isLast = i === nodes.length - 1;
		const branch = prefix ? `${prefix}${isLast ? "└─ " : "├─ "}` : "";
		out.push({ connector: branch, label: n.label, note: n.note, color: n.color });
		if (n.children && n.children.length > 0) {
			const nextPrefix = prefix ? `${prefix}${isLast ? "   " : "│  "}` : " ";
			out.push(...flattenTreeLines(n.children, nextPrefix));
		}
	}
	return out;
};

export const paintTree = (
	buf: CellBuffer,
	ox: number,
	oy: number,
	width: number,
	nodes: TreeNodeItem[],
	palette: LineChartOptions["palette"],
	bg?: string,
): void => {
	const flat = flattenTreeLines(nodes);
	for (let i = 0; i < flat.length; i++) {
		const row = flat[i]!;
		const y = oy + i;
		const connLen = row.connector.length;
		if (connLen > 0) {
			buf.drawText(ox, y, Math.min(width, connLen), row.connector, { fg: palette.border, bg });
		}
		const note = row.note ?? "";
		const noteW = note ? note.length + 2 : 0;
		const labelMax = Math.max(4, width - connLen - noteW);
		const lbl = row.label.length > labelMax ? `${row.label.slice(0, Math.max(1, labelMax - 1))}…` : row.label;
		buf.drawText(ox + connLen, y, labelMax, lbl, {
			fg: row.color ?? (connLen === 0 ? palette.text : palette.muted),
			bg,
			bold: connLen === 0 || Boolean(row.color),
		});
		if (note) {
			const nx = ox + Math.max(connLen + lbl.length + 1, width - note.length);
			buf.drawText(nx, y, Math.max(0, ox + width - nx), note, { fg: palette.dim, bg });
		}
	}
};

const mixHex = (a: string, b: string, t: number): string => {
	const parse = (h: string) => [
		Number.parseInt(h.slice(1, 3), 16),
		Number.parseInt(h.slice(3, 5), 16),
		Number.parseInt(h.slice(5, 7), 16),
	];
	if (!/^#[0-9a-fA-F]{6}$/.test(a) || !/^#[0-9a-fA-F]{6}$/.test(b)) return b;
	const [r1, g1, b1] = parse(a);
	const [r2, g2, b2] = parse(b);
	const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
	return `#${ch(r1! + (r2! - r1!) * t)}${ch(g1! + (g2! - g1!) * t)}${ch(b1! + (b2! - b1!) * t)}`;
};

export const paintHeatmap = (
	buf: CellBuffer,
	ox: number,
	oy: number,
	width: number,
	opts: {
		rows: string[];
		cols: string[];
		values: number[][];
		color?: string;
		unit?: string;
		palette: LineChartOptions["palette"];
		bg?: string;
	},
): void => {
	const { rows, cols, values, unit = "", palette, bg } = opts;
	if (rows.length === 0 || cols.length === 0) return;

	const accent = opts.color ?? palette.accent;
	const base = bg ?? "#15222c";
	const flat = values.flat().filter(Number.isFinite);
	const minV = flat.length > 0 ? Math.min(...flat) : 0;
	const maxV = flat.length > 0 ? Math.max(...flat) : 1;
	const span = maxV === minV ? 1 : maxV - minV;

	const labelW = Math.min(12, Math.max(3, ...rows.map((r) => r.length)));
	const gridX = ox + labelW + 2;
	const cellW = Math.max(3, Math.min(6, Math.floor((width - labelW - 2) / cols.length)));

	// Column header row
	for (let c = 0; c < cols.length; c++) {
		const colLbl = cols[c]!.slice(0, cellW - 1);
		buf.drawText(gridX + c * cellW, oy, cellW - 1, colLbl, { fg: palette.dim, bg });
	}

	// Data rows (crisp filled blocks smoothly shaded in truecolor!)
	const block = "█".repeat(Math.max(2, cellW - 1));
	for (let r = 0; r < rows.length; r++) {
		const y = oy + 1 + r;
		const rLbl = rows[r]!.slice(0, labelW);
		buf.drawText(ox, y, labelW, rLbl, { fg: palette.muted, bg });
		const rowVals = values[r] ?? [];
		for (let c = 0; c < cols.length; c++) {
			const v = Number(rowVals[c] ?? 0);
			const norm = Math.max(0, Math.min(1, (v - minV) / span));
			if (norm < 0.06) {
				buf.drawText(gridX + c * cellW, y, block.length, "·".repeat(block.length), { fg: palette.border, bg });
			} else {
				const shaded = mixHex(base, accent, 0.22 + norm * 0.78);
				buf.drawText(gridX + c * cellW, y, block.length, block, { fg: shaded, bg });
			}
		}
	}

	// Compact intensity legend on bottom row
	const legY = oy + 1 + rows.length;
	let lx = gridX;
	const lowStr = `${fmtAxisNum(minV, "", unit)} `;
	buf.drawText(lx, legY, lowStr.length, lowStr, { fg: palette.dim, bg });
	lx += lowStr.length;
	for (const step of [0.2, 0.4, 0.6, 0.8, 1.0]) {
		buf.drawText(lx, legY, 2, "██", { fg: mixHex(base, accent, step), bg });
		lx += 2;
	}
	const hiStr = ` ${fmtAxisNum(maxV, "", unit)}`;
	buf.drawText(lx, legY, hiStr.length, hiStr, { fg: palette.dim, bg });
};

export const renderSparklineString = (values: number[]): string => {
	if (values.length === 0) return "";
	const min = Math.min(...values);
	const max = Math.max(...values);
	const span = max === min ? 1 : max - min;
	return values
		.map((v) => {
			const idx = Math.max(0, Math.min(7, Math.round(((v - min) / span) * 7)));
			return SPARK_CHARS[idx]!;
		})
		.join("");
};
