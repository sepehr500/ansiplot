/**
 * True High-DPI Vector SVG painter for <Plot> Grammar of Graphics.
 * Consumes the exact same `planPlot()` IR as the ANSI CellBuffer painter — zero drift between ANSI and HD Kitty / SVG.
 */

import { compileStreamingJsx, computeScope, type ElementNode } from "../core/compiler.ts";
import { evalExpr, type Scope } from "../core/expr.ts";
import { renderJsx } from "../core/layout.ts";
import { getThemePalette, resolveColor, type ThemeInput } from "../core/style.ts";
import {
	createBandScale,
	createContinuousScale,
	createPointScale,
	formatSingleValue,
	formatTickSet,
	formatTimeTicks,
	type PositionScale,
} from "./scales.ts";
import { applyWindow, resolveChannel } from "./transforms.ts";
import {
	isNumVal,
	planPlot,
	scalePosContinuousCenter as scalePos,
	toAxisNum,
	type PlotMarkInput,
	type PreparedMark,
} from "./plan.ts";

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
	const plan = planPlot(plotProps, rawMarks, palette, cardBg);
	if (!plan) return "";
	const {
		prepared, xCfg, yCfg, globalGrid, xKind, yKind, xIsTime, yIsTime,
		xCatDomain, yCatDomain, xNumExtent, yNumExtent, preferXZero, preferYZero, requireXBand,
		legendShape, colorScale, rMin, rMax, symbolOrder, fxValues, fyValues, hasFx, hasFy,
		isCellPlot, showYAxis, showXAxis, title, subtitle, showLegend,
	} = plan;
	const symbolMap = new Map<string, number>();
	for (const s of symbolOrder) symbolMap.set(s, symbolMap.size);

	// Compute crisp layout heights in pixels
	const padX = 24;
	const padY = 20;
	const hasContinuousRamp = Boolean(colorScale && (colorScale.kind === "sequential" || colorScale.kind === "diverging") && colorScale.ramp);
	const hasSwatchLegend = showLegend && !hasContinuousRamp;
	const titleH = title || subtitle ? 26 : 0;
	const legendH = hasSwatchLegend ? 24 : 0;
	const yAxisTitle = yCfg.label === null ? undefined : yCfg.label;
	const xAxisTitle = xCfg.label === null ? undefined : xCfg.label;
	const yTitleH = showYAxis && yAxisTitle ? 24 : 0;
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
		out.push(`<text x="${padX}" y="${curY + 10}" fill="${palette.dim}" font-family="${font}" font-size="11">↑ ${esc(yAxisTitle)}</text>`);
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
							tickCount: (() => {
								const base = Math.max(3, Math.min(7, Math.floor(pW / 80)));
								const span = Math.abs(xNumExtent[1] - xNumExtent[0]);
								if (!xIsTime && Number.isInteger(xNumExtent[0]) && Number.isInteger(xNumExtent[1]) && span >= 2 && span <= 10) {
									return Math.min(base, Math.round(span));
								}
								return base;
							})(),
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
			// Pre-collect TickX marker positions so BarX labels dodge vertical target ticks cleanly
			const panelTickXs: Array<{ y0: number; y1: number; x: number }> = [];
			for (const pm of prepared) {
				if (pm.tag !== "TickX" || yScale.kind !== "band") continue;
				const txs = resolveChannel(pm.rows, pm.xSpec);
				const tys = pm.ySpec !== undefined ? resolveChannel(pm.rows, pm.ySpec) : undefined;
				for (let i = 0; i < pm.rows.length; i++) {
					if (!matchesFacet(pm, i)) continue;
					const tx = scalePos(xScale, txs[i]);
					const ty = tys ? yScale.apply(String(tys[i] ?? "")) : undefined;
					if (tx !== undefined && ty !== undefined) {
						panelTickXs.push({ y0: ty - 2, y1: ty + yScale.bandwidth + 2, x: tx });
					}
				}
			}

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
							const lblW = lbl.length * 6.8 + 4;
							const cy = y0 + bh / 2 + 4;
							const rowTicks = panelTickXs.filter((t) => cy >= t.y0 && cy <= t.y1);
							if (v2 >= 0) {
								const barRight = left + bw;
								const nearRight = barRight > pX + pW - 44;
								const hitsTick = (x0: number, x1: number) => rowTicks.some((t) => t.x >= x0 - 5 && t.x <= x1 + 5);
								if (nearRight) {
									let lx = barRight - 8;
									const hit = rowTicks.find((t) => t.x >= lx - lblW - 5 && t.x <= lx + 5);
									if (hit && hit.x - 8 - lblW >= left + 4) lx = hit.x - 8;
									deferredLabels.push(`<text x="${lx.toFixed(1)}" y="${cy.toFixed(1)}" text-anchor="end" fill="${contrastTextOn(col)}" font-family="${mono}" font-size="11" font-weight="600">${esc(lbl)}</text>`);
								} else if (hitsTick(barRight + 6, barRight + 6 + lblW) && bw >= lblW + 14) {
									// Outside-right would collide with a TickX target marker → tuck cleanly inside bar
									deferredLabels.push(`<text x="${(barRight - 8).toFixed(1)}" y="${cy.toFixed(1)}" text-anchor="end" fill="${contrastTextOn(col)}" font-family="${mono}" font-size="11" font-weight="600">${esc(lbl)}</text>`);
								} else {
									deferredLabels.push(`<text x="${(barRight + 6).toFixed(1)}" y="${cy.toFixed(1)}" fill="${palette.text}" font-family="${mono}" font-size="11">${esc(lbl)}</text>`);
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
					const fk = `${hasFx ? fxVal : ""}\0${hasFy ? fyVal : ""}`;
					for (const entry of pm.boxStats ?? []) {
						if ((hasFx || hasFy) && entry.facetKey !== fk) continue;
						const stats = entry.stats;
						const cat = stats.category;
						const col =
							pm.fillLiteral ??
							pm.strokeLiteral ??
							(entry.colorVal !== undefined && colorScale ? colorScale.apply(entry.colorVal) : palette.blue);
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
					const dx = Number(mp.dx ?? 0) * 7;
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
