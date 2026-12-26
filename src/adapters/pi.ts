/**
 * Pi Extension Adapter for ansiplot.
 *
 * Registers the streaming `ui` tool (Yoga Flexbox + Observable Plot <Plot> in ANSI or
 * Retina HD Kitty Graphics), `/ui gallery [filter]`, `/ui` viewer, and `Alt+U`.
 * Zero system prompt injection — full syntax is shipped as `skills/ansiplot/SKILL.md`.
 */

import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { colorToHex, Container, getCapabilities, Image, Key, matchesKey, truncateToWidth, type Component } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { compileStreamingJsx, computeScope, type CompiledJsx, type ElementNode } from "../core/compiler.ts";
import type { Scope } from "../core/expr.ts";
import { svgToPng } from "../core/kitty.ts";
import { renderCompiledToLines } from "../core/layout.ts";
import type { ThemeInput } from "../core/style.ts";
import { GALLERY } from "../gallery.ts";
import { renderPlotElementToHdSvg } from "../plot/hd-svg.ts";

const safeThemeHex = (theme: Theme | undefined, token: string): string | undefined => {
	const colors = theme?.colors as unknown as Record<string, unknown> | undefined;
	const c = colors?.[token];
	if (!c) return undefined;
	if (typeof c === "string" && /^#[0-9a-fA-F]{6}$/.test(c)) return c;
	try {
		return colorToHex(c as Parameters<typeof colorToHex>[0]);
	} catch {
		return undefined;
	}
};

const piThemeToInput = (theme?: Theme): ThemeInput | undefined => {
	if (!theme) return undefined;
	const appearance = theme.appearance === "light" ? "light" : "dark";
	const pick = (token: string) => safeThemeHex(theme, token);
	const palette: NonNullable<ThemeInput["palette"]> = {};
	const map: Array<[keyof NonNullable<ThemeInput["palette"]>, string]> = [
		["bg", "userMessageBg"],
		["surface", "customMessageBg"],
		["border", "borderMuted"],
		["text", "text"],
		["muted", "muted"],
		["dim", "dim"],
		["accent", "accent"],
		["success", "success"],
		["warning", "warning"],
		["error", "error"],
		["blue", "syntaxFunction"],
		["teal", "mdCode"],
		["purple", "mdHeading"],
	];
	for (const [k, tok] of map) {
		const hex = pick(tok);
		if (hex) palette[k] = hex;
	}
	return { appearance, palette };
};

interface UiEntry {
	id: string;
	title?: string;
	jsx: string;
	hd?: boolean;
}

interface UiDetails {
	id: string;
	title?: string;
	jsx: string;
	hd?: boolean;
}

const findFirstPlotNode = (node: ElementNode): ElementNode | undefined => {
	if (node.tag === "Plot") return node;
	for (const ch of node.children) {
		if (ch.type !== "element") continue;
		const hit = findFirstPlotNode(ch);
		if (hit) return hit;
	}
	return undefined;
};

const isVerticalContainer = (tag: string): boolean =>
	tag === "Fragment" || tag === "root" || tag === "Card" || tag === "Box" || tag === "Stack" || tag === "div" || tag === "section" || tag === "main";

const unwrapSinglePlot = (node: ElementNode): ElementNode | undefined => {
	if (node.tag === "Plot") return node;
	if (!isVerticalContainer(node.tag)) return undefined;
	const els = node.children.filter((c): c is ElementNode => c.type === "element");
	if (els.length === 1) return unwrapSinglePlot(els[0]!);
	return undefined;
};

type HybridSegment = { kind: "plot"; node: ElementNode } | { kind: "ansi"; nodes: ElementNode[] };

const collectHybridSegments = (node: ElementNode): { titleProp?: ElementNode["props"]["title"]; segments: HybridSegment[] } => {
	let container = node;
	let titleProp = container.props.title;
	while (isVerticalContainer(container.tag)) {
		const els = container.children.filter((c): c is ElementNode => c.type === "element");
		if (els.length === 1 && els[0]!.tag !== "Plot" && isVerticalContainer(els[0]!.tag)) {
			container = els[0]!;
			if (container.props.title) titleProp = container.props.title;
		} else {
			break;
		}
	}

	const segments: HybridSegment[] = [];
	const pushAnsi = (el: ElementNode) => {
		const last = segments[segments.length - 1];
		if (last && last.kind === "ansi") last.nodes.push(el);
		else segments.push({ kind: "ansi", nodes: [el] });
	};

	const walkChildren = (parent: ElementNode) => {
		for (const ch of parent.children) {
			if (ch.type !== "element") continue;
			const singlePlot = unwrapSinglePlot(ch);
			if (singlePlot) {
				segments.push({ kind: "plot", node: singlePlot });
			} else if (isVerticalContainer(ch.tag) && findFirstPlotNode(ch)) {
				walkChildren(ch);
			} else {
				pushAnsi(ch);
			}
		}
	};

	if (container.tag === "Plot") {
		segments.push({ kind: "plot", node: container });
	} else {
		walkChildren(container);
	}
	return { titleProp, segments };
};

const renderSvgToKittyLines = (svg: string, theme: Theme, width: number, maxCols: number): string[] | null => {
	const png = svgToPng(svg, { scale: 2 });
	if (!png) return null;
	const b64 = Buffer.from(png.data.buffer, png.data.byteOffset, png.data.byteLength).toString("base64");
	const img = new Image(
		b64,
		"image/png",
		{ fallbackColor: (s) => theme.fg("dim", s) },
		{ maxWidthCells: maxCols, maxHeightCells: 32 },
		{ widthPx: png.width, heightPx: png.height },
	);
	return img.render(width);
};

/**
 * Multi-<Plot> Hybrid ANSI + Retina HD Kitty renderer:
 * - Pure <Plot>: renders the Retina HD Kitty <Plot>.
 * - Dashboard / <Card> with 1 or N <Plot> children interleaved with KPIs (<Metric>, <Row>,
 *   <Text>, <Divider>, etc.): renders every non-<Plot> chunk in crisp 72-col ANSI Flexbox and
 *   upgrades EVERY <Plot> in place to Retina HD Kitty Graphics, aligned edge-to-edge.
 */
const renderHybridHd = (
	compiled: CompiledJsx,
	scope: Scope,
	theme: Theme,
	width: number,
): string[] | null => {
	if (!getCapabilities().images) return null;
	if (!findFirstPlotNode(compiled.root)) return null;

	const themeInput = piThemeToInput(theme);
	const ansiWidth = Math.max(24, width - 1);
	const maxCols = Math.max(40, Math.min(ansiWidth, 72));
	const { titleProp, segments } = collectHybridSegments(compiled.root);
	if (!segments.some((s) => s.kind === "plot")) return null;

	const lines: string[] = [];
	let usedTitle = false;

	if (titleProp && segments[0]?.kind === "plot") {
		const hdrRoot: ElementNode = {
			type: "element",
			tag: "root",
			id: `${compiled.root.id}-hdr`,
			props: {},
			children: [{ type: "element", tag: "Card", id: `${compiled.root.id}-hdr-card`, props: { title: titleProp }, children: [] }],
		};
		lines.push(...renderCompiledToLines({ ...compiled, root: hdrRoot }, scope, ansiWidth, themeInput).lines);
		usedTitle = true;
	}

	for (let i = 0; i < segments.length; i++) {
		const seg = segments[i]!;
		if (seg.kind === "plot") {
			const hdSvg = renderPlotElementToHdSvg(seg.node, scope, {
				width: Math.round(maxCols * 9),
				theme: themeInput,
			});
			const plotLines = renderSvgToKittyLines(hdSvg, theme, width, maxCols);
			if (!plotLines) return null;
			if (lines.length > 0 && segments[i - 1]?.kind === "plot") lines.push("");
			lines.push(...plotLines);
		} else {
			const attachTitle = !usedTitle && Boolean(titleProp);
			if (attachTitle) usedTitle = true;
			const segRoot: ElementNode = {
				type: "element",
				tag: "root",
				id: `${compiled.root.id}-seg-${i}`,
				props: {},
				children: [
					{
						type: "element",
						tag: "Card",
						id: `${compiled.root.id}-seg-card-${i}`,
						props: attachTitle && titleProp ? { title: titleProp } : {},
						children: seg.nodes,
					},
				],
			};
			lines.push(...renderCompiledToLines({ ...compiled, root: segRoot }, scope, ansiWidth, themeInput).lines);
		}
	}

	return lines;
};

class AnsiPlotComponent implements Component {
	private cachedWidth?: number;
	private cachedLines?: string[];
	private jsx = "";
	private streaming = false;
	private hd = false;
	private theme?: Theme;
	private id = "ui";

	update(opts: { id: string; jsx: string; streaming: boolean; hd?: boolean; theme: Theme }): void {
		const nextHd = Boolean(opts.hd);
		const changed =
			this.jsx !== opts.jsx ||
			this.streaming !== opts.streaming ||
			this.hd !== nextHd ||
			this.theme !== opts.theme ||
			this.id !== opts.id;
		this.id = opts.id;
		this.jsx = opts.jsx;
		this.streaming = opts.streaming;
		this.hd = nextHd;
		this.theme = opts.theme;
		if (changed) this.invalidate();
	}

	invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
	}

	render(width: number): string[] {
		if (this.cachedLines && this.cachedWidth === width) return this.cachedLines;
		this.cachedWidth = width;
		const theme = this.theme!;

		if (!this.jsx.trim()) {
			this.cachedLines = [truncateToWidth(theme.fg("dim", "◆ ui · streaming…"), width)];
			return this.cachedLines;
		}

		const compiled = compileStreamingJsx(this.jsx, this.id);
		const scope = computeScope(compiled);

		const hdLines = this.hd && !this.streaming ? renderHybridHd(compiled, scope, theme, width) : null;
		const out = hdLines
			? [...hdLines]
			: [...renderCompiledToLines(compiled, scope, Math.max(24, width - 1), piThemeToInput(theme)).lines];

		if (this.streaming) {
			const note =
				compiled.autoClosedCount > 0
					? `⋯ streaming progressively (${compiled.autoClosedCount} open ${compiled.autoClosedCount === 1 ? "tag" : "tags"} auto-closed)`
					: "⋯ streaming progressively";
			out.push(truncateToWidth(theme.fg("dim", note), width));
		}

		this.cachedLines = out;
		return out;
	}
}

export default function (pi: ExtensionAPI) {
	const entries: UiEntry[] = [];

	const upsertEntry = (id: string, jsx: string, title?: string, hd?: boolean): UiEntry => {
		const existing = entries.find((e) => e.id === id);
		if (existing) {
			existing.jsx = jsx;
			if (title) existing.title = title;
			if (hd !== undefined) existing.hd = hd;
			return existing;
		}
		const entry: UiEntry = { id, title, jsx, hd };
		entries.push(entry);
		return entry;
	};

	const rebuildFromSession = (ctx: ExtensionContext) => {
		entries.length = 0;
		for (const item of ctx.sessionManager.getBranch()) {
			if (item.type !== "message") continue;
			const msg = item.message as unknown as Record<string, unknown>;
			if (msg.role === "toolResult" && msg.toolName === "ui") {
				const details = msg.details as UiDetails | undefined;
				if (details?.jsx) {
					upsertEntry(details.id ?? `restored-${entries.length}`, details.jsx, details.title, details.hd);
				}
			}
		}
	};

	pi.on("session_start", (_ev, ctx) => rebuildFromSession(ctx));
	pi.on("session_tree", (_ev, ctx) => rebuildFromSession(ctx));
	pi.on("session_switch", (_ev, ctx) => rebuildFromSession(ctx));

	pi.registerTool({
		name: "ui",
		label: "UI",
		description:
			"Render streaming terminal JSX (Yoga Flexbox, Observable Plot <Plot> charts in ANSI or hd:true Retina Kitty Graphics, diagrams, and tables) inline. Load the ansiplot skill for full syntax.",
		parameters: Type.Object({
			title: Type.Optional(Type.String({ description: "Optional short title for the card" })),
			hd: Type.Optional(
				Type.Boolean({
					description:
						"When true on a Kitty/Ghostty/WezTerm terminal, upgrades the settled <Plot> to Retina HD vector graphics (streams in ANSI while tokens arrive; auto-falls back to ANSI elsewhere).",
				}),
			),
			jsx: Type.String({
				description:
					"Stateless JSX markup (optionally preceded by `const` data declarations). Streams progressively as tokens arrive.",
			}),
		}),
		renderShell: "self",
		async execute(toolCallId, params) {
			const id = toolCallId || `ui-${Date.now().toString(36)}`;
			upsertEntry(id, params.jsx, params.title, params.hd);
			return {
				content: [
					{
						type: "text",
						text: `Rendered inline visualization${params.title ? ` "${params.title}"` : ""}${params.hd ? " [HD]" : ""}.`,
					},
				],
				details: { id, title: params.title, jsx: params.jsx, hd: params.hd } satisfies UiDetails,
			};
		},
		renderCall(args, theme, context) {
			const comp = (context.lastComponent as AnsiPlotComponent | undefined) ?? new AnsiPlotComponent();
			const jsx = typeof args?.jsx === "string" ? args.jsx : "";
			const id = context.toolCallId || "streaming";
			const settled = Boolean(context.argsComplete || context.executionStarted || (context.state as Record<string, unknown>)?.settled);
			if (context.state && typeof context.state === "object") {
				(context.state as Record<string, unknown>).callComp = comp;
			}
			comp.update({ id, jsx, streaming: !settled, hd: Boolean(args?.hd), theme });
			return comp;
		},
		renderResult(result, _opts, theme, context) {
			if (typeof context.args?.jsx === "string" && context.args.jsx.trim()) {
				const st = context.state as Record<string, unknown> | undefined;
				if (st) {
					st.settled = true;
					const callComp = st.callComp as AnsiPlotComponent | undefined;
					if (callComp) {
						const details = result.details as UiDetails | undefined;
						callComp.update({
							id: details?.id ?? context.toolCallId ?? "ui",
							jsx: context.args.jsx,
							streaming: false,
							hd: Boolean(details?.hd ?? context.args?.hd),
							theme,
						});
					}
				}
				return new Container();
			}
			const details = result.details as UiDetails | undefined;
			const comp = (context.lastComponent as AnsiPlotComponent | undefined) ?? new AnsiPlotComponent();
			comp.update({
				id: details?.id ?? context.toolCallId ?? "ui",
				jsx: details?.jsx ?? "",
				streaming: false,
				hd: Boolean(details?.hd),
				theme,
			});
			return comp;
		},
	});

	const openViewer = async (ctx: ExtensionContext, initialItems: UiEntry[], opts?: { streamDemo?: boolean }) => {
		if (ctx.mode !== "tui") {
			ctx.ui.notify("/ui requires interactive TUI mode", "warning");
			return;
		}
		if (initialItems.length === 0) {
			ctx.ui.notify("No visualizations yet — run /ui gallery to browse all 22 examples", "info");
			return;
		}

		await ctx.ui.custom<void>((tui, theme, _kb, done) => {
			let itemIdx = opts?.streamDemo ? initialItems.length - 1 : 0;
			let showRaw = false;
			let hdMode = Boolean(initialItems[itemIdx]?.hd);
			const canHd = Boolean(getCapabilities().images);
			let cachedWidth: number | undefined;
			let cachedLines: string[] | undefined;

			const fullSource = initialItems[itemIdx]!.jsx;
			let streamPos = opts?.streamDemo ? 0 : fullSource.length;
			let streamTimer: ReturnType<typeof setInterval> | null = null;

			const invalidate = () => {
				cachedWidth = undefined;
				cachedLines = undefined;
			};

			if (opts?.streamDemo) {
				streamTimer = setInterval(() => {
					streamPos = Math.min(fullSource.length, streamPos + 16);
					if (streamPos >= fullSource.length && streamTimer) {
						clearInterval(streamTimer);
						streamTimer = null;
					}
					invalidate();
					tui.requestRender();
				}, 35);
			}

			const close = () => {
				if (streamTimer) {
					clearInterval(streamTimer);
					streamTimer = null;
				}
				done(undefined);
			};

			return {
				render(width: number): string[] {
					if (cachedLines && cachedWidth === width) return cachedLines;
					cachedWidth = width;

					const entry = initialItems[itemIdx]!;
					const activeJsx = opts?.streamDemo ? fullSource.slice(0, streamPos) : entry.jsx;
					const isStreaming = Boolean(opts?.streamDemo && streamPos < fullSource.length);
					const compiled = compileStreamingJsx(activeJsx, entry.id);
					const scope = computeScope(compiled);

					const lines: string[] = [];
					const headerTitle = entry.title ?? `Visualization #${itemIdx + 1}`;
					const badge = isStreaming
						? theme.fg("warning", ` · streaming ${Math.round((streamPos / Math.max(1, fullSource.length)) * 100)}%`)
						: hdMode && canHd
							? theme.fg("success", " · HD Kitty")
							: "";
					const nav = initialItems.length > 1 ? theme.fg("dim", ` [${itemIdx + 1}/${initialItems.length}]`) : "";
					lines.push(truncateToWidth(theme.fg("accent", theme.bold(`◆ ${headerTitle}`)) + nav + badge, width));
					lines.push("");

					const hdLines = hdMode && canHd && !isStreaming ? renderHybridHd(compiled, scope, theme, width) : null;
					if (hdLines) {
						for (const l of hdLines) lines.push(l);
					} else {
						const rendered = renderCompiledToLines(compiled, scope, Math.max(24, width - 2), piThemeToInput(theme));
						for (const l of rendered.lines) lines.push(truncateToWidth(l, width));
					}

					if (showRaw) {
						lines.push("");
						lines.push(truncateToWidth(theme.fg("dim", `─── raw jsx (${activeJsx.length} chars) ───`), width));
						for (const l of activeJsx.split("\n").slice(-16)) {
							lines.push(truncateToWidth(theme.fg("muted", l), width));
						}
					}

					lines.push("");
					const hints = [
						initialItems.length > 1 ? "←/→ or [/] browse" : null,
						canHd ? (hdMode ? "g ANSI" : "g HD Kitty") : null,
						"r raw JSX",
						"Esc close",
					]
						.filter(Boolean)
						.join(" · ");
					lines.push(truncateToWidth(theme.fg("dim", hints), width));

					cachedLines = lines;
					return lines;
				},

				handleInput(data: string): void {
					if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")) || data === "q") {
						close();
						return;
					}
					if (data === "r" || data === "R") {
						showRaw = !showRaw;
					} else if ((data === "g" || data === "G") && canHd) {
						hdMode = !hdMode;
					} else if ((data === "[" || matchesKey(data, Key.left) || data === "h") && initialItems.length > 1) {
						itemIdx = (itemIdx - 1 + initialItems.length) % initialItems.length;
					} else if ((data === "]" || matchesKey(data, Key.right) || data === "l") && initialItems.length > 1) {
						itemIdx = (itemIdx + 1) % initialItems.length;
					} else {
						return;
					}
					invalidate();
					tui.requestRender();
				},

				invalidate,
			};
		});
	};

	pi.registerCommand("ui", {
		description: "Inspect session visualizations (/ui), browse the 22-chart gallery (/ui gallery [filter]), or preview streaming (/ui stream)",
		handler: async (args, ctx) => {
			const parts = args.trim().split(/\s+/).filter(Boolean);
			if (parts[0] === "gallery") {
				const filter = (parts[1] ?? "").toLowerCase();
				const matched = filter
					? GALLERY.filter((g) => g.id.includes(filter) || g.category.toLowerCase().includes(filter) || g.title.toLowerCase().includes(filter))
					: GALLERY;
				const galleryEntries: UiEntry[] = (matched.length > 0 ? matched : GALLERY).map((g) => ({
					id: `gallery-${g.id}`,
					title: `[${g.category}] ${g.title}`,
					jsx: g.jsx,
				}));
				await openViewer(ctx, galleryEntries);
				return;
			}
			if (parts[0] === "stream") {
				const sample = GALLERY[0]!;
				await openViewer(ctx, [{ id: sample.id, title: sample.title, jsx: sample.jsx }], { streamDemo: true });
				return;
			}
			await openViewer(ctx, entries);
		},
	});

	pi.registerShortcut("alt+u", {
		description: "Inspect session visualizations (toggle ANSI / HD Kitty or view JSX)",
		handler: async (ctx) => {
			await openViewer(ctx, entries.length > 0 ? entries : GALLERY.map((g) => ({ id: g.id, title: `[${g.category}] ${g.title}`, jsx: g.jsx })));
		},
	});
}
