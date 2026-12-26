/**
 * Streaming Auto-Closing JSX Compiler for ansiplot.
 *
 * Accepts ANY prefix [0..k] of streaming JSX (plus optional leading `const` data declarations):
 *   - Drops incomplete trailing opening tags (`<Box borderStyle="ro...`) cleanly
 *   - Drops incomplete trailing `{expr` interpolations cleanly
 *   - Auto-closes all remaining open tags in LIFO order
 */

import { evalExpr, type Scope } from "./expr.ts";

export type PropValue = { kind: "lit"; value: string | boolean } | { kind: "expr"; expr: string };

export interface ElementNode {
	type: "element";
	tag: string;
	id: string;
	props: Record<string, PropValue>;
	children: AstNode[];
}

export interface TextNode {
	type: "text";
	value: string;
}

export interface ExprNode {
	type: "expr";
	expr: string;
}

export type AstNode = ElementNode | TextNode | ExprNode;

export interface DerivedDecl {
	name: string;
	expr: string;
}

export interface CompiledJsx {
	derived: DerivedDecl[];
	root: ElementNode;
	autoClosedCount: number;
}

const decodeEntities = (s: string): string =>
	s
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&apos;/g, "'")
		.replace(/&nbsp;/g, " ");

const VOID_TAGS = new Set([
	"Spacer",
	"Newline",
	"Divider",
	"hr",
	"br",
	"Progress",
	"Sparkline",
	"Timeline",
	"Flow",
	"Tree",
	"Line",
	"LineY",
	"LineX",
	"Area",
	"AreaY",
	"AreaX",
	"BarX",
	"BarY",
	"Rect",
	"RectY",
	"RectX",
	"RuleX",
	"RuleY",
	"Cell",
	"TickX",
	"TickY",
	"BoxX",
	"BoxY",
	"Link",
	"Circle",
	"Ellipse",
	"Dot",
	"Polyline",
	"Arc",
]);

const parseAttrs = (raw: string): Record<string, PropValue> => {
	const props: Record<string, PropValue> = {};
	let i = 0;
	const len = raw.length;

	while (i < len) {
		while (i < len && /\s/.test(raw[i]!)) i++;
		if (i >= len) break;

		const nameStart = i;
		while (i < len && /[a-zA-Z0-9_:-]/.test(raw[i]!)) i++;
		const name = raw.slice(nameStart, i);
		if (!name) {
			i++;
			continue;
		}

		while (i < len && /\s/.test(raw[i]!)) i++;
		if (raw[i] !== "=") {
			props[name] = { kind: "lit", value: true };
			continue;
		}
		i++;
		while (i < len && /\s/.test(raw[i]!)) i++;
		if (i >= len) break;

		const ch = raw[i]!;
		if (ch === '"' || ch === "'") {
			const q = ch;
			i++;
			const valStart = i;
			while (i < len && raw[i] !== q) {
				if (raw[i] === "\\" && i + 1 < len) i += 2;
				else i++;
			}
			const val = raw.slice(valStart, i).replace(/\\(["'])/g, "$1");
			if (raw[i] === q) i++;
			props[name] = { kind: "lit", value: val };
		} else if (ch === "{") {
			i++;
			let depth = 1;
			let inStr: string | null = null;
			const exprStart = i;
			while (i < len && depth > 0) {
				const c = raw[i]!;
				if (inStr) {
					if (c === "\\" && i + 1 < len) {
						i += 2;
						continue;
					}
					if (c === inStr) inStr = null;
				} else {
					if (c === '"' || c === "'" || c === "`") inStr = c;
					else if (c === "{") depth++;
					else if (c === "}") depth--;
				}
				if (depth > 0) i++;
			}
			const expr = raw.slice(exprStart, i).trim();
			if (raw[i] === "}") i++;
			props[name] = { kind: "expr", expr };
		} else {
			const valStart = i;
			while (i < len && !/\s/.test(raw[i]!)) i++;
			props[name] = { kind: "lit", value: raw.slice(valStart, i) };
		}
	}
	return props;
};

const findTagEnd = (src: string, start: number): number => {
	let i = start + 1;
	let braceDepth = 0;
	let inStr: string | null = null;
	while (i < src.length) {
		const c = src[i]!;
		if (inStr) {
			if (c === "\\" && i + 1 < src.length) {
				i += 2;
				continue;
			}
			if (c === inStr) inStr = null;
			i++;
			continue;
		}
		if (c === '"' || c === "'" || c === "`") {
			inStr = c;
			i++;
			continue;
		}
		if (c === "{") {
			braceDepth++;
			i++;
			continue;
		}
		if (c === "}") {
			braceDepth = Math.max(0, braceDepth - 1);
			i++;
			continue;
		}
		if (c === ">" && braceDepth === 0) return i;
		i++;
	}
	return -1;
};

export const compileStreamingJsx = (source: string, idPrefix = "ui"): CompiledJsx => {
	const derived: DerivedDecl[] = [];

	// Split leading const/let declarations (including multi-line arrays/objects!) from JSX body
	let cursor = 0;
	const srcLen = source.length;
	const declChunks: string[] = [];

	while (cursor < srcLen) {
		while (cursor < srcLen && /\s/.test(source[cursor]!)) cursor++;
		if (cursor >= srcLen) break;

		if (source.startsWith("//", cursor)) {
			const nl = source.indexOf("\n", cursor);
			cursor = nl === -1 ? srcLen : nl + 1;
			continue;
		}
		if (source.startsWith("/*", cursor)) {
			const end = source.indexOf("*/", cursor + 2);
			cursor = end === -1 ? srcLen : end + 2;
			continue;
		}

		const rest = source.slice(cursor);
		if (!/^(?:const|let)\s+/.test(rest)) break;

		// Structural scan until balanced ()[]{} ends at ';' or a non-continuing newline
		let j = cursor;
		let depth = 0;
		let inStr: string | null = null;
		let tplExprDepth = 0;
		while (j < srcLen) {
			const c = source[j]!;
			if (inStr) {
				if (c === "\\" && j + 1 < srcLen) {
					j += 2;
					continue;
				}
				if (inStr === "`" && c === "$" && source[j + 1] === "{") {
					inStr = null;
					tplExprDepth++;
					depth++;
					j += 2;
					continue;
				}
				if (c === inStr) inStr = null;
				j++;
				continue;
			}
			if (c === '"' || c === "'" || c === "`") {
				inStr = c;
				j++;
				continue;
			}
			if (c === "/" && source[j + 1] === "/") {
				const nl = source.indexOf("\n", j);
				j = nl === -1 ? srcLen : nl;
				continue;
			}
			if (c === "/" && source[j + 1] === "*") {
				const end = source.indexOf("*/", j + 2);
				j = end === -1 ? srcLen : end + 2;
				continue;
			}
			if (c === "(" || c === "[" || c === "{") {
				depth++;
				j++;
				continue;
			}
			if (c === ")" || c === "]" || c === "}") {
				if (c === "}" && tplExprDepth > 0) {
					tplExprDepth--;
					depth = Math.max(0, depth - 1);
					inStr = "`";
					j++;
					continue;
				}
				depth = Math.max(0, depth - 1);
				j++;
				continue;
			}
			if (depth === 0 && c === ";") {
				j++;
				break;
			}
			if (depth === 0 && c === "\n") {
				const soFar = source.slice(cursor, j).trimEnd();
				let peek = j + 1;
				while (peek < srcLen) {
					while (peek < srcLen && /\s/.test(source[peek]!)) peek++;
					if (source.startsWith("//", peek)) {
						const nl = source.indexOf("\n", peek);
						peek = nl === -1 ? srcLen : nl + 1;
						continue;
					}
					if (source.startsWith("/*", peek)) {
						const end = source.indexOf("*/", peek + 2);
						peek = end === -1 ? srcLen : end + 2;
						continue;
					}
					break;
				}
				const nextRest = source.slice(peek);
				const prevContinues = /(?:[=+\-*/?,:(\[|&]|=>)$/.test(soFar);
				const nextContinues =
					/^(?:\.(?!\d)|\?\.|\?(?!\?)|:(?!:)|&&|\|\||\?\?|\+(?!\+)|-(?!-)|\*|\/(?!\/)|%|===|!==|==|!=|<=|>=)/.test(
						nextRest,
					);
				if (soFar && !prevContinues && !nextContinues) {
					j++;
					break;
				}
			}
			j++;
		}
		if (depth > 0 || inStr !== null) {
			// Incomplete streaming declaration — wait cleanly
			cursor = srcLen;
			break;
		}
		declChunks.push(source.slice(cursor, j).trim());
		cursor = j;
	}

	for (const rawDecl of declChunks) {
		const line = rawDecl.replace(/;$/, "").trim();
		const decl = line.match(/^(?:const|let)\s+([a-zA-Z_$][\w$]*)\s*=\s*([\s\S]+)$/);
		if (decl) {
			const [, name, expr] = decl;
			if (name && expr) {
				derived.push({ name, expr: expr.trim() });
			}
		}
	}

	const rawJsx = source.slice(cursor).trim();
	const root: ElementNode = { type: "element", tag: "Fragment", id: idPrefix, props: {}, children: [] };
	const stack: ElementNode[] = [root];
	const counters = new Map<string, number>();

	const nextId = (parent: ElementNode, tag: string): string => {
		const k = `${parent.id}/${tag}`;
		const n = counters.get(k) ?? 0;
		counters.set(k, n + 1);
		return `${k}#${n}`;
	};

	let i = 0;
	while (i < rawJsx.length) {
		const ch = rawJsx[i]!;

		if (ch === "{") {
			let j = i + 1;
			let depth = 1;
			let inStr: string | null = null;
			while (j < rawJsx.length && depth > 0) {
				const c = rawJsx[j]!;
				if (inStr) {
					if (c === "\\" && j + 1 < rawJsx.length) {
						j += 2;
						continue;
					}
					if (c === inStr) inStr = null;
				} else {
					if (c === '"' || c === "'" || c === "`") inStr = c;
					else if (c === "{") depth++;
					else if (c === "}") depth--;
				}
				if (depth > 0) j++;
			}
			if (depth > 0) break; // incomplete trailing {expr
			const expr = rawJsx.slice(i + 1, j).trim();
			if (expr && !expr.startsWith("/*")) {
				stack[stack.length - 1]!.children.push({ type: "expr", expr });
			}
			i = j + 1;
			continue;
		}

		if (ch === "<") {
			if (rawJsx[i + 1] === "/") {
				const end = rawJsx.indexOf(">", i + 2);
				if (end === -1) break; // incomplete closing tag
				const closeTag = rawJsx.slice(i + 2, end).trim();
				for (let s = stack.length - 1; s >= 1; s--) {
					if (stack[s]!.tag === closeTag) {
						stack.length = s;
						break;
					}
				}
				i = end + 1;
				continue;
			}

			// HTML comment <!-- ... -->
			if (rawJsx.startsWith("<!--", i)) {
				const end = rawJsx.indexOf("-->", i + 4);
				if (end === -1) break;
				i = end + 3;
				continue;
			}

			const end = findTagEnd(rawJsx, i);
			if (end === -1) break; // incomplete trailing opening tag — drop cleanly!

			const inside = rawJsx.slice(i + 1, end).trim();
			const selfClosing = inside.endsWith("/");
			const body = selfClosing ? inside.slice(0, -1).trim() : inside;
			const spaceIdx = body.search(/\s/);
			const tag = spaceIdx === -1 ? body : body.slice(0, spaceIdx);
			const attrStr = spaceIdx === -1 ? "" : body.slice(spaceIdx + 1);

			if (!/^[A-Za-z][A-Za-z0-9]*$/.test(tag)) {
				stack[stack.length - 1]!.children.push({ type: "text", value: "<" });
				i++;
				continue;
			}

			const parent = stack[stack.length - 1]!;
			const props = parseAttrs(attrStr);
			const explicitKey =
				props.key?.kind === "lit" && typeof props.key.value === "string"
					? props.key.value
					: props.id?.kind === "lit" && typeof props.id.value === "string"
						? props.id.value
						: null;
			const id = explicitKey ? `${parent.id}/${tag}@${explicitKey}` : nextId(parent, tag);
			const node: ElementNode = { type: "element", tag, id, props, children: [] };
			parent.children.push(node);

			if (!selfClosing && !VOID_TAGS.has(tag)) {
				stack.push(node);
			}
			i = end + 1;
			continue;
		}

		let j = i;
		while (j < rawJsx.length && rawJsx[j] !== "<" && rawJsx[j] !== "{") j++;
		const text = decodeEntities(rawJsx.slice(i, j));
		if (text && !/^\s*$/.test(text)) {
			stack[stack.length - 1]!.children.push({ type: "text", value: text });
		}
		i = j;
	}

	return {
		derived,
		root,
		autoClosedCount: Math.max(0, stack.length - 1),
	};
};

export const computeScope = (compiled: CompiledJsx, bindings: Scope = {}): Scope => {
	const scope: Scope = { ...bindings };
	for (const d of compiled.derived) {
		scope[d.name] = evalExpr(d.expr, scope);
	}
	return scope;
};
