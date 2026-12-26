/**
 * Zero-capability recursive-descent expression sandbox for streaming ansiplot JSX.
 * Pure & stateless: no eval(), no Function(), no globalThis, no host I/O.
 */

export type ExprVal = unknown;
export type Scope = Record<string, ExprVal>;

type TokKind = "num" | "str" | "tpl" | "ident" | "op" | "punct" | "eof";
interface Token {
	kind: TokKind;
	value: unknown;
}

const MULTI_OPS = new Set(["===", "!==", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "=>", "..."]);
const SINGLE_OPS = new Set(["+", "-", "*", "/", "%", "<", ">", "!", "?", ":"]);
const PUNCT = new Set(["(", ")", "[", "]", "{", "}", ",", ".", ";"]);

const tokenize = (src: string): Token[] => {
	const tokens: Token[] = [];
	let i = 0;
	while (i < src.length) {
		const ch = src[i]!;
		if (/\s/.test(ch)) {
			i++;
			continue;
		}
		if (ch === "/" && src[i + 1] === "/") {
			const nl = src.indexOf("\n", i + 2);
			i = nl === -1 ? src.length : nl + 1;
			continue;
		}
		if (ch === "/" && src[i + 1] === "*") {
			const end = src.indexOf("*/", i + 2);
			i = end === -1 ? src.length : end + 2;
			continue;
		}
		if (ch === "`") {
			i++;
			const parts: Array<{ type: "lit" | "expr"; value: string }> = [];
			let lit = "";
			while (i < src.length && src[i] !== "`") {
				if (src[i] === "\\" && i + 1 < src.length) {
					i++;
					lit += src[i] === "n" ? "\n" : src[i] === "t" ? "\t" : src[i]!;
					i++;
				} else if (src[i] === "$" && src[i + 1] === "{") {
					if (lit) {
						parts.push({ type: "lit", value: lit });
						lit = "";
					}
					i += 2;
					let depth = 1;
					const start = i;
					while (i < src.length && depth > 0) {
						if (src[i] === "{") depth++;
						else if (src[i] === "}") depth--;
						if (depth > 0) i++;
					}
					parts.push({ type: "expr", value: src.slice(start, i) });
					if (src[i] === "}") i++;
				} else {
					lit += src[i++]!;
				}
			}
			if (lit) parts.push({ type: "lit", value: lit });
			if (src[i] === "`") i++;
			tokens.push({ kind: "tpl", value: parts });
			continue;
		}
		if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
			const start = i;
			while (i < src.length && /[0-9.]/.test(src[i]!)) i++;
			if (src[i] === "e" || src[i] === "E") {
				i++;
				if (src[i] === "+" || src[i] === "-") i++;
				while (i < src.length && /[0-9]/.test(src[i]!)) i++;
			}
			tokens.push({ kind: "num", value: src.slice(start, i) });
			continue;
		}
		if (ch === "'" || ch === '"') {
			const q = ch;
			i++;
			let out = "";
			while (i < src.length && src[i] !== q) {
				if (src[i] === "\\" && i + 1 < src.length) {
					i++;
					out += src[i] === "n" ? "\n" : src[i] === "t" ? "\t" : src[i]!;
				} else {
					out += src[i]!;
				}
				i++;
			}
			if (src[i] === q) i++;
			tokens.push({ kind: "str", value: out });
			continue;
		}
		if (/[a-zA-Z_$]/.test(ch)) {
			const start = i;
			while (i < src.length && /[a-zA-Z0-9_$]/.test(src[i]!)) i++;
			tokens.push({ kind: "ident", value: src.slice(start, i) });
			continue;
		}
		const tri = src.slice(i, i + 3);
		if (MULTI_OPS.has(tri)) {
			tokens.push({ kind: "op", value: tri });
			i += 3;
			continue;
		}
		const duo = src.slice(i, i + 2);
		if (MULTI_OPS.has(duo)) {
			tokens.push({ kind: "op", value: duo });
			i += 2;
			continue;
		}
		if (SINGLE_OPS.has(ch)) {
			tokens.push({ kind: "op", value: ch });
			i++;
			continue;
		}
		if (PUNCT.has(ch)) {
			tokens.push({ kind: "punct", value: ch });
			i++;
			continue;
		}
		i++;
	}
	tokens.push({ kind: "eof", value: "" });
	return tokens;
};

const num = (v: unknown, fb = 0): number => {
	const n = typeof v === "number" ? v : Number(v);
	return Number.isFinite(n) ? n : fb;
};

const BUILTINS: Record<string, (...args: unknown[]) => unknown> = {
	abs: (x) => Math.abs(num(x)),
	round: (x, d) => {
		const n = num(x);
		if (d === undefined) return Math.round(n);
		const p = 10 ** Math.max(0, Math.min(6, Math.round(num(d))));
		return Math.round(n * p) / p;
	},
	fixed: (x, d = 1) => num(x).toFixed(Math.max(0, Math.min(6, Math.round(num(d))))),
	floor: (x) => Math.floor(num(x)),
	ceil: (x) => Math.ceil(num(x)),
	min: (...xs) => Math.min(...xs.map((x) => num(x))),
	max: (...xs) => Math.max(...xs.map((x) => num(x))),
	clamp: (x, lo, hi) => Math.max(num(lo), Math.min(num(hi), num(x))),
	lerp: (a, b, t) => num(a) + (num(b) - num(a)) * num(t),
	map: (x, a, b, c, d) => {
		const span = num(b) - num(a);
		const t = span === 0 ? 0 : (num(x) - num(a)) / span;
		return num(c) + (num(d) - num(c)) * t;
	},
	sin: (x) => Math.sin(num(x)),
	cos: (x) => Math.cos(num(x)),
	tan: (x) => Math.tan(num(x)),
	log: (x) => Math.log(Math.max(1e-9, num(x))),
	log10: (x) => Math.log10(Math.max(1e-9, num(x))),
	exp: (x) => Math.exp(num(x)),
	sign: (x) => Math.sign(num(x)),
	sqrt: (x) => Math.sqrt(Math.max(0, num(x))),
	pow: (a, b) => Math.pow(num(a), num(b)),
	sum: (arr) => (Array.isArray(arr) ? arr.reduce((a, b) => num(a) + num(b), 0) : 0),
	mean: (arr) => (Array.isArray(arr) && arr.length > 0 ? (arr.reduce((a, b) => num(a) + num(b), 0) as number) / arr.length : 0),
	median: (arr) => {
		if (!Array.isArray(arr) || arr.length === 0) return 0;
		const s = arr.map((x) => num(x)).sort((a, b) => a - b);
		const m = Math.floor(s.length / 2);
		return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
	},
	range: (a, b, step) => {
		const start = b === undefined ? 0 : num(a);
		const stop = b === undefined ? num(a) : num(b);
		const st = step === undefined ? (start <= stop ? 1 : -1) : num(step);
		if (st === 0) return [];
		const out: number[] = [];
		for (let v = start; (st > 0 ? v < stop : v > stop) && out.length < 250; v += st) {
			out.push(Math.round(v * 1e9) / 1e9);
		}
		return out;
	},
	Number: (x) => num(x),
	String: (x) => String(x ?? ""),
	Boolean: (x) => Boolean(x),
	fmt: (x, d = 0) =>
		num(x).toLocaleString("en-US", {
			minimumFractionDigits: Math.max(0, Math.min(4, Math.round(num(d)))),
			maximumFractionDigits: Math.max(0, Math.min(4, Math.round(num(d)))),
		}),
};

const CONSTANTS: Record<string, unknown> = {
	PI: Math.PI,
	E: Math.E,
	true: true,
	false: false,
	null: null,
	undefined: undefined,
};

export const formatExprVal = (v: unknown): string => {
	if (v === null || v === undefined) return "";
	if (typeof v === "number") {
		if (!Number.isFinite(v)) return "0";
		return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
	}
	if (typeof v === "boolean") return v ? "true" : "false";
	return String(v);
};

export const evalExpr = (src: string, scope: Scope = {}): unknown => {
	if (!src || !src.trim()) return undefined;
	return evalTokens(tokenize(src), scope);
};

const evalTokens = (tokens: Token[], scope: Scope = {}, callDepth = 0): unknown => {
	let pos = 0;

	const peek = (offset = 0): Token => tokens[pos + offset] ?? { kind: "eof", value: "" };
	const consume = (): Token => tokens[pos++] ?? { kind: "eof", value: "" };
	const match = (kind: TokKind, value?: string): boolean => {
		const t = peek();
		if (t.kind !== kind) return false;
		if (value !== undefined && t.value !== value) return false;
		pos++;
		return true;
	};

	const tryParseArrow = (): ((...args: unknown[]) => unknown) | null => {
		const saved = pos;
		let params: string[] | null = null;

		if (peek().kind === "ident" && peek(1).kind === "op" && peek(1).value === "=>") {
			params = [String(consume().value)];
			consume(); // =>
		} else if (peek().kind === "punct" && peek().value === "(") {
			let scan = pos + 1;
			const names: string[] = [];
			let ok = true;
			if (!(tokens[scan]?.kind === "punct" && tokens[scan]?.value === ")")) {
				while (scan < tokens.length) {
					if (tokens[scan]?.kind !== "ident") {
						ok = false;
						break;
					}
					names.push(String(tokens[scan]!.value));
					scan++;
					if (tokens[scan]?.kind === "punct" && tokens[scan]?.value === ",") {
						scan++;
						continue;
					}
					break;
				}
			}
			if (ok && tokens[scan]?.kind === "punct" && tokens[scan]?.value === ")" && tokens[scan + 1]?.kind === "op" && tokens[scan + 1]?.value === "=>") {
				params = names;
				pos = scan + 2;
			}
		}

		if (!params) {
			pos = saved;
			return null;
		}

		// Capture body tokens up to top-level delimiter (',', ')', ']', '}', ';', 'eof')
		const bodyStart = pos;
		let depth = 0;
		while (pos < tokens.length) {
			const t = tokens[pos]!;
			if (t.kind === "eof") break;
			if (t.kind === "punct" && (t.value === "(" || t.value === "[" || t.value === "{")) {
				depth++;
			} else if (t.kind === "punct" && (t.value === ")" || t.value === "]" || t.value === "}")) {
				if (depth === 0) break;
				depth--;
			} else if (depth === 0 && t.kind === "punct" && (t.value === "," || t.value === ";")) {
				break;
			}
			pos++;
		}
		const bodyTokens = [...tokens.slice(bodyStart, pos), { kind: "eof" as const, value: "" }];
		const capturedParams = params;
		return (...args: unknown[]) => {
			if (callDepth >= 32) return undefined;
			const localScope: Scope = { ...scope };
			for (let i = 0; i < capturedParams.length; i++) {
				localScope[capturedParams[i]!] = args[i];
			}
			return evalTokens(bodyTokens, localScope, callDepth + 1);
		};
	};

	const parseTernary = (): unknown => {
		const arrow = tryParseArrow();
		if (arrow) return arrow;
		const cond = parseOr();
		if (match("op", "?")) {
			const a = parseTernary();
			if (match("op", ":")) {
				const b = parseTernary();
				return cond ? a : b;
			}
			return cond ? a : undefined;
		}
		return cond;
	};

	const parseOr = (): unknown => {
		let left = parseAnd();
		while (peek().kind === "op" && (peek().value === "||" || peek().value === "??")) {
			const op = String(consume().value);
			const right = parseAnd();
			left = op === "??" ? (left !== null && left !== undefined ? left : right) : left ? left : right;
		}
		return left;
	};

	const parseAnd = (): unknown => {
		let left = parseEq();
		while (match("op", "&&")) {
			const right = parseEq();
			left = left ? right : left;
		}
		return left;
	};

	const parseEq = (): unknown => {
		let left = parseCmp();
		while (
			peek().kind === "op" &&
			(peek().value === "==" || peek().value === "===" || peek().value === "!=" || peek().value === "!==")
		) {
			const op = String(consume().value);
			const right = parseCmp();
			left = op.startsWith("=") ? left === right : left !== right;
		}
		return left;
	};

	const parseCmp = (): unknown => {
		let left = parseAdd();
		while (
			peek().kind === "op" &&
			(peek().value === "<" || peek().value === "<=" || peek().value === ">" || peek().value === ">=")
		) {
			const op = String(consume().value);
			const right = parseAdd();
			const a = num(left);
			const b = num(right);
			left = op === "<" ? a < b : op === "<=" ? a <= b : op === ">" ? a > b : a >= b;
		}
		return left;
	};

	const parseAdd = (): unknown => {
		let left = parseMul();
		while (peek().kind === "op" && (peek().value === "+" || peek().value === "-")) {
			const op = String(consume().value);
			const right = parseMul();
			if (op === "+") {
				left =
					typeof left === "string" || typeof right === "string"
						? `${left ?? ""}${right ?? ""}`
						: num(left) + num(right);
			} else {
				left = num(left) - num(right);
			}
		}
		return left;
	};

	const parseMul = (): unknown => {
		let left = parseUnary();
		while (peek().kind === "op" && (peek().value === "*" || peek().value === "/" || peek().value === "%")) {
			const op = String(consume().value);
			const right = parseUnary();
			const a = num(left);
			const b = num(right);
			if (op === "*") left = a * b;
			else if (op === "/") left = b === 0 ? 0 : a / b;
			else left = b === 0 ? 0 : a % b;
		}
		return left;
	};

	const parseUnary = (): unknown => {
		if (match("op", "-")) return -num(parseUnary());
		if (match("op", "+")) return +num(parseUnary());
		if (match("op", "!")) return !parseUnary();
		return parsePostfix();
	};

	const parsePostfix = (): unknown => {
		let val = parsePrimary();
		for (;;) {
			const optChain = match("op", "?.");
			if (optChain && (val === null || val === undefined)) {
				// Short-circuit optional chain segment (`?.[idx]` or `?.prop` or `?.prop(...)`)
				if (match("punct", "[")) {
					parseTernary();
					match("punct", "]");
				} else if (peek().kind === "ident") {
					consume();
					if (match("punct", "(")) parseArgs();
				}
				val = undefined;
				continue;
			}
			if (match("punct", "[")) {
				const idx = parseTernary();
				match("punct", "]");
				if (Array.isArray(val)) {
					const i = Math.floor(num(idx));
					val = val[Math.max(0, Math.min(val.length - 1, i))];
				} else if (val && typeof val === "object") {
					const rec = val as Record<string, unknown>;
					val = Object.prototype.hasOwnProperty.call(rec, String(idx)) ? rec[String(idx)] : undefined;
				} else if (typeof val === "string") {
					val = val[Math.floor(num(idx))] ?? "";
				} else {
					val = undefined;
				}
				continue;
			}
			if (optChain || match("punct", ".")) {
				const prop = consume();
				if (prop.kind !== "ident") break;
				const propName = String(prop.value);
				if (match("punct", "(")) {
					const args = parseArgs();
					if (typeof val === "number" && propName === "toFixed") {
						val = val.toFixed(Math.max(0, Math.min(6, Math.round(num(args[0], 0)))));
					} else if (typeof val === "string" && propName === "toUpperCase") {
						val = val.toUpperCase();
					} else if (typeof val === "string" && propName === "toLowerCase") {
						val = val.toLowerCase();
					} else if (Array.isArray(val) && propName === "join") {
						val = val.join(String(args[0] ?? ", "));
					} else if (Array.isArray(val) && propName === "concat") {
						val = val.concat(...args);
					} else if (Array.isArray(val) && propName === "slice") {
						val = val.slice(args[0] !== undefined ? Math.floor(num(args[0])) : undefined, args[1] !== undefined ? Math.floor(num(args[1])) : undefined);
					} else if (Array.isArray(val) && propName === "map" && typeof args[0] === "function") {
						const fn = args[0] as (v: unknown, i: number) => unknown;
						val = val.slice(0, 500).map((item, idx) => fn(item, idx));
					} else if (Array.isArray(val) && propName === "filter" && typeof args[0] === "function") {
						const fn = args[0] as (v: unknown, i: number) => unknown;
						val = val.slice(0, 500).filter((item, idx) => Boolean(fn(item, idx)));
					} else if (Array.isArray(val) && propName === "flatMap" && typeof args[0] === "function") {
						const fn = args[0] as (v: unknown, i: number) => unknown;
						val = val.slice(0, 500).flatMap((item, idx) => {
							const r = fn(item, idx);
							return Array.isArray(r) ? r : [r];
						});
					} else if (Array.isArray(val) && propName === "reduce" && typeof args[0] === "function") {
						const fn = args[0] as (acc: unknown, v: unknown, i: number) => unknown;
						const items = val.slice(0, 500);
						if (args.length >= 2) {
							let acc = args[1];
							for (let idx = 0; idx < items.length; idx++) acc = fn(acc, items[idx], idx);
							val = acc;
						} else if (items.length > 0) {
							let acc = items[0];
							for (let idx = 1; idx < items.length; idx++) acc = fn(acc, items[idx], idx);
							val = acc;
						} else {
							val = undefined;
						}
					} else if (Array.isArray(val) && propName === "find" && typeof args[0] === "function") {
						const fn = args[0] as (v: unknown, i: number) => unknown;
						val = val.slice(0, 500).find((item, idx) => Boolean(fn(item, idx)));
					} else if (Array.isArray(val) && propName === "some" && typeof args[0] === "function") {
						const fn = args[0] as (v: unknown, i: number) => unknown;
						val = val.slice(0, 500).some((item, idx) => Boolean(fn(item, idx)));
					} else if (Array.isArray(val) && propName === "every" && typeof args[0] === "function") {
						const fn = args[0] as (v: unknown, i: number) => unknown;
						val = val.slice(0, 500).every((item, idx) => Boolean(fn(item, idx)));
					} else {
						val = undefined;
					}
				} else if (val && typeof val === "object" && Object.prototype.hasOwnProperty.call(val, propName)) {
					val = (val as Record<string, unknown>)[propName];
				} else if ((Array.isArray(val) || typeof val === "string") && propName === "length") {
					val = val.length;
				} else {
					val = undefined;
				}
				continue;
			}
			break;
		}
		return val;
	};

	const parsePrimary = (): unknown => {
		const t = peek();
		if (t.kind === "num") {
			consume();
			return Number(t.value);
		}
		if (t.kind === "str") {
			consume();
			return String(t.value);
		}
		if (t.kind === "tpl") {
			consume();
			const parts = t.value as Array<{ type: "lit" | "expr"; value: string }>;
			return parts.map((p) => (p.type === "lit" ? p.value : formatExprVal(evalExpr(p.value, scope)))).join("");
		}
		if (t.kind === "punct" && t.value === "(") {
			consume();
			const inner = parseTernary();
			match("punct", ")");
			return inner;
		}
		if (t.kind === "punct" && t.value === "[") {
			consume();
			const arr: unknown[] = [];
			if (!(peek().kind === "punct" && peek().value === "]")) {
				do {
					if (peek().kind === "punct" && peek().value === "]") break;
					if (match("op", "...")) {
						const spreadVal = parseTernary();
						if (Array.isArray(spreadVal)) arr.push(...spreadVal);
					} else {
						arr.push(parseTernary());
					}
				} while (match("punct", ","));
			}
			match("punct", "]");
			return arr;
		}
		if (t.kind === "punct" && t.value === "{") {
			consume();
			const obj: Record<string, unknown> = {};
			if (!(peek().kind === "punct" && peek().value === "}")) {
				do {
					if (peek().kind === "punct" && peek().value === "}") break;
					if (match("op", "...")) {
						const spreadVal = parseTernary();
						if (spreadVal && typeof spreadVal === "object" && !Array.isArray(spreadVal)) {
							Object.assign(obj, spreadVal);
						}
					} else {
						const k = consume();
						const key = String(k.value);
						if (match("op", ":")) {
							obj[key] = parseTernary();
						} else if (Object.prototype.hasOwnProperty.call(scope, key)) {
							obj[key] = scope[key];
						}
					}
				} while (match("punct", ","));
			}
			match("punct", "}");
			return obj;
		}
		if (t.kind === "ident") {
			consume();
			const name = String(t.value);
			if (name === "Math" && match("punct", ".")) {
				const m = consume();
				const mName = String(m.value);
				if (mName === "PI") return Math.PI;
				if (mName === "E") return Math.E;
				if (match("punct", "(")) {
					const args = parseArgs();
					const fn = BUILTINS[mName];
					return fn ? fn(...args) : 0;
				}
				return 0;
			}
			if (match("punct", "(")) {
				const args = parseArgs();
				if (Object.prototype.hasOwnProperty.call(scope, name) && typeof scope[name] === "function") {
					if (callDepth >= 32) return undefined;
					return (scope[name] as (...a: unknown[]) => unknown)(...args);
				}
				const fn = BUILTINS[name];
				return fn ? fn(...args) : undefined;
			}
			if (Object.prototype.hasOwnProperty.call(scope, name)) return scope[name];
			if (Object.prototype.hasOwnProperty.call(CONSTANTS, name)) return CONSTANTS[name];
			return undefined;
		}
		return undefined;
	};

	const parseArgs = (): unknown[] => {
		const args: unknown[] = [];
		if (!(peek().kind === "punct" && peek().value === ")")) {
			do {
				if (peek().kind === "punct" && peek().value === ")") break;
				args.push(parseTernary());
			} while (match("punct", ","));
		}
		match("punct", ")");
		return args;
	};

	try {
		return parseTernary();
	} catch {
		return undefined;
	}
};
