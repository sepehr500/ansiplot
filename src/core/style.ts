/**
 * Unified CSS + Ink style parser and Pi theme color resolver.
 * Supports:
 *   - Inline CSS strings:   style="display:flex; flex-direction:row; gap:2; padding:1 2; border:round accent; color:#e3a64a"
 *   - Style objects:        style={{ flexDirection: "row", padding: 1, borderStyle: "round", color: "yellow" }}
 *   - Direct Ink props:     <Box flexDirection="row" paddingX={2} borderStyle="round" borderColor="accent" flexGrow={1}>
 */

export type BorderStyleName = "none" | "round" | "single" | "double" | "bold" | "dashed" | "classic";

export interface ResolvedStyle {
	flexDirection?: "row" | "column" | "row-reverse" | "column-reverse";
	flexWrap?: "nowrap" | "wrap" | "wrap-reverse";
	flexGrow?: number;
	flexShrink?: number;
	flexBasis?: number | string;
	justifyContent?: "flex-start" | "center" | "flex-end" | "space-between" | "space-around" | "space-evenly";
	alignItems?: "flex-start" | "center" | "flex-end" | "stretch";
	alignSelf?: "auto" | "flex-start" | "center" | "flex-end" | "stretch";
	position?: "relative" | "absolute";
	top?: number | string;
	right?: number | string;
	bottom?: number | string;
	left?: number | string;
	width?: number | string;
	height?: number | string;
	minWidth?: number | string;
	minHeight?: number | string;
	maxWidth?: number | string;
	maxHeight?: number | string;
	gap?: number;
	rowGap?: number;
	columnGap?: number;
	paddingTop?: number;
	paddingRight?: number;
	paddingBottom?: number;
	paddingLeft?: number;
	marginTop?: number;
	marginRight?: number;
	marginBottom?: number;
	marginLeft?: number;
	borderStyle?: BorderStyleName;
	borderColor?: string;
	borderTop?: boolean;
	borderRight?: boolean;
	borderBottom?: boolean;
	borderLeft?: boolean;
	color?: string;
	backgroundColor?: string;
	bold?: boolean;
	dim?: boolean;
	italic?: boolean;
	underline?: boolean;
	strikethrough?: boolean;
	textAlign?: "left" | "center" | "right";
}

export interface RGB {
	r: number;
	g: number;
	b: number;
}

const NAMED_COLORS: Record<string, string> = {
	black: "#0f172a",
	white: "#f8fafc",
	red: "#ef4444",
	green: "#22c55e",
	yellow: "#eab308",
	blue: "#3b82f6",
	magenta: "#d946ef",
	cyan: "#06b6d4",
	gray: "#94a3b8",
	grey: "#94a3b8",
	darkgray: "#475569",
	lightgray: "#cbd5e1",
	orange: "#f97316",
	amber: "#f59e0b",
	gold: "#e3a64a",
	emerald: "#10b981",
	teal: "#14b8a6",
	sky: "#38bdf8",
	indigo: "#6366f1",
	violet: "#8b5cf6",
	purple: "#a855f7",
	pink: "#ec4899",
	rose: "#f43f5e",
	slate: "#64748b",
};

const BORDER_STYLES = new Set<BorderStyleName>(["none", "round", "single", "double", "bold", "dashed", "classic"]);

export interface ThemePalette {
	bg: string;
	surface: string;
	border: string;
	text: string;
	muted: string;
	dim: string;
	accent: string;
	success: string;
	warning: string;
	error: string;
	blue: string;
	teal: string;
	purple: string;
}

export interface ThemeInput {
	appearance?: "light" | "dark";
	palette?: Partial<ThemePalette>;
}

export const DEFAULT_DARK_PALETTE: ThemePalette = {
	bg: "#0b1520",
	surface: "#15222c",
	border: "#4a5050",
	text: "#f5e8c8",
	muted: "#b8b3a6",
	dim: "#7d8690",
	accent: "#e3a64a",
	success: "#55b98a",
	warning: "#f0b84b",
	error: "#e05a47",
	blue: "#62a9e8",
	teal: "#55c3c8",
	purple: "#c681b5",
};

export const DEFAULT_LIGHT_PALETTE: ThemePalette = {
	bg: "#f8fafc",
	surface: "#ffffff",
	border: "#cbd5e1",
	text: "#0f172a",
	muted: "#475569",
	dim: "#94a3b8",
	accent: "#b45309",
	success: "#16a34a",
	warning: "#d97706",
	error: "#dc2626",
	blue: "#2563eb",
	teal: "#0d9488",
	purple: "#9333ea",
};

export const getThemePalette = (theme?: ThemeInput): ThemePalette => {
	const base = theme?.appearance === "light" ? DEFAULT_LIGHT_PALETTE : DEFAULT_DARK_PALETTE;
	if (!theme?.palette) return { ...base };
	return { ...base, ...theme.palette };
};

export const resolveColor = (raw: unknown, palette: ThemePalette): string | undefined => {
	if (typeof raw !== "string") return undefined;
	const s = raw.trim().toLowerCase();
	if (!s || s === "none" || s === "transparent" || s === "inherit") return undefined;

	// Theme semantic tokens
	if (s === "accent" || s === "primary") return palette.accent;
	if (s === "text" || s === "fg" || s === "foreground") return palette.text;
	if (s === "muted" || s === "secondary") return palette.muted;
	if (s === "dim") return palette.dim;
	if (s === "border") return palette.border;
	if (s === "surface" || s === "card") return palette.surface;
	if (s === "bg" || s === "background") return palette.bg;
	if (s === "success") return palette.success;
	if (s === "warning") return palette.warning;
	if (s === "error" || s === "danger") return palette.error;
	if (s === "info") return palette.blue;

	// #rgb or #rrggbb
	if (/^#[0-9a-f]{6}$/.test(s)) return s;
	if (/^#[0-9a-f]{3}$/.test(s)) {
		return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
	}

	// rgb(r, g, b)
	const rgb = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
	if (rgb) {
		const hex = (n: string) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, "0");
		return `#${hex(rgb[1]!)}${hex(rgb[2]!)}${hex(rgb[3]!)}`;
	}

	if (NAMED_COLORS[s]) return NAMED_COLORS[s];
	return undefined;
};

export const hexToRgb = (hex: string): RGB | null => {
	const m = hex.match(/^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/);
	if (!m) return null;
	return {
		r: Number.parseInt(m[1]!, 16),
		g: Number.parseInt(m[2]!, 16),
		b: Number.parseInt(m[3]!, 16),
	};
};

export const ansiFg = (hex: string): string => {
	const c = hexToRgb(hex);
	return c ? `\x1b[38;2;${c.r};${c.g};${c.b}m` : "";
};

export const ansiBg = (hex: string): string => {
	const c = hexToRgb(hex);
	return c ? `\x1b[48;2;${c.r};${c.g};${c.b}m` : "";
};

const toNum = (v: unknown): number | undefined => {
	if (typeof v === "number" && Number.isFinite(v)) return v;
	if (typeof v === "string") {
		const s = v.trim().replace(/px$/i, "");
		if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
	}
	return undefined;
};

const toDim = (v: unknown): number | string | undefined => {
	if (typeof v === "number" && Number.isFinite(v)) return v;
	if (typeof v === "string") {
		const s = v.trim();
		if (s.endsWith("%")) return s;
		const n = toNum(s);
		if (n !== undefined) return n;
	}
	return undefined;
};

const parseBoxFour = (v: unknown): [number, number, number, number] | null => {
	const single = toNum(v);
	if (single !== undefined) return [single, single, single, single];
	if (typeof v !== "string") return null;
	const parts = v
		.trim()
		.split(/\s+/)
		.map((p) => toNum(p))
		.filter((n): n is number => n !== undefined);
	if (parts.length === 1) return [parts[0]!, parts[0]!, parts[0]!, parts[0]!];
	if (parts.length === 2) return [parts[0]!, parts[1]!, parts[0]!, parts[1]!];
	if (parts.length === 3) return [parts[0]!, parts[1]!, parts[2]!, parts[1]!];
	if (parts.length >= 4) return [parts[0]!, parts[1]!, parts[2]!, parts[3]!];
	return null;
};

const kebabToCamel = (k: string): string => k.trim().replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());

export const parseInlineCss = (css: string): Record<string, unknown> => {
	const out: Record<string, unknown> = {};
	for (const decl of css.split(";")) {
		const colon = decl.indexOf(":");
		if (colon === -1) continue;
		const rawKey = decl.slice(0, colon).trim().toLowerCase();
		const val = decl.slice(colon + 1).trim();
		if (!rawKey || !val) continue;
		out[kebabToCamel(rawKey)] = val;
	}
	return out;
};

const applyStyleRecord = (target: ResolvedStyle, rec: Record<string, unknown>, palette: ThemePalette): void => {
	for (const [key, raw] of Object.entries(rec)) {
		if (raw === undefined || raw === null) continue;
		switch (key) {
			case "display":
				// HTML default `display: flex` defaults to row!
				if (String(raw).toLowerCase() === "flex" && !target.flexDirection) {
					target.flexDirection = "row";
				}
				break;
			case "flexDirection": {
				const v = String(raw).toLowerCase();
				if (v === "row" || v === "column" || v === "row-reverse" || v === "column-reverse") {
					target.flexDirection = v;
				}
				break;
			}
			case "flexWrap": {
				const v = String(raw).toLowerCase();
				if (v === "nowrap" || v === "wrap" || v === "wrap-reverse") target.flexWrap = v;
				break;
			}
			case "flex": {
				const n = toNum(raw);
				if (n !== undefined) {
					target.flexGrow = n;
					target.flexShrink = 1;
				}
				break;
			}
			case "flexGrow":
				target.flexGrow = toNum(raw);
				break;
			case "flexShrink":
				target.flexShrink = toNum(raw);
				break;
			case "flexBasis":
				target.flexBasis = toDim(raw);
				break;
			case "justifyContent": {
				const v = String(raw).toLowerCase();
				if (v === "start") target.justifyContent = "flex-start";
				else if (v === "end") target.justifyContent = "flex-end";
				else if (v === "between") target.justifyContent = "space-between";
				else if (v === "around") target.justifyContent = "space-around";
				else if (v === "evenly") target.justifyContent = "space-evenly";
				else if (
					v === "flex-start" ||
					v === "center" ||
					v === "flex-end" ||
					v === "space-between" ||
					v === "space-around" ||
					v === "space-evenly"
				) {
					target.justifyContent = v;
				}
				break;
			}
			case "alignItems": {
				const v = String(raw).toLowerCase();
				if (v === "start") target.alignItems = "flex-start";
				else if (v === "end") target.alignItems = "flex-end";
				else if (v === "flex-start" || v === "center" || v === "flex-end" || v === "stretch") {
					target.alignItems = v;
				}
				break;
			}
			case "alignSelf": {
				const v = String(raw).toLowerCase();
				if (v === "auto" || v === "flex-start" || v === "center" || v === "flex-end" || v === "stretch") {
					target.alignSelf = v;
				}
				break;
			}
			case "position":
				if (raw === "absolute" || raw === "relative") target.position = raw;
				break;
			case "top":
				target.top = toDim(raw);
				break;
			case "right":
				target.right = toDim(raw);
				break;
			case "bottom":
				target.bottom = toDim(raw);
				break;
			case "left":
				target.left = toDim(raw);
				break;
			case "width":
				target.width = toDim(raw);
				break;
			case "height":
				target.height = toDim(raw);
				break;
			case "minWidth":
				target.minWidth = toDim(raw);
				break;
			case "minHeight":
				target.minHeight = toDim(raw);
				break;
			case "maxWidth":
				target.maxWidth = toDim(raw);
				break;
			case "maxHeight":
				target.maxHeight = toDim(raw);
				break;
			case "gap":
				target.gap = toNum(raw);
				break;
			case "rowGap":
				target.rowGap = toNum(raw);
				break;
			case "columnGap":
				target.columnGap = toNum(raw);
				break;
			case "padding": {
				const q = parseBoxFour(raw);
				if (q) {
					target.paddingTop = q[0];
					target.paddingRight = q[1];
					target.paddingBottom = q[2];
					target.paddingLeft = q[3];
				}
				break;
			}
			case "paddingX": {
				const n = toNum(raw);
				if (n !== undefined) {
					target.paddingLeft = n;
					target.paddingRight = n;
				}
				break;
			}
			case "paddingY": {
				const n = toNum(raw);
				if (n !== undefined) {
					target.paddingTop = n;
					target.paddingBottom = n;
				}
				break;
			}
			case "paddingTop":
				target.paddingTop = toNum(raw);
				break;
			case "paddingRight":
				target.paddingRight = toNum(raw);
				break;
			case "paddingBottom":
				target.paddingBottom = toNum(raw);
				break;
			case "paddingLeft":
				target.paddingLeft = toNum(raw);
				break;
			case "margin": {
				const q = parseBoxFour(raw);
				if (q) {
					target.marginTop = q[0];
					target.marginRight = q[1];
					target.marginBottom = q[2];
					target.marginLeft = q[3];
				}
				break;
			}
			case "marginX": {
				const n = toNum(raw);
				if (n !== undefined) {
					target.marginLeft = n;
					target.marginRight = n;
				}
				break;
			}
			case "marginY": {
				const n = toNum(raw);
				if (n !== undefined) {
					target.marginTop = n;
					target.marginBottom = n;
				}
				break;
			}
			case "marginTop":
				target.marginTop = toNum(raw);
				break;
			case "marginRight":
				target.marginRight = toNum(raw);
				break;
			case "marginBottom":
				target.marginBottom = toNum(raw);
				break;
			case "marginLeft":
				target.marginLeft = toNum(raw);
				break;
			case "border": {
				// Shorthand: border="round accent" or border="1px solid #4a5050" or border="single"
				const parts = String(raw).trim().split(/\s+/);
				let styleSet = false;
				for (const part of parts) {
					const low = part.toLowerCase();
					if (BORDER_STYLES.has(low as BorderStyleName)) {
						target.borderStyle = low as BorderStyleName;
						styleSet = true;
					} else if (low === "solid") {
						target.borderStyle = "single";
						styleSet = true;
					} else {
						const c = resolveColor(part, palette);
						if (c) target.borderColor = c;
					}
				}
				if (!styleSet && parts.length > 0 && parts[0]?.toLowerCase() !== "none") {
					target.borderStyle = "round";
				}
				break;
			}
			case "borderRadius":
				if (toNum(raw) && toNum(raw)! > 0 && target.borderStyle === "single") {
					target.borderStyle = "round";
				}
				break;
			case "borderStyle": {
				const v = String(raw).toLowerCase();
				if (v === "solid") target.borderStyle = "single";
				else if (BORDER_STYLES.has(v as BorderStyleName)) target.borderStyle = v as BorderStyleName;
				break;
			}
			case "borderColor":
				target.borderColor = resolveColor(raw, palette);
				break;
			case "borderTop":
				target.borderTop = Boolean(raw);
				break;
			case "borderRight":
				target.borderRight = Boolean(raw);
				break;
			case "borderBottom":
				target.borderBottom = Boolean(raw);
				break;
			case "borderLeft":
				target.borderLeft = Boolean(raw);
				break;
			case "color":
				target.color = resolveColor(raw, palette);
				break;
			case "background":
			case "backgroundColor":
			case "bg":
				target.backgroundColor = resolveColor(raw, palette);
				break;
			case "bold":
				target.bold = Boolean(raw);
				break;
			case "fontWeight":
				target.bold = String(raw) === "bold" || Number(raw) >= 600;
				break;
			case "dim":
			case "dimColor":
				target.dim = Boolean(raw);
				break;
			case "italic":
				target.italic = Boolean(raw);
				break;
			case "fontStyle":
				target.italic = String(raw) === "italic";
				break;
			case "underline":
				target.underline = Boolean(raw);
				break;
			case "strikethrough":
				target.strikethrough = Boolean(raw);
				break;
			case "textDecoration": {
				const v = String(raw).toLowerCase();
				if (v.includes("underline")) target.underline = true;
				if (v.includes("line-through")) target.strikethrough = true;
				break;
			}
			case "textAlign":
			case "align": {
				const v = String(raw).toLowerCase();
				if (v === "left" || v === "center" || v === "right") target.textAlign = v;
				break;
			}
		}
	}
};

export const resolveNodeStyle = (
	evalProps: Record<string, unknown>,
	palette: ThemePalette,
	defaults?: Partial<ResolvedStyle>,
): ResolvedStyle => {
	const style: ResolvedStyle = { ...defaults };

	// 1. Parse `style` prop first (string CSS or JS object)
	const styleProp = evalProps.style;
	if (typeof styleProp === "string") {
		applyStyleRecord(style, parseInlineCss(styleProp), palette);
	} else if (styleProp && typeof styleProp === "object" && !Array.isArray(styleProp)) {
		applyStyleRecord(style, styleProp as Record<string, unknown>, palette);
	}

	// 2. Apply direct Ink/HTML props on top (they win over defaults & style)
	applyStyleRecord(style, evalProps, palette);
	return style;
};
