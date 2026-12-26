/**
 * Lower-level Yoga Flexbox Layout + 2D ANSI CellBuffer Paint Engine.
 * Zero React, zero Ink overhead:
 *   Streaming AST (compiler.ts) → Yoga Flexbox Tree → 2D CellBuffer → string[] for pi-tui.
 */

import Yoga, { type Node as YogaNode } from "yoga-layout";
import { CellBuffer, type CellStyle } from "./buffer.ts";
import {
	BrailleGrid,
	HalfBlockGrid,
	flattenTreeLines,
	paintFlow,
	paintHeatmap,
	paintLineChart,
	paintTimeline,
	paintTree,
	renderSmoothBar,
	renderSparklineString,
	type TreeNodeItem,
} from "./canvas.ts";
import { compileStreamingJsx, computeScope, type AstNode, type CompiledJsx, type ElementNode } from "./compiler.ts";
import { evalExpr, formatExprVal, runHandler, type Scope, type Setters } from "./expr.ts";
import { paintPlot, type PlotMarkInput } from "../plot/render.ts";
import {
	getThemePalette,
	resolveColor,
	resolveNodeStyle,
	type ResolvedStyle,
	type ThemeInput,
	type ThemePalette,
} from "./style.ts";
import { truncateToWidth, visibleWidth, wrapText } from "./text.ts";

export interface InteractiveControl {
	id: string;
	kind: "button" | "slider" | "checkbox" | "switch" | "tabs";
	label: string;
	activate: () => void;
	adjust?: (delta: number) => void;
}

export interface RenderResult {
	lines: string[];
	controls: InteractiveControl[];
	width: number;
	height: number;
	buffer: CellBuffer;
}

interface LayoutBox {
	kind:
		| "container"
		| "text"
		| "bigtext"
		| "canvas"
		| "pixelcanvas"
		| "sparkline"
		| "progress"
		| "barchart"
		| "linechart"
		| "plot"
		| "timeline"
		| "flow"
		| "tree"
		| "heatmap"
		| "divider"
		| "table"
		| "button"
		| "slider"
		| "checkbox"
		| "switch"
		| "tabs";
	ast: ElementNode;
	style: ResolvedStyle;
	evalProps: Record<string, unknown>;
	yoga: YogaNode;
	children: LayoutBox[];
	text?: string;
	lines?: string[];
	title?: string;
	focused?: boolean;
	tableRows?: Array<{ header: boolean; cells: string[] }>;
	tabItems?: Array<{ value: string; label: string; node: ElementNode }>;
	activeTabValue?: string;
}

const evalNodeProps = (node: ElementNode, scope: Scope): Record<string, unknown> => {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(node.props)) {
		if (k === "onClick" || k === "onChange") {
			out[k] = v.kind === "expr" ? v.expr : v.value;
			continue;
		}
		out[k] = v.kind === "lit" ? v.value : evalExpr(v.expr, scope);
	}
	return out;
};

const collectInlineText = (nodes: AstNode[], scope: Scope): string => {
	let out = "";
	for (const n of nodes) {
		if (n.type === "text") {
			out += n.value;
		} else if (n.type === "expr") {
			out += formatExprVal(evalExpr(n.expr, scope));
		} else if (n.tag === "Newline" || n.tag === "br") {
			const count = Number(n.props.count?.kind === "expr" ? evalExpr(n.props.count.expr, scope) : 1) || 1;
			out += "\n".repeat(Math.max(1, Math.min(10, count)));
		} else {
			out += collectInlineText(n.children, scope);
		}
	}
	return out
		.split("\n")
		.map((l) => l.replace(/[ \t]+/g, " "))
		.join("\n")
		.trim();
};

const applyYogaStyle = (yn: YogaNode, st: ResolvedStyle): void => {
	if (st.flexDirection === "row") yn.setFlexDirection(Yoga.FLEX_DIRECTION_ROW);
	else if (st.flexDirection === "row-reverse") yn.setFlexDirection(Yoga.FLEX_DIRECTION_ROW_REVERSE);
	else if (st.flexDirection === "column-reverse") yn.setFlexDirection(Yoga.FLEX_DIRECTION_COLUMN_REVERSE);
	else yn.setFlexDirection(Yoga.FLEX_DIRECTION_COLUMN);

	if (st.flexWrap === "wrap") yn.setFlexWrap(Yoga.WRAP_WRAP);
	else if (st.flexWrap === "wrap-reverse") yn.setFlexWrap(Yoga.WRAP_WRAP_REVERSE);

	if (st.flexGrow !== undefined) {
		yn.setFlexGrow(st.flexGrow);
		if (st.flexGrow > 0 && st.flexShrink === undefined) yn.setFlexShrink(1);
	}
	if (st.flexShrink !== undefined) yn.setFlexShrink(st.flexShrink);
	if (st.flexBasis !== undefined) yn.setFlexBasis(st.flexBasis as number);

	if (st.justifyContent === "center") yn.setJustifyContent(Yoga.JUSTIFY_CENTER);
	else if (st.justifyContent === "flex-end") yn.setJustifyContent(Yoga.JUSTIFY_FLEX_END);
	else if (st.justifyContent === "space-between") yn.setJustifyContent(Yoga.JUSTIFY_SPACE_BETWEEN);
	else if (st.justifyContent === "space-around") yn.setJustifyContent(Yoga.JUSTIFY_SPACE_AROUND);
	else if (st.justifyContent === "space-evenly") yn.setJustifyContent(Yoga.JUSTIFY_SPACE_EVENLY);

	if (st.alignItems === "flex-start") yn.setAlignItems(Yoga.ALIGN_FLEX_START);
	else if (st.alignItems === "center") yn.setAlignItems(Yoga.ALIGN_CENTER);
	else if (st.alignItems === "flex-end") yn.setAlignItems(Yoga.ALIGN_FLEX_END);
	else if (st.alignItems === "stretch") yn.setAlignItems(Yoga.ALIGN_STRETCH);

	if (st.alignSelf === "flex-start") yn.setAlignSelf(Yoga.ALIGN_FLEX_START);
	else if (st.alignSelf === "center") yn.setAlignSelf(Yoga.ALIGN_CENTER);
	else if (st.alignSelf === "flex-end") yn.setAlignSelf(Yoga.ALIGN_FLEX_END);
	else if (st.alignSelf === "stretch") yn.setAlignSelf(Yoga.ALIGN_STRETCH);

	if (st.position === "absolute") yn.setPositionType(Yoga.POSITION_TYPE_ABSOLUTE);
	if (st.top !== undefined) yn.setPosition(Yoga.EDGE_TOP, st.top as number);
	if (st.right !== undefined) yn.setPosition(Yoga.EDGE_RIGHT, st.right as number);
	if (st.bottom !== undefined) yn.setPosition(Yoga.EDGE_BOTTOM, st.bottom as number);
	if (st.left !== undefined) yn.setPosition(Yoga.EDGE_LEFT, st.left as number);

	if (st.width !== undefined) yn.setWidth(st.width as number);
	if (st.height !== undefined) yn.setHeight(st.height as number);
	if (st.minWidth !== undefined) yn.setMinWidth(st.minWidth as number);
	if (st.minHeight !== undefined) yn.setMinHeight(st.minHeight as number);
	if (st.maxWidth !== undefined) yn.setMaxWidth(st.maxWidth as number);
	if (st.maxHeight !== undefined) yn.setMaxHeight(st.maxHeight as number);

	if (st.gap !== undefined) yn.setGap(Yoga.GUTTER_ALL, st.gap);
	if (st.rowGap !== undefined) yn.setGap(Yoga.GUTTER_ROW, st.rowGap);
	if (st.columnGap !== undefined) yn.setGap(Yoga.GUTTER_COLUMN, st.columnGap);

	if (st.paddingTop !== undefined) yn.setPadding(Yoga.EDGE_TOP, st.paddingTop);
	if (st.paddingRight !== undefined) yn.setPadding(Yoga.EDGE_RIGHT, st.paddingRight);
	if (st.paddingBottom !== undefined) yn.setPadding(Yoga.EDGE_BOTTOM, st.paddingBottom);
	if (st.paddingLeft !== undefined) yn.setPadding(Yoga.EDGE_LEFT, st.paddingLeft);

	if (st.marginTop !== undefined) yn.setMargin(Yoga.EDGE_TOP, st.marginTop);
	if (st.marginRight !== undefined) yn.setMargin(Yoga.EDGE_RIGHT, st.marginRight);
	if (st.marginBottom !== undefined) yn.setMargin(Yoga.EDGE_BOTTOM, st.marginBottom);
	if (st.marginLeft !== undefined) yn.setMargin(Yoga.EDGE_LEFT, st.marginLeft);

	if (st.borderStyle && st.borderStyle !== "none") {
		if (st.borderTop !== false) yn.setBorder(Yoga.EDGE_TOP, 1);
		if (st.borderRight !== false) yn.setBorder(Yoga.EDGE_RIGHT, 1);
		if (st.borderBottom !== false) yn.setBorder(Yoga.EDGE_BOTTOM, 1);
		if (st.borderLeft !== false) yn.setBorder(Yoga.EDGE_LEFT, 1);
	}
};

const wrapLines = (text: string, maxW: number): string[] => wrapText(text, maxW);

const attachTextMeasure = (yn: YogaNode, text: string): void => {
	yn.setMeasureFunc((width, widthMode) => {
		const rawLines = text.split("\n");
		const naturalW = Math.max(1, ...rawLines.map((l) => visibleWidth(l)));
		const availW =
			widthMode === Yoga.MEASURE_MODE_UNDEFINED || !Number.isFinite(width)
				? naturalW
				: widthMode === Yoga.MEASURE_MODE_EXACTLY
					? Math.max(1, Math.floor(width))
					: Math.max(1, Math.min(naturalW, Math.floor(width)));
		const wrapped = wrapLines(text, availW);
		const measuredW = Math.max(1, ...wrapped.map((l) => visibleWidth(l)));
		return {
			width: widthMode === Yoga.MEASURE_MODE_EXACTLY ? availW : Math.min(availW, measuredW),
			height: Math.max(1, wrapped.length),
		};
	});
};

export const renderCompiledToLines = (
	compiled: CompiledJsx,
	scope: Scope,
	setters: Setters,
	maxWidth: number,
	theme?: ThemeInput,
	focusedControlId?: string,
): RenderResult => {
	const palette = getThemePalette(theme);
	const controls: InteractiveControl[] = [];
	const rootChild = compiled.root.children.find((c): c is ElementNode => c.type === "element");
	const wantsFull =
		rootChild?.props.width?.kind === "lit" && rootChild.props.width.value === "100%" ||
		rootChild?.props.fullWidth !== undefined;
	const defaultCap = wantsFull ? maxWidth : Math.min(maxWidth, 80);
	const rootWidth = Math.max(20, Math.floor(defaultCap));

	const buildBox = (node: ElementNode, inheritedFg?: string, inheritedBg?: string): LayoutBox => {
		const tag = node.tag;
		const evalProps = evalNodeProps(node, scope);
		const yn = Yoga.Node.create();

		// Tag-specific semantic defaults
		let defaults: Partial<ResolvedStyle> = {};
		if (tag === "Row" || tag === "HStack") defaults = { flexDirection: "row", gap: 1 };
		else if (tag === "Stack" || tag === "Col" || tag === "VStack" || tag === "Fragment") defaults = { flexDirection: "column" };
		if (tag === "Card") {
			defaults = {
				flexDirection: "column",
				borderStyle: "round",
				borderColor: palette.border,
				backgroundColor: palette.surface,
				paddingLeft: 2,
				paddingRight: 2,
			};
		}
		else if (tag === "h1" || tag === "h2" || tag === "h3" || tag === "Heading") defaults = { bold: true, color: palette.text };
		else if (tag === "b" || tag === "strong") defaults = { bold: true };
		else if (tag === "em" || tag === "i") defaults = { italic: true };
		else if (tag === "code") defaults = { color: palette.teal };
		else if (tag === "Spacer") defaults = { flexGrow: 1 };

		const style = resolveNodeStyle(evalProps, palette, defaults);
		const fg = style.color ?? inheritedFg ?? palette.text;
		const bg = style.backgroundColor ?? inheritedBg;

		// Leaf & specialized primitives
		if (tag === "Text" || tag === "span" || tag === "p" || tag === "h1" || tag === "h2" || tag === "h3" || tag === "Heading" || tag === "b" || tag === "strong" || tag === "em" || tag === "code") {
			const text = collectInlineText(node.children, scope);
			applyYogaStyle(yn, { flexShrink: 1, ...style });
			attachTextMeasure(yn, text);
			return { kind: "text", ast: node, style: { ...style, color: fg, backgroundColor: bg }, evalProps, yoga: yn, children: [], text };
		}

		if (tag === "Badge") {
			const rawLabel = collectInlineText(node.children, scope) || String(evalProps.label ?? "");
			const label = `● ${rawLabel}`;
			const badgeColor = style.color ?? palette.accent;
			applyYogaStyle(yn, { ...style, flexShrink: 0 });
			yn.setWidth(visibleWidth(label));
			yn.setHeight(1);
			return {
				kind: "text",
				ast: node,
				style: { ...style, color: badgeColor, backgroundColor: style.backgroundColor ?? bg, bold: true },
				evalProps,
				yoga: yn,
				children: [],
				text: label,
			};
		}

		if (tag === "BigText" || tag === "Metric") {
			// Tasteful terminal KPI: crisp bold high-contrast text (never clunky Atari block art!)
			const text = collectInlineText(node.children, scope) || String(evalProps.value ?? evalProps.text ?? "");
			const label = typeof evalProps.label === "string" ? evalProps.label : "";
			const sub = typeof evalProps.sub === "string" ? evalProps.sub : "";
			const lines: string[] = [];
			if (label) lines.push(label);
			lines.push(text);
			if (sub) lines.push(sub);
			const w = Math.max(1, ...lines.map((l) => visibleWidth(l)));
			applyYogaStyle(yn, style);
			yn.setWidth(w);
			yn.setHeight(lines.length);
			return {
				kind: "bigtext",
				ast: node,
				style: { ...style, color: style.color ?? palette.text, backgroundColor: bg },
				evalProps: { ...evalProps, _hasLabel: Boolean(label), _hasSub: Boolean(sub) },
				yoga: yn,
				children: [],
				lines,
			};
		}

		if (tag === "Canvas" || tag === "PixelCanvas") {
			const w = Math.max(4, Math.min(rootWidth - 2, Number(evalProps.width) || 44));
			const h = Math.max(2, Math.min(40, Number(evalProps.height) || 10));
			applyYogaStyle(yn, style);
			yn.setWidth(w);
			yn.setHeight(h);
			return {
				kind: tag === "Canvas" ? "canvas" : "pixelcanvas",
				ast: node,
				style: { ...style, color: fg, backgroundColor: bg },
				evalProps,
				yoga: yn,
				children: [],
			};
		}

		if (tag === "Sparkline") {
			const raw = Array.isArray(evalProps.data) ? evalProps.data : [];
			const nums = raw.map((v) => Number(typeof v === "object" && v !== null ? (v as Record<string, unknown>).value : v)).filter(Number.isFinite);
			const s = renderSparklineString(nums);
			applyYogaStyle(yn, style);
			yn.setWidth(Math.max(1, visibleWidth(s)));
			yn.setHeight(1);
			return { kind: "sparkline", ast: node, style: { ...style, color: style.color ?? palette.accent, backgroundColor: bg }, evalProps, yoga: yn, children: [], text: s };
		}

		if (tag === "Divider" || tag === "hr") {
			const title = typeof evalProps.title === "string" ? evalProps.title : undefined;
			applyYogaStyle(yn, { ...style, width: style.width ?? "100%" });
			yn.setHeight(1);
			return { kind: "divider", ast: node, style: { ...style, color: style.color ?? palette.border, backgroundColor: bg }, evalProps, yoga: yn, children: [], title };
		}

		if (tag === "Progress") {
			const label = typeof evalProps.label === "string" ? evalProps.label : "";
			applyYogaStyle(yn, { ...style, width: style.width ?? "100%" });
			yn.setHeight(label ? 2 : 1);
			return { kind: "progress", ast: node, style: { ...style, color: style.color ?? palette.accent, backgroundColor: bg }, evalProps, yoga: yn, children: [] };
		}

		if (tag === "BarChart") {
			const raw = Array.isArray(evalProps.data) ? evalProps.data : [];
			applyYogaStyle(yn, { ...style, width: style.width ?? "100%" });
			yn.setHeight(Math.max(1, raw.length));
			return { kind: "barchart", ast: node, style: { ...style, color: fg, backgroundColor: bg }, evalProps, yoga: yn, children: [] };
		}

		if (tag === "LineChart") {
			const h = Math.max(6, Math.min(24, Number(evalProps.height) || 11));
			applyYogaStyle(yn, { ...style, width: style.width ?? "100%" });
			yn.setHeight(h);
			return { kind: "linechart", ast: node, style: { ...style, color: fg, backgroundColor: bg }, evalProps, yoga: yn, children: [] };
		}

		if (tag === "Plot") {
			const childMarks = node.children.filter((c): c is ElementNode => c.type === "element");
			const hasFx = typeof evalProps.fx === "string";
			const hasFy = typeof evalProps.fy === "string";
			const hasCatY = childMarks.some((m) => m.tag === "BarX" || m.tag === "BoxX" || m.tag === "Cell" || m.tag === "RectX");

			const xObj = evalProps.x && typeof evalProps.x === "object" ? (evalProps.x as Record<string, unknown>) : {};
			const yObj = evalProps.y && typeof evalProps.y === "object" ? (evalProps.y as Record<string, unknown>) : {};
			const cObj = evalProps.color && typeof evalProps.color === "object" ? (evalProps.color as Record<string, unknown>) : {};

			const showXAxis = xObj.axis !== null && xObj.axis !== false && xObj.axis !== "none";
			const hasTitle = Boolean(evalProps.title || evalProps.subtitle);
			const hasYLabel = typeof yObj.label === "string" || typeof evalProps.yLabel === "string";
			const hasXLabel = showXAxis && (typeof xObj.label === "string" || typeof evalProps.xLabel === "string");
			const legendExplicitlyOff = evalProps.legend === false || cObj.legend === false;
			const hasColorChannel =
				!legendExplicitlyOff &&
				(cObj.legend === true ||
					childMarks.some((m) => {
						const mp = evalNodeProps(m, scope);
						if (typeof mp.name === "string") return true;
						const c = mp.fill ?? mp.stroke ?? mp.color;
						return typeof c === "string" && !resolveColor(c, palette);
					}));

			const isContinuousColor =
				!legendExplicitlyOff &&
				(typeof cObj.scheme === "string" ||
					cObj.type === "linear" ||
					cObj.type === "diverging" ||
					cObj.type === "sequential" ||
					childMarks.some((m) => m.tag === "Cell"));

			const chromeRows =
				(hasTitle ? 1 : 0) +
				(hasColorChannel ? (isContinuousColor ? 2 : 1) : 0) +
				(hasYLabel ? 1 : 0) +
				(hasFx ? 1 : 0) +
				(showXAxis ? (childMarks.some((m) => m.tag === "Cell") ? 1 : 2) : 0) +
				(hasXLabel ? 1 : 0);

			let uniqY = 0;
			if (hasCatY) {
				const set = new Set<string>();
				for (const m of childMarks) {
					if (m.tag !== "BarX" && m.tag !== "BoxX" && m.tag !== "Cell" && m.tag !== "RectX") continue;
					const mp = evalNodeProps(m, scope);
					const rows = Array.isArray(mp.data) ? mp.data : Array.isArray(evalProps.data) ? evalProps.data : [];
					const yField = typeof mp.y === "string" ? mp.y : "y";
					for (const r of rows) {
						if (r && typeof r === "object" && (r as Record<string, unknown>)[yField] !== undefined) {
							set.add(String((r as Record<string, unknown>)[yField]));
						}
					}
				}
				uniqY = set.size;
			}

			const minPlotRows = hasFy ? 8 : hasCatY ? Math.max(3, uniqY) : 4;
			const minHeight = Math.min(40, chromeRows + minPlotRows);
			const autoH = hasFy ? Math.max(16, minHeight) : hasCatY ? Math.max(minHeight, chromeRows + uniqY) : Math.max(12, minHeight);
			const requestedH = evalProps.height !== undefined ? Number(evalProps.height) : autoH;
			const h = Math.max(minHeight, Math.min(40, Number.isFinite(requestedH) ? requestedH : autoH));

			applyYogaStyle(yn, { ...style, width: style.width ?? "100%" });
			yn.setHeight(h);
			return { kind: "plot", ast: node, style: { ...style, color: fg, backgroundColor: bg }, evalProps, yoga: yn, children: [] };
		}

		if (tag === "Timeline") {
			const lanes = Array.isArray(evalProps.lanes) ? evalProps.lanes : [];
			applyYogaStyle(yn, { ...style, width: style.width ?? "100%" });
			yn.setHeight(Math.max(2, lanes.length + 1));
			return { kind: "timeline", ast: node, style: { ...style, color: fg, backgroundColor: bg }, evalProps, yoga: yn, children: [] };
		}

		if (tag === "Flow") {
			const steps = Array.isArray(evalProps.steps) ? evalProps.steps : [];
			const hasSub = steps.some((s) => Boolean(s && typeof s === "object" && (s as Record<string, unknown>).sub));
			applyYogaStyle(yn, { ...style, width: style.width ?? "100%" });
			yn.setHeight(hasSub ? 4 : 3);
			return { kind: "flow", ast: node, style: { ...style, color: fg, backgroundColor: bg }, evalProps, yoga: yn, children: [] };
		}

		if (tag === "Tree") {
			const nodes = Array.isArray(evalProps.nodes) ? (evalProps.nodes as TreeNodeItem[]) : [];
			const flatCount = flattenTreeLines(nodes).length;
			applyYogaStyle(yn, { ...style, width: style.width ?? "100%" });
			yn.setHeight(Math.max(1, flatCount));
			return { kind: "tree", ast: node, style: { ...style, color: fg, backgroundColor: bg }, evalProps, yoga: yn, children: [] };
		}

		if (tag === "Heatmap") {
			const rows = Array.isArray(evalProps.rows) ? evalProps.rows : [];
			applyYogaStyle(yn, { ...style, width: style.width ?? "100%" });
			yn.setHeight(Math.max(3, rows.length + 2));
			return { kind: "heatmap", ast: node, style: { ...style, color: fg, backgroundColor: bg }, evalProps, yoga: yn, children: [] };
		}

		if (tag === "Table" || tag === "table") {
			const rows: Array<{ header: boolean; cells: string[] }> = [];
			for (const ch of node.children) {
				if (ch.type !== "element") continue;
				if (ch.tag === "Tr" || ch.tag === "tr") {
					const cells: string[] = [];
					let header = false;
					for (const c of ch.children) {
						if (c.type === "element" && (c.tag === "Th" || c.tag === "th" || c.tag === "Td" || c.tag === "td")) {
							if (c.tag === "Th" || c.tag === "th") header = true;
							cells.push(collectInlineText(c.children, scope));
						}
					}
					if (cells.length > 0) rows.push({ header, cells });
				}
			}
			applyYogaStyle(yn, { ...style, width: style.width ?? "100%" });
			const hasHeaderSep = rows.some((r) => r.header);
			yn.setHeight(Math.max(1, rows.length + (hasHeaderSep ? 1 : 0)));
			return { kind: "table", ast: node, style: { ...style, color: fg, backgroundColor: bg }, evalProps, yoga: yn, children: [], tableRows: rows };
		}

		if (tag === "Button" || tag === "button") {
			const label = collectInlineText(node.children, scope) || String(evalProps.label ?? "Button");
			const onClick = typeof evalProps.onClick === "string" ? evalProps.onClick : "";
			const focused = focusedControlId === node.id;
			controls.push({
				id: node.id,
				kind: "button",
				label,
				activate: () => {
					if (onClick) runHandler(onClick, undefined, scope, setters);
				},
			});
			const txt = focused ? `▸ [ ${label} ]` : `[ ${label} ]`;
			applyYogaStyle(yn, { ...style, flexShrink: 0 });
			yn.setWidth(visibleWidth(txt));
			yn.setHeight(1);
			return { kind: "button", ast: node, style: { ...style, color: style.color ?? palette.accent, backgroundColor: bg }, evalProps, yoga: yn, children: [], text: txt, focused };
		}

		if (tag === "Slider") {
			const label = String(evalProps.label ?? "");
			const min = Number(evalProps.min ?? 0);
			const max = Number(evalProps.max ?? 100);
			const step = Number(evalProps.step ?? 1) || 1;
			const val = Number(evalProps.value ?? min);
			const onChange = typeof evalProps.onChange === "string" ? evalProps.onChange : "";
			const focused = focusedControlId === node.id;
			controls.push({
				id: node.id,
				kind: "slider",
				label: label || "Slider",
				activate: () => {
					if (onChange) runHandler(onChange, Math.min(max, val + step), scope, setters);
				},
				adjust: (delta) => {
					if (!onChange) return;
					const next = Math.max(min, Math.min(max, val + delta * step));
					runHandler(onChange, Math.round(next * 1000) / 1000, scope, setters);
				},
			});
			applyYogaStyle(yn, { ...style, width: style.width ?? "100%" });
			yn.setHeight(label ? 2 : 1);
			return { kind: "slider", ast: node, style: { ...style, color: style.color ?? palette.accent, backgroundColor: bg }, evalProps, yoga: yn, children: [], focused };
		}

		if (tag === "Checkbox" || tag === "Switch") {
			const checked = Boolean(evalProps.checked);
			const label = String(evalProps.label ?? "") || collectInlineText(node.children, scope);
			const onChange = typeof evalProps.onChange === "string" ? evalProps.onChange : "";
			const focused = focusedControlId === node.id;
			controls.push({
				id: node.id,
				kind: tag === "Checkbox" ? "checkbox" : "switch",
				label: label || tag,
				activate: () => {
					if (onChange) runHandler(onChange, !checked, scope, setters);
				},
			});
			const glyph = tag === "Checkbox" ? (checked ? "[✓]" : "[ ]") : checked ? "(●─)" : "(─○)";
			const txt = `${focused ? "▸ " : ""}${glyph} ${label}`;
			applyYogaStyle(yn, style);
			attachTextMeasure(yn, txt);
			return { kind: tag === "Checkbox" ? "checkbox" : "switch", ast: node, style: { ...style, color: checked ? palette.success : fg, backgroundColor: bg }, evalProps, yoga: yn, children: [], text: txt, focused };
		}

		if (tag === "Tabs") {
			const tabs = node.children.filter((c): c is ElementNode => c.type === "element" && c.tag === "Tab");
			const tabItems = tabs.map((tab, idx) => {
				const tp = evalNodeProps(tab, scope);
				const value = String(tp.value ?? idx);
				const label = String(tp.label ?? value);
				return { value, label, node: tab };
			});
			const activeVal = String(evalProps.value ?? tabItems[0]?.value ?? "");
			const onChange = typeof evalProps.onChange === "string" ? evalProps.onChange : "";
			const focused = focusedControlId === node.id;
			const activeIdx = Math.max(0, tabItems.findIndex((t) => t.value === activeVal));

			if (tabItems.length > 0) {
				controls.push({
					id: node.id,
					kind: "tabs",
					label: "Tabs",
					activate: () => {
						if (!onChange) return;
						const next = tabItems[(activeIdx + 1) % tabItems.length]!;
						runHandler(onChange, next.value, scope, setters);
					},
					adjust: (delta) => {
						if (!onChange) return;
						const next = tabItems[(activeIdx + delta + tabItems.length) % tabItems.length]!;
						runHandler(onChange, next.value, scope, setters);
					},
				});
			}

			applyYogaStyle(yn, { ...style, flexDirection: "column", gap: 1 });
			// Child 0: clean 2-row tab header (labels + subtle underline indicator)
			const barYn = Yoga.Node.create();
			barYn.setHeight(2);
			yn.insertChild(barYn, 0);

			const children: LayoutBox[] = [
				{ kind: "tabs", ast: node, style: { ...style, color: fg, backgroundColor: bg }, evalProps, yoga: barYn, children: [], tabItems, activeTabValue: activeVal, focused },
			];

			const activeTab = tabItems[activeIdx]?.node;
			if (activeTab) {
				const panel = buildBox(activeTab, fg, bg);
				yn.insertChild(panel.yoga, 1);
				children.push(panel);
			}
			return { kind: "container", ast: node, style: { ...style, color: fg, backgroundColor: bg }, evalProps, yoga: yn, children };
		}

		if (tag === "Newline" || tag === "br") {
			const count = Math.max(1, Math.min(10, Number(evalProps.count) || 1));
			yn.setHeight(count);
			return { kind: "container", ast: node, style, evalProps, yoga: yn, children: [] };
		}

		if (tag === "Spacer") {
			applyYogaStyle(yn, style);
			return { kind: "container", ast: node, style, evalProps, yoga: yn, children: [] };
		}

		// Container node (<Box>, <div>, <Card>, <Row>, <Stack>, <li>, <Tab>, <Fragment>, etc.)
		applyYogaStyle(yn, style);
		const children: LayoutBox[] = [];

		// Coalesce adjacent bare text/expr children into synthetic text nodes so `<Box>Hello {name}</Box>` works!
		let inlineBuf = "";
		const flushInline = () => {
			const cleaned = inlineBuf.replace(/[ \t]+/g, " ").trim();
			inlineBuf = "";
			if (!cleaned) return;
			const textAst: ElementNode = { type: "element", tag: "Text", id: `${node.id}/$t${children.length}`, props: {}, children: [] };
			const tYn = Yoga.Node.create();
			const prefix = tag === "li" ? "• " : "";
			attachTextMeasure(tYn, prefix + cleaned);
			yn.insertChild(tYn, children.length);
			children.push({
				kind: "text",
				ast: textAst,
				style: { color: fg, backgroundColor: bg, bold: style.bold, dim: style.dim, italic: style.italic },
				evalProps: {},
				yoga: tYn,
				children: [],
				text: prefix + cleaned,
			});
		};

		for (const ch of node.children) {
			if (ch.type === "text") {
				inlineBuf += ch.value;
			} else if (ch.type === "expr") {
				inlineBuf += formatExprVal(evalExpr(ch.expr, scope));
			} else {
				flushInline();
				const childBox = buildBox(ch, fg, bg);
				yn.insertChild(childBox.yoga, children.length);
				children.push(childBox);
			}
		}
		flushInline();

		const title = typeof evalProps.title === "string" ? evalProps.title : undefined;
		return { kind: "container", ast: node, style: { ...style, color: fg, backgroundColor: bg }, evalProps, yoga: yn, children, title };
	};

	const rootBox = buildBox(compiled.root);
	try {
		rootBox.yoga.setWidth(rootWidth);
		rootBox.yoga.calculateLayout(rootWidth, undefined, Yoga.DIRECTION_LTR);

		const layout = rootBox.yoga.getComputedLayout();
		const totalW = Math.max(1, Math.min(rootWidth, Math.ceil(layout.width || rootWidth)));
		const totalH = Math.max(1, Math.min(200, Math.ceil(layout.height || 1)));
		const buf = new CellBuffer(totalW, totalH);

		const paint = (box: LayoutBox, parentX: number, parentY: number): void => {
			const cl = box.yoga.getComputedLayout();
			const x = Math.round(parentX + cl.left);
			const y = Math.round(parentY + cl.top);
			const w = Math.max(0, Math.round(cl.width));
			const h = Math.max(0, Math.round(cl.height));
			if (w <= 0 || h <= 0) return;

			const st = box.style;
			if (st.backgroundColor) {
				buf.fillRect(x, y, w, h, st.backgroundColor);
			}

			if (st.borderStyle && st.borderStyle !== "none") {
				buf.drawBorder(
					x,
					y,
					w,
					h,
					st.borderStyle,
					st.borderColor ?? palette.border,
					st.backgroundColor,
					{ top: st.borderTop, right: st.borderRight, bottom: st.borderBottom, left: st.borderLeft },
					box.title,
					palette.text,
				);
			}

			const cellStyle: CellStyle = {
				fg: st.color ?? palette.text,
				bg: st.backgroundColor,
				bold: st.bold,
				dim: st.dim,
				italic: st.italic,
				underline: st.underline,
				strikethrough: st.strikethrough,
			};

			switch (box.kind) {
				case "text":
				case "sparkline": {
					const wrapped = wrapLines(box.text ?? "", w);
					for (let i = 0; i < Math.min(h, wrapped.length); i++) {
						const line = wrapped[i]!;
						const lw = visibleWidth(line);
						const dx =
							st.textAlign === "center"
								? Math.max(0, Math.floor((w - lw) / 2))
								: st.textAlign === "right"
									? Math.max(0, w - lw)
									: 0;
						buf.drawText(x + dx, y + i, w - dx, line, cellStyle);
					}
					break;
				}

				case "bigtext": {
					const lines = box.lines ?? [];
					const hasLabel = Boolean(box.evalProps._hasLabel);
					const hasSub = Boolean(box.evalProps._hasSub);
					for (let i = 0; i < Math.min(h, lines.length); i++) {
						const isLabel = hasLabel && i === 0;
						const isSub = hasSub && i === lines.length - 1;
						const lineStyle: CellStyle = isLabel || isSub
							? { fg: palette.muted, bg: st.backgroundColor }
							: { fg: st.color ?? palette.text, bg: st.backgroundColor, bold: true };
						buf.drawText(x, y + i, w, lines[i]!, lineStyle);
					}
					break;
				}

				case "divider": {
					const ch = "─";
					if (box.title && w > visibleWidth(box.title) + 4) {
						const label = ` ${box.title} `;
						const lw = visibleWidth(label);
						const leftLen = Math.max(1, Math.floor((w - lw) / 2));
						const rightLen = Math.max(1, w - lw - leftLen);
						buf.drawText(x, y, w, ch.repeat(leftLen) + label + ch.repeat(rightLen), cellStyle);
					} else {
						buf.drawText(x, y, w, ch.repeat(w), cellStyle);
					}
					break;
				}

				case "progress": {
					const val = Number(box.evalProps.value ?? 0);
					const max = Math.max(1e-6, Number(box.evalProps.max ?? 100));
					const pct = Math.max(0, Math.min(1, val / max));
					const label = typeof box.evalProps.label === "string" ? box.evalProps.label : "";
					let barY = y;
					if (label) {
						const pctText = `${Math.round(pct * 100)}%`;
						buf.drawText(x, y, w - pctText.length - 1, label, { fg: palette.muted, bg: st.backgroundColor });
						buf.drawText(x + Math.max(0, w - pctText.length), y, pctText.length, pctText, { fg: palette.text, bg: st.backgroundColor, bold: true });
						barY = y + 1;
					}
					const bar = renderSmoothBar(pct, w);
					const barLen = visibleWidth(bar);
					const rest = Math.max(0, w - barLen);
					buf.drawText(x, barY, barLen, bar, { fg: st.color ?? palette.accent, bg: st.backgroundColor });
					if (rest > 0) {
						buf.drawText(x + barLen, barY, rest, "─".repeat(rest), { fg: palette.border, bg: st.backgroundColor });
					}
					break;
				}

				case "barchart": {
					const raw = Array.isArray(box.evalProps.data) ? box.evalProps.data : [];
					const unit = typeof box.evalProps.unit === "string" ? box.evalProps.unit : "";
					const items = raw.map((d) => (d && typeof d === "object" ? (d as Record<string, unknown>) : {}));
					const maxVal = Math.max(1e-6, ...items.map((d) => Math.abs(Number(d.value ?? 0))));
					const labelW = Math.min(Math.floor(w * 0.35), Math.max(6, ...items.map((d) => visibleWidth(String(d.label ?? "")))));
					const valW = Math.max(4, ...items.map((d) => visibleWidth(`${formatExprVal(d.value)}${unit}`)));
					const barW = Math.max(4, w - labelW - valW - 3);
					const tones = [palette.accent, palette.blue, palette.teal, palette.muted, palette.success];

					for (let i = 0; i < Math.min(h, items.length); i++) {
						const item = items[i]!;
						const v = Number(item.value ?? 0);
						const frac = Math.abs(v) / maxVal;
						const bar = renderSmoothBar(frac, barW) || "▏";
						const barLen = visibleWidth(bar);
						const color = resolveColor(item.color ?? item.tone, palette) ?? tones[i % tones.length]!;
						buf.drawText(x, y + i, labelW, String(item.label ?? ""), { fg: palette.muted, bg: st.backgroundColor });
						buf.drawText(x + labelW + 2, y + i, barLen, bar, { fg: color, bg: st.backgroundColor });
						const vs = `${formatExprVal(v)}${unit}`;
						buf.drawText(x + labelW + 3 + barW, y + i, valW, vs, { fg: palette.text, bg: st.backgroundColor, bold: true });
					}
					break;
				}

				case "linechart": {
					const rawSeries = Array.isArray(box.evalProps.series)
						? box.evalProps.series
						: Array.isArray(box.evalProps.data)
							? [{ name: typeof box.evalProps.label === "string" ? box.evalProps.label : undefined, values: box.evalProps.data, color: box.evalProps.color }]
							: [];
					const series = rawSeries
						.filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
						.map((s) => ({
							name: typeof s.name === "string" ? s.name : undefined,
							values: Array.isArray(s.values) ? s.values.map(Number).filter(Number.isFinite) : [],
							color: resolveColor(s.color ?? s.tone, palette),
						}));
					const xLabels = Array.isArray(box.evalProps.xLabels) ? box.evalProps.xLabels.map(String) : undefined;
					const rawRef = box.evalProps.refLine as Record<string, unknown> | undefined;
					const refLine =
						rawRef && typeof rawRef === "object" && Number.isFinite(Number(rawRef.value))
							? {
									value: Number(rawRef.value),
									label: typeof rawRef.label === "string" ? rawRef.label : undefined,
									color: resolveColor(rawRef.color ?? rawRef.tone, palette),
								}
							: undefined;

					paintLineChart(buf, x, y, {
						width: w,
						height: h,
						series,
						xLabels,
						yMin: box.evalProps.yMin !== undefined ? Number(box.evalProps.yMin) : undefined,
						yMax: box.evalProps.yMax !== undefined ? Number(box.evalProps.yMax) : undefined,
						prefix: typeof box.evalProps.prefix === "string" ? box.evalProps.prefix : "",
						unit: typeof box.evalProps.unit === "string" ? box.evalProps.unit : "",
						refLine,
						highlightIndex: box.evalProps.highlightIndex !== undefined ? Number(box.evalProps.highlightIndex) : undefined,
						mode: box.evalProps.mode === "braille" ? "braille" : "smooth",
						palette,
						bg: st.backgroundColor,
					});
					break;
				}

				case "plot": {
					const marks: PlotMarkInput[] = [];
					for (const ch of box.ast.children) {
						if (ch.type !== "element") continue;
						const mp = evalNodeProps(ch, scope);
						const txt = ch.tag === "TextMark" ? collectInlineText(ch.children, scope) : undefined;
						marks.push({ tag: ch.tag, props: mp, text: txt });
					}
					paintPlot(buf, x, y, {
						width: w,
						height: h,
						props: box.evalProps,
						marks,
						palette,
						bg: st.backgroundColor,
					});
					break;
				}

				case "timeline": {
					const rawLanes = Array.isArray(box.evalProps.lanes) ? box.evalProps.lanes : [];
					const lanes = rawLanes
						.filter((l): l is Record<string, unknown> => Boolean(l && typeof l === "object"))
						.map((l) => ({
							label: String(l.label ?? ""),
							start: Number(l.start ?? 0),
							end: Number(l.end ?? 0),
							color: resolveColor(l.color ?? l.tone, palette),
							note: typeof l.note === "string" ? l.note : undefined,
						}));
					paintTimeline(buf, x, y, w, lanes, {
						max: box.evalProps.max !== undefined ? Number(box.evalProps.max) : undefined,
						unit: typeof box.evalProps.unit === "string" ? box.evalProps.unit : "",
						palette,
						bg: st.backgroundColor,
					});
					break;
				}

				case "flow": {
					const rawSteps = Array.isArray(box.evalProps.steps) ? box.evalProps.steps : [];
					const steps = rawSteps
						.filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
						.map((s) => ({
							title: String(s.title ?? s.label ?? ""),
							sub: typeof s.sub === "string" ? s.sub : undefined,
							color: resolveColor(s.color ?? s.tone, palette),
						}));
					paintFlow(buf, x, y, w, steps, palette, st.backgroundColor);
					break;
				}

				case "tree": {
					const normalize = (raw: unknown): TreeNodeItem[] =>
						Array.isArray(raw)
							? raw
									.filter((n): n is Record<string, unknown> => Boolean(n && typeof n === "object"))
									.map((n) => ({
										label: String(n.label ?? n.name ?? ""),
										note: typeof n.note === "string" ? n.note : undefined,
										color: resolveColor(n.color ?? n.tone, palette),
										children: n.children ? normalize(n.children) : undefined,
									}))
							: [];
					paintTree(buf, x, y, w, normalize(box.evalProps.nodes), palette, st.backgroundColor);
					break;
				}

				case "heatmap": {
					const rows = Array.isArray(box.evalProps.rows) ? box.evalProps.rows.map(String) : [];
					const cols = Array.isArray(box.evalProps.cols) ? box.evalProps.cols.map(String) : [];
					const values = Array.isArray(box.evalProps.values)
						? box.evalProps.values.map((r) => (Array.isArray(r) ? r.map(Number) : []))
						: [];
					paintHeatmap(buf, x, y, w, {
						rows,
						cols,
						values,
						color: resolveColor(box.evalProps.color ?? box.evalProps.tone, palette),
						unit: typeof box.evalProps.unit === "string" ? box.evalProps.unit : "",
						palette,
						bg: st.backgroundColor,
					});
					break;
				}

				case "table": {
					const rows = box.tableRows ?? [];
					if (rows.length === 0) break;
					const colCount = Math.max(1, ...rows.map((r) => r.cells.length));
					const gapW = 2;
					const avail = Math.max(colCount * 3, w - (colCount - 1) * gapW);

					// Content-proportional column sizing (short numeric cols stay tight; wide text cols get the room!)
					const natural = Array.from({ length: colCount }, (_, c) =>
						Math.max(3, ...rows.map((r) => visibleWidth(r.cells[c] ?? ""))),
					);
					const totalNat = natural.reduce((a, b) => a + b, 0);
					let colWidths: number[] = [...natural];
					if (totalNat > avail) {
						// Trim overflow from the widest column(s) first so short ID/numeric columns never get chopped!
						let excess = totalNat - avail;
						while (excess > 0) {
							let widestIdx = 0;
							for (let c = 1; c < colCount; c++) {
								if (colWidths[c]! > colWidths[widestIdx]!) widestIdx = c;
							}
							if (colWidths[widestIdx]! <= 4) break;
							colWidths[widestIdx]!--;
							excess--;
						}
					}

					// Auto right-align columns whose body cells are numeric / currency / percentage / rate (ignoring dashes)
					const isNumericCol = Array.from({ length: colCount }, (_, c) => {
						const body = rows
							.filter((r) => !r.header)
							.map((r) => (r.cells[c] ?? "").trim())
							.filter((v) => v && v !== "—" && v !== "-" && v !== "n/a");
						return body.length > 0 && body.every((v) => /^[+-]?[$~]?[\d,.]+([kmbg]|\/wk|\/mo|\/d|\/s|%|m|s|ms|×)*$/i.test(v));
					});

					let rowY = y;
					for (const r of rows) {
						if (rowY >= y + h) break;
						let cx = x;
						for (let c = 0; c < colCount; c++) {
							const cw = colWidths[c]!;
							const rawTxt = r.cells[c] ?? "";
							const txt = visibleWidth(rawTxt) > cw ? truncateToWidth(rawTxt, cw, "…") : rawTxt;
							const tw = visibleWidth(txt);
							const dx = isNumericCol[c] ? Math.max(0, cw - tw) : 0;
							buf.drawText(cx + dx, rowY, Math.max(0, cw - dx), txt, {
								fg: r.header ? palette.dim : c === 0 ? palette.text : palette.muted,
								bg: st.backgroundColor,
								bold: r.header || c === 0,
							});
							cx += cw + gapW;
						}
						rowY++;
						if (r.header && rowY < y + h) {
							buf.drawText(x, rowY, w, "─".repeat(w), { fg: palette.border, bg: st.backgroundColor });
							rowY++;
						}
					}
					break;
				}

				case "button": {
					buf.drawText(x, y, w, box.text ?? "", {
						fg: box.focused ? palette.bg : st.color ?? palette.accent,
						bg: box.focused ? palette.accent : st.backgroundColor,
						bold: true,
					});
					break;
				}

				case "checkbox":
				case "switch": {
					buf.drawText(x, y, w, box.text ?? "", {
						fg: box.focused ? palette.accent : cellStyle.fg,
						bg: st.backgroundColor,
						bold: box.focused,
					});
					break;
				}

				case "slider": {
					const label = String(box.evalProps.label ?? "");
					const unit = String(box.evalProps.unit ?? "");
					const min = Number(box.evalProps.min ?? 0);
					const max = Number(box.evalProps.max ?? 100);
					const val = Number(box.evalProps.value ?? min);
					const pct = max === min ? 0 : Math.max(0, Math.min(1, (val - min) / (max - min)));
					const readout = `${formatExprVal(val)}${unit}`;
					let trackY = y;
					if (label) {
						const prefix = box.focused ? "▸ " : "";
						buf.drawText(x, y, w - readout.length - 1, `${prefix}${label}`, {
							fg: box.focused ? palette.accent : palette.muted,
							bg: st.backgroundColor,
							bold: box.focused,
						});
						buf.drawText(x + Math.max(0, w - readout.length), y, readout.length, readout, {
							fg: palette.accent,
							bg: st.backgroundColor,
							bold: true,
						});
						trackY = y + 1;
					}
					const knobPos = Math.max(0, Math.min(w - 1, Math.round(pct * (w - 1))));
					if (knobPos > 0) buf.drawText(x, trackY, knobPos, "━".repeat(knobPos), { fg: palette.accent, bg: st.backgroundColor });
					buf.drawText(x + knobPos, trackY, 1, box.focused ? "◆" : "●", { fg: palette.text, bg: st.backgroundColor, bold: true });
					if (knobPos + 1 < w) {
						buf.drawText(x + knobPos + 1, trackY, w - knobPos - 1, "─".repeat(w - knobPos - 1), { fg: palette.border, bg: st.backgroundColor });
					}
					break;
				}

				case "tabs": {
					const items = box.tabItems ?? [];
					// Clean underline rule on row y + 1
					if (h >= 2) {
						buf.drawText(x, y + 1, w, "─".repeat(w), { fg: palette.border, bg: st.backgroundColor });
					}
					let cx = x;
					if (box.focused) {
						buf.drawText(cx, y, 2, "▸ ", { fg: palette.accent, bg: st.backgroundColor, bold: true });
						cx += 2;
					}
					for (const item of items) {
						const active = item.value === box.activeTabValue;
						const label = item.label;
						const lw = visibleWidth(label);
						buf.drawText(cx, y, Math.max(0, x + w - cx), label, {
							fg: active ? palette.text : palette.dim,
							bg: st.backgroundColor,
							bold: active,
						});
						if (active && h >= 2) {
							buf.drawText(cx, y + 1, Math.max(0, x + w - cx), "━".repeat(lw), {
								fg: palette.accent,
								bg: st.backgroundColor,
							});
						}
						cx += lw + 3;
					}
					break;
				}

				case "canvas": {
					const grid = new BrailleGrid(w, h);
					const labels: Array<{ lx: number; ly: number; text: string; fg?: string; bold?: boolean }> = [];
					for (const ch of box.ast.children) {
						if (ch.type !== "element") continue;
						const cp = evalNodeProps(ch, scope);
						const col = resolveColor(cp.color ?? cp.stroke ?? cp.fill, palette) ?? palette.accent;
						if (ch.tag === "Line") {
							grid.line(Number(cp.x1 ?? 0), Number(cp.y1 ?? 0), Number(cp.x2 ?? grid.pxW - 1), Number(cp.y2 ?? 0), col);
						} else if (ch.tag === "Rect") {
							grid.rect(Number(cp.x ?? 0), Number(cp.y ?? 0), Number(cp.w ?? cp.width ?? 10), Number(cp.h ?? cp.height ?? 10), Boolean(cp.fill), col);
						} else if (ch.tag === "Circle") {
							const r = Number(cp.r ?? 6);
							grid.ellipse(Number(cp.cx ?? cp.x ?? 10), Number(cp.cy ?? cp.y ?? 10), r, r, Boolean(cp.fill), col);
						} else if (ch.tag === "Ellipse") {
							grid.ellipse(Number(cp.cx ?? cp.x ?? 10), Number(cp.cy ?? cp.y ?? 10), Number(cp.rx ?? 10), Number(cp.ry ?? 6), Boolean(cp.fill), col);
						} else if (ch.tag === "Arc") {
							grid.arc(Number(cp.cx ?? 10), Number(cp.cy ?? 10), Number(cp.r ?? 10), Number(cp.startAngle ?? 0), Number(cp.endAngle ?? 180), col);
						} else if (ch.tag === "Dot") {
							grid.setPixel(Number(cp.x ?? cp.cx ?? 0), Number(cp.y ?? cp.cy ?? 0), col);
						} else if (ch.tag === "Polyline") {
							const rawPts = Array.isArray(cp.points) ? cp.points : [];
							const pts: Array<[number, number]> = [];
							for (const p of rawPts) {
								if (Array.isArray(p) && p.length >= 2) pts.push([Number(p[0]), Number(p[1])]);
							}
							grid.polyline(pts, Boolean(cp.closed), col);
						} else if (ch.tag === "Label") {
							labels.push({
								lx: Math.floor(Number(cp.x ?? 0)),
								ly: Math.floor(Number(cp.y ?? 0)),
								text: collectInlineText(ch.children, scope) || String(cp.text ?? ""),
								fg: resolveColor(cp.color, palette) ?? palette.text,
								bold: Boolean(cp.bold),
							});
						}
					}
					grid.paintInto(buf, x, y, palette.accent, st.backgroundColor);
					for (const lb of labels) {
						buf.drawText(x + lb.lx, y + lb.ly, Math.max(0, w - lb.lx), lb.text, { fg: lb.fg, bg: st.backgroundColor, bold: lb.bold });
					}
					break;
				}

				case "pixelcanvas": {
					const grid = new HalfBlockGrid(w, h);
					const labels: Array<{ lx: number; ly: number; text: string; fg?: string; bold?: boolean }> = [];
					for (const ch of box.ast.children) {
						if (ch.type !== "element") continue;
						const cp = evalNodeProps(ch, scope);
						const col = resolveColor(cp.fill ?? cp.color, palette) ?? palette.accent;
						if (ch.tag === "Rect") {
							grid.fillRect(Number(cp.x ?? 0), Number(cp.y ?? 0), Number(cp.w ?? cp.width ?? w), Number(cp.h ?? cp.height ?? 4), col);
						} else if (ch.tag === "Circle") {
							grid.circle(Number(cp.cx ?? cp.x ?? 10), Number(cp.cy ?? cp.y ?? 6), Number(cp.r ?? 4), col);
						} else if (ch.tag === "Label") {
							labels.push({
								lx: Math.floor(Number(cp.x ?? 0)),
								ly: Math.floor(Number(cp.y ?? 0)),
								text: collectInlineText(ch.children, scope) || String(cp.text ?? ""),
								fg: resolveColor(cp.color, palette) ?? palette.text,
								bold: Boolean(cp.bold),
							});
						}
					}
					grid.paintInto(buf, x, y, st.backgroundColor);
					for (const lb of labels) {
						buf.drawText(x + lb.lx, y + lb.ly, Math.max(0, w - lb.lx), lb.text, { fg: lb.fg, bold: lb.bold });
					}
					break;
				}

				case "container": {
					for (const child of box.children) paint(child, x, y);
					break;
				}
			}
		};

		paint(rootBox, 0, 0);
		return {
			lines: buf.toAnsiLines(rootWidth),
			controls,
			width: totalW,
			height: totalH,
			buffer: buf,
		};
	} finally {
		rootBox.yoga.freeRecursive();
	}
};

/**
 * Standalone one-call renderer for external Node / CLI / OSS usage (zero Pi dependency).
 */
export const renderJsx = (
	source: string,
	opts: { width?: number; theme?: ThemeInput; state?: Scope; id?: string; focusedControlId?: string } = {},
): RenderResult => {
	const compiled = compileStreamingJsx(source, opts.id ?? "ui");
	const stateStore: Scope = opts.state ?? {};
	const scope = computeScope(compiled, stateStore);
	const setters: Setters = {};
	for (const s of compiled.states) {
		setters[s.setter] = (next: unknown) => {
			stateStore[s.name] = next;
		};
	}
	return renderCompiledToLines(compiled, scope, setters, opts.width ?? 76, opts.theme, opts.focusedControlId);
};
