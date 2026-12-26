/**
 * Pure 2D ANSI Cell Buffer — owns every (col, row) character cell directly.
 * Handles wide graphemes/emoji safely via pi-tui's visibleWidth() and emits compact truecolor SGR runs.
 */

import { ansiBg, ansiFg, type BorderStyleName } from "./style.ts";
import { splitGraphemes, truncateToWidth, visibleWidth } from "./text.ts";

export { splitGraphemes };

export interface CellStyle {
	fg?: string;
	bg?: string;
	bold?: boolean;
	dim?: boolean;
	italic?: boolean;
	underline?: boolean;
	strikethrough?: boolean;
}

interface Cell extends CellStyle {
	ch: string;
	continuation: boolean;
}

const BORDER_GLYPHS: Record<
	Exclude<BorderStyleName, "none">,
	{ tl: string; t: string; tr: string; r: string; br: string; b: string; bl: string; l: string }
> = {
	round: { tl: "╭", t: "─", tr: "╮", r: "│", br: "╯", b: "─", bl: "╰", l: "│" },
	single: { tl: "┌", t: "─", tr: "┐", r: "│", br: "┘", b: "─", bl: "└", l: "│" },
	double: { tl: "╔", t: "═", tr: "╗", r: "║", br: "╝", b: "═", bl: "╚", l: "║" },
	bold: { tl: "┏", t: "━", tr: "┓", r: "┃", br: "┛", b: "━", bl: "┗", l: "┃" },
	dashed: { tl: "┌", t: "┄", tr: "┐", r: "┆", br: "┘", b: "┄", bl: "└", l: "┆" },
	classic: { tl: "+", t: "-", tr: "+", r: "|", br: "+", b: "-", bl: "+", l: "|" },
};

export class CellBuffer {
	readonly width: number;
	readonly height: number;
	private readonly grid: Cell[][];

	constructor(width: number, height: number) {
		this.width = Math.max(1, Math.floor(width));
		this.height = Math.max(1, Math.floor(height));
		this.grid = Array.from({ length: this.height }, () =>
			Array.from({ length: this.width }, () => ({ ch: " ", continuation: false })),
		);
	}

	private inBounds(x: number, y: number): boolean {
		return x >= 0 && y >= 0 && x < this.width && y < this.height;
	}

	getCell(x: number, y: number): Readonly<Cell> | undefined {
		const ix = Math.floor(x);
		const iy = Math.floor(y);
		if (!this.inBounds(ix, iy)) return undefined;
		return this.grid[iy]![ix];
	}

	setCell(x: number, y: number, ch: string, style?: CellStyle): void {
		const ix = Math.floor(x);
		const iy = Math.floor(y);
		if (!this.inBounds(ix, iy)) return;

		const row = this.grid[iy]!;
		// If overwriting the second half of a wide char, blank out its lead cell
		if (row[ix]!.continuation && ix > 0) {
			row[ix - 1] = { ...row[ix - 1]!, ch: " ", continuation: false };
		}

		const w = Math.max(1, visibleWidth(ch));
		const existing = row[ix]!;
		row[ix] = {
			ch,
			continuation: false,
			fg: style?.fg ?? existing.fg,
			bg: style?.bg ?? existing.bg,
			bold: style?.bold ?? false,
			dim: style?.dim ?? false,
			italic: style?.italic ?? false,
			underline: style?.underline ?? false,
			strikethrough: style?.strikethrough ?? false,
		};

		if (w > 1 && ix + 1 < this.width) {
			row[ix + 1] = {
				ch: "",
				continuation: true,
				fg: row[ix]!.fg,
				bg: row[ix]!.bg,
			};
		}
	}

	fillRect(x: number, y: number, w: number, h: number, bg: string): void {
		const x0 = Math.max(0, Math.floor(x));
		const y0 = Math.max(0, Math.floor(y));
		const x1 = Math.min(this.width, Math.floor(x + w));
		const y1 = Math.min(this.height, Math.floor(y + h));
		for (let row = y0; row < y1; row++) {
			const line = this.grid[row]!;
			for (let col = x0; col < x1; col++) {
				line[col] = { ch: " ", continuation: false, bg };
			}
		}
	}

	drawText(x: number, y: number, maxW: number, text: string, style?: CellStyle): void {
		const iy = Math.floor(y);
		if (iy < 0 || iy >= this.height || maxW <= 0) return;

		let col = Math.floor(x);
		const limit = Math.min(this.width, col + Math.floor(maxW));
		for (const g of splitGraphemes(text)) {
			if (g === "\n" || g === "\r") continue;
			const gw = visibleWidth(g);
			if (gw <= 0) continue;
			if (col + gw > limit) break;
			if (col >= 0) {
				this.setCell(col, iy, g, style);
			}
			col += gw;
		}
	}

	drawBorder(
		x: number,
		y: number,
		w: number,
		h: number,
		borderStyle: BorderStyleName,
		fg?: string,
		bg?: string,
		sides?: { top?: boolean; right?: boolean; bottom?: boolean; left?: boolean },
		title?: string,
		titleFg?: string,
	): void {
		if (borderStyle === "none" || w < 2 || h < 2) return;
		const g = BORDER_GLYPHS[borderStyle];
		const top = sides?.top ?? true;
		const right = sides?.right ?? true;
		const bottom = sides?.bottom ?? true;
		const left = sides?.left ?? true;
		const st: CellStyle = { fg, bg };

		const x0 = Math.floor(x);
		const y0 = Math.floor(y);
		const x1 = Math.floor(x + w - 1);
		const y1 = Math.floor(y + h - 1);

		if (top) {
			for (let cx = x0 + (left ? 1 : 0); cx <= x1 - (right ? 1 : 0); cx++) {
				this.setCell(cx, y0, g.t, st);
			}
		}
		if (bottom) {
			for (let cx = x0 + (left ? 1 : 0); cx <= x1 - (right ? 1 : 0); cx++) {
				this.setCell(cx, y1, g.b, st);
			}
		}
		if (left) {
			for (let cy = y0 + (top ? 1 : 0); cy <= y1 - (bottom ? 1 : 0); cy++) {
				this.setCell(x0, cy, g.l, st);
			}
		}
		if (right) {
			for (let cy = y0 + (top ? 1 : 0); cy <= y1 - (bottom ? 1 : 0); cy++) {
				this.setCell(x1, cy, g.r, st);
			}
		}

		if (top && left) this.setCell(x0, y0, g.tl, st);
		if (top && right) this.setCell(x1, y0, g.tr, st);
		if (bottom && left) this.setCell(x0, y1, g.bl, st);
		if (bottom && right) this.setCell(x1, y1, g.br, st);

		if (top && title && w > 6) {
			const label = ` ${title} `;
			this.drawText(x0 + 2, y0, w - 4, label, { fg: titleFg ?? fg, bg, bold: true });
		}
	}

	toAnsiLines(maxWidth = this.width): string[] {
		const lines: string[] = [];
		const RESET = "\x1b[0m";

		for (let y = 0; y < this.height; y++) {
			const row = this.grid[y]!;
			// Trim trailing default unstyled spaces to keep terminal output crisp
			let lastUsed = -1;
			for (let x = this.width - 1; x >= 0; x--) {
				const c = row[x]!;
				if (c.continuation || c.ch !== " " || c.bg) {
					lastUsed = x;
					break;
				}
			}
			if (lastUsed === -1) {
				lines.push("");
				continue;
			}

			let out = "";
			let curKey = "";
			let dirty = false;

			for (let x = 0; x <= lastUsed; x++) {
				const c = row[x]!;
				if (c.continuation) continue;

				const key = `${c.fg ?? ""}|${c.bg ?? ""}|${c.bold ? 1 : 0}${c.dim ? 1 : 0}${c.italic ? 1 : 0}${c.underline ? 1 : 0}${c.strikethrough ? 1 : 0}`;
				if (key !== curKey) {
					if (dirty) out += RESET;
					let sgr = "";
					if (c.bold) sgr += "\x1b[1m";
					if (c.dim) sgr += "\x1b[2m";
					if (c.italic) sgr += "\x1b[3m";
					if (c.underline) sgr += "\x1b[4m";
					if (c.strikethrough) sgr += "\x1b[9m";
					if (c.fg) sgr += ansiFg(c.fg);
					if (c.bg) sgr += ansiBg(c.bg);
					out += sgr;
					curKey = key;
					dirty = sgr.length > 0;
				}
				out += c.ch;
			}
			if (dirty) out += RESET;
			lines.push(truncateToWidth(out, maxWidth));
		}

		// Trim trailing completely blank lines
		while (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
		return lines;
	}

	/**
	 * Render this exact 2D CellBuffer into a crisp, zero-artifact SVG (great for README / Gallery docs).
	 * Block elements (█, ▁..▇, ▏..▉, ▀, ▄) are emitted as exact vector <rect>s so stacked bars have zero seams.
	 */
	toSvg(opts: { bg?: string; fg?: string; cellW?: number; cellH?: number; pad?: number; fontSize?: number } = {}): string {
		const bg = opts.bg ?? "#0e141b";
		const defaultFg = opts.fg ?? "#f5e8c8";
		const cellW = opts.cellW ?? 8.1;
		const cellH = opts.cellH ?? 17;
		const pad = opts.pad ?? 14;
		const fontSize = opts.fontSize ?? 13.5;

		// Trim trailing blank rows
		let usedH = this.height;
		while (usedH > 1) {
			const row = this.grid[usedH - 1]!;
			const hasContent = row.some((c) => c.continuation || c.ch !== " " || c.bg);
			if (hasContent) break;
			usedH--;
		}

		const svgW = Math.round(this.width * cellW + pad * 2);
		const svgH = Math.round(usedH * cellH + pad * 2);
		const esc = (s: string) =>
			s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

		const V_FRAC: Record<string, number> = { "▁": 1 / 8, "▂": 2 / 8, "▃": 3 / 8, "▄": 4 / 8, "▅": 5 / 8, "▆": 6 / 8, "▇": 7 / 8 };
		const H_FRAC: Record<string, number> = { "▏": 1 / 8, "▎": 2 / 8, "▍": 3 / 8, "▌": 4 / 8, "▋": 5 / 8, "▊": 6 / 8, "▉": 7 / 8 };

		const bgRects: string[] = [];
		const fgRects: string[] = [];
		const texts: string[] = [];

		for (let y = 0; y < usedH; y++) {
			const row = this.grid[y]!;
			const py = pad + y * cellH;

			// 1. Coalesce background fills per row (emitted in a dedicated bottom layer so row y+1's bg NEVER paints over row y's fg overlap!)
			let x = 0;
			while (x < this.width) {
				const cellBg = row[x]!.bg;
				if (!cellBg) {
					x++;
					continue;
				}
				let xEnd = x + 1;
				while (xEnd < this.width && row[xEnd]!.bg === cellBg) xEnd++;
				bgRects.push(
					`<rect x="${(pad + x * cellW).toFixed(1)}" y="${py.toFixed(1)}" width="${((xEnd - x) * cellW + 0.35).toFixed(1)}" height="${(cellH + 0.5).toFixed(1)}" fill="${cellBg}"/>`,
				);
				x = xEnd;
			}

			// 2. Vector block glyphs + coalesced monospace text runs
			x = 0;
			while (x < this.width) {
				const c = row[x]!;
				if (c.continuation || c.ch === " ") {
					x++;
					continue;
				}
				const px = pad + x * cellW;
				const fg = c.fg ?? defaultFg;

				if (c.ch === "█") {
					let xEnd = x + 1;
					while (xEnd < this.width && !row[xEnd]!.continuation && row[xEnd]!.ch === "█" && (row[xEnd]!.fg ?? defaultFg) === fg) {
						xEnd++;
					}
					fgRects.push(
						`<rect x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="${((xEnd - x) * cellW + 0.35).toFixed(1)}" height="${(cellH + 0.55).toFixed(1)}" fill="${fg}"/>`,
					);
					x = xEnd;
					continue;
				}
				if (c.ch === "▀") {
					let xEnd = x + 1;
					while (xEnd < this.width && !row[xEnd]!.continuation && row[xEnd]!.ch === "▀" && (row[xEnd]!.fg ?? defaultFg) === fg) {
						xEnd++;
					}
					fgRects.push(
						`<rect x="${px.toFixed(1)}" y="${(py - 0.1).toFixed(1)}" width="${((xEnd - x) * cellW + 0.35).toFixed(1)}" height="${(cellH / 2 + 0.45).toFixed(1)}" fill="${fg}"/>`,
					);
					x = xEnd;
					continue;
				}
				if (c.ch === "▄") {
					let xEnd = x + 1;
					while (xEnd < this.width && !row[xEnd]!.continuation && row[xEnd]!.ch === "▄" && (row[xEnd]!.fg ?? defaultFg) === fg) {
						xEnd++;
					}
					fgRects.push(
						`<rect x="${px.toFixed(1)}" y="${(py + cellH / 2).toFixed(1)}" width="${((xEnd - x) * cellW + 0.35).toFixed(1)}" height="${(cellH / 2 + 0.55).toFixed(1)}" fill="${fg}"/>`,
					);
					x = xEnd;
					continue;
				}
				if (V_FRAC[c.ch] !== undefined) {
					const f = V_FRAC[c.ch]!;
					let xEnd = x + 1;
					while (xEnd < this.width && !row[xEnd]!.continuation && row[xEnd]!.ch === c.ch && (row[xEnd]!.fg ?? defaultFg) === fg) {
						xEnd++;
					}
					const bh = cellH * f;
					fgRects.push(
						`<rect x="${px.toFixed(1)}" y="${(py + cellH - bh).toFixed(1)}" width="${((xEnd - x) * cellW + 0.35).toFixed(1)}" height="${(bh + 0.55).toFixed(1)}" fill="${fg}"/>`,
					);
					x = xEnd;
					continue;
				}
				if (H_FRAC[c.ch] !== undefined) {
					const f = H_FRAC[c.ch]!;
					const bw = cellW * f;
					fgRects.push(
						`<rect x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="${(bw + 0.25).toFixed(1)}" height="${(cellH + 0.55).toFixed(1)}" fill="${fg}"/>`,
					);
					x++;
					continue;
				}

				if (c.ch === "─" || c.ch === "━") {
					let xEnd = x + 1;
					while (xEnd < this.width && !row[xEnd]!.continuation && row[xEnd]!.ch === c.ch && (row[xEnd]!.fg ?? defaultFg) === fg) {
						xEnd++;
					}
					const sw = c.ch === "━" ? 2.2 : 1.1;
					const ly = py + cellH * 0.52;
					fgRects.push(
						`<rect x="${px.toFixed(1)}" y="${(ly - sw / 2).toFixed(1)}" width="${((xEnd - x) * cellW + 0.3).toFixed(1)}" height="${sw.toFixed(1)}" fill="${fg}"/>`,
					);
					x = xEnd;
					continue;
				}
				if (c.ch === "│" || c.ch === "┃") {
					const sw = c.ch === "┃" ? 2.2 : 1.1;
					const lx = px + cellW * 0.5;
					fgRects.push(
						`<rect x="${(lx - sw / 2).toFixed(1)}" y="${py.toFixed(1)}" width="${sw.toFixed(1)}" height="${(cellH + 0.3).toFixed(1)}" fill="${fg}"/>`,
					);
					x++;
					continue;
				}
				if (c.ch === "╭" || c.ch === "╮" || c.ch === "╰" || c.ch === "╯") {
					const cx = px + cellW * 0.5;
					const cy = py + cellH * 0.52;
					const r = 3.5;
					let d = "";
					if (c.ch === "╭") d = `M ${(px + cellW).toFixed(1)} ${cy.toFixed(1)} L ${(cx + r).toFixed(1)} ${cy.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${cx.toFixed(1)} ${(cy + r).toFixed(1)} L ${cx.toFixed(1)} ${(py + cellH).toFixed(1)}`;
					else if (c.ch === "╮") d = `M ${px.toFixed(1)} ${cy.toFixed(1)} L ${(cx - r).toFixed(1)} ${cy.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${cx.toFixed(1)} ${(cy + r).toFixed(1)} L ${cx.toFixed(1)} ${(py + cellH).toFixed(1)}`;
					else if (c.ch === "╰") d = `M ${cx.toFixed(1)} ${py.toFixed(1)} L ${cx.toFixed(1)} ${(cy - r).toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${(cx + r).toFixed(1)} ${cy.toFixed(1)} L ${(px + cellW).toFixed(1)} ${cy.toFixed(1)}`;
					else d = `M ${cx.toFixed(1)} ${py.toFixed(1)} L ${cx.toFixed(1)} ${(cy - r).toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${(cx - r).toFixed(1)} ${cy.toFixed(1)} L ${px.toFixed(1)} ${cy.toFixed(1)}`;
					fgRects.push(`<path d="${d}" fill="none" stroke="${fg}" stroke-width="1.1"/>`);
					x++;
					continue;
				}

				// Coalesce regular text with identical style; break on 2+ spaces so right-edge columns stay pixel-aligned across fonts!
				const bold = Boolean(c.bold);
				const italic = Boolean(c.italic);
				const dim = Boolean(c.dim);
				let run = c.ch;
				let xEnd = x + Math.max(1, visibleWidth(c.ch));
				let spaceStreak = 0;
				while (xEnd < this.width) {
					const next = row[xEnd]!;
					if (
						next.continuation ||
						next.ch === "█" ||
						next.ch === "▀" ||
						next.ch === "▄" ||
						next.ch === "─" ||
						next.ch === "━" ||
						next.ch === "│" ||
						next.ch === "┃" ||
						next.ch === "╭" ||
						next.ch === "╮" ||
						next.ch === "╰" ||
						next.ch === "╯" ||
						V_FRAC[next.ch] !== undefined ||
						H_FRAC[next.ch] !== undefined
					) {
						break;
					}
					if (next.ch === " ") {
						spaceStreak++;
						if (spaceStreak >= 2 || next.bg !== c.bg) break;
					} else {
						spaceStreak = 0;
						const nfg = next.fg ?? defaultFg;
						if (nfg !== fg || Boolean(next.bold) !== bold || Boolean(next.italic) !== italic || Boolean(next.dim) !== dim) {
							break;
						}
					}
					run += next.ch;
					xEnd += Math.max(1, visibleWidth(next.ch));
				}
				const trimmedRun = run.replace(/\s+$/, "");
				if (trimmedRun) {
					const attrs = [
						`x="${px.toFixed(1)}"`,
						`y="${(py + cellH * 0.78).toFixed(1)}"`,
						`fill="${fg}"`,
						bold ? `font-weight="700"` : "",
						italic ? `font-style="italic"` : "",
						dim ? `opacity="0.65"` : "",
					]
						.filter(Boolean)
						.join(" ");
					texts.push(`<text ${attrs} xml:space="preserve">${esc(trimmedRun)}</text>`);
				}
				x = xEnd;
			}
		}

		return [
			`<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}">`,
			`<rect width="100%" height="100%" rx="10" fill="${bg}"/>`,
			`<g>`,
			...bgRects,
			...fgRects,
			`</g>`,
			`<g font-family="ui-monospace, 'JetBrains Mono', 'Fira Code', Menlo, Consolas, monospace" font-size="${fontSize}">`,
			...texts,
			`</g>`,
			`</svg>`,
		].join("\n");
	}
}
