/**
 * Zero-dependency ANSI-aware Unicode text width, truncation, and wrapping utilities.
 * Keeps the core ink-ui / Plot renderer completely decoupled from any specific TUI host.
 */

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

const segmenter =
	typeof Intl !== "undefined" && "Segmenter" in Intl
		? new Intl.Segmenter(undefined, { granularity: "grapheme" })
		: null;

export const stripAnsi = (s: string): string => s.replace(ANSI_RE, "");

export const splitGraphemes = (text: string): string[] => {
	if (!segmenter) return [...text];
	const out: string[] = [];
	for (const seg of segmenter.segment(text)) out.push(seg.segment);
	return out;
};

const isFullwidthCodePoint = (cp: number): boolean => {
	if (cp < 0x1100) return false;
	return (
		(cp >= 0x1100 && cp <= 0x115f) ||
		cp === 0x2329 ||
		cp === 0x232a ||
		(cp >= 0x2e80 && cp <= 0x3247 && cp !== 0x303f) ||
		(cp >= 0x3250 && cp <= 0x4dbf) ||
		(cp >= 0x4e00 && cp <= 0xa4c6) ||
		(cp >= 0xa960 && cp <= 0xa97c) ||
		(cp >= 0xac00 && cp <= 0xd7a3) ||
		(cp >= 0xf900 && cp <= 0xfaff) ||
		(cp >= 0xfe10 && cp <= 0xfe19) ||
		(cp >= 0xfe30 && cp <= 0xfe6b) ||
		(cp >= 0xff01 && cp <= 0xff60) ||
		(cp >= 0xffe0 && cp <= 0xffe6) ||
		(cp >= 0x1b000 && cp <= 0x1b001) ||
		(cp >= 0x1f200 && cp <= 0x1f251) ||
		(cp >= 0x20000 && cp <= 0x3fffd)
	);
};

const isEmojiPresentation = (grapheme: string): boolean => {
	if (grapheme.includes("\u200d") || grapheme.includes("\ufe0f")) return true;
	const cp = grapheme.codePointAt(0) ?? 0;
	return (cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x1f1e6 && cp <= 0x1f1ff);
};

const isZeroWidth = (cp: number): boolean =>
	cp === 0x200b ||
	cp === 0x200c ||
	cp === 0x200d ||
	cp === 0xfe0e ||
	cp === 0xfe0f ||
	(cp >= 0x0300 && cp <= 0x036f) ||
	(cp >= 0x1ab0 && cp <= 0x1aff) ||
	(cp >= 0x1dc0 && cp <= 0x1dff) ||
	(cp >= 0x20d0 && cp <= 0x20ff) ||
	(cp >= 0xfe20 && cp <= 0xfe2f);

export const graphemeWidth = (g: string): number => {
	if (!g) return 0;
	if (g.length === 1) {
		const c = g.charCodeAt(0);
		if (c >= 0x20 && c < 0x7f) return 1;
		if (c < 0x20 || c === 0x7f) return 0;
	}
	const cp = g.codePointAt(0) ?? 0;
	if (isZeroWidth(cp)) return 0;
	if (isFullwidthCodePoint(cp) || isEmojiPresentation(g)) return 2;
	return 1;
};

export const visibleWidth = (str: string): number => {
	if (!str) return 0;
	const plain = str.includes("\x1b") ? stripAnsi(str) : str;
	let w = 0;
	for (const g of splitGraphemes(plain)) {
		w += graphemeWidth(g);
	}
	return w;
};

export const truncateToWidth = (str: string, maxWidth: number, ellipsis = ""): string => {
	if (maxWidth <= 0) return "";
	if (visibleWidth(str) <= maxWidth) return str;

	const ellW = visibleWidth(ellipsis);
	const budget = Math.max(0, maxWidth - ellW);

	if (!str.includes("\x1b")) {
		let out = "";
		let w = 0;
		for (const g of splitGraphemes(str)) {
			const gw = graphemeWidth(g);
			if (w + gw > budget) break;
			out += g;
			w += gw;
		}
		return out + (ellW <= maxWidth ? ellipsis : "");
	}

	// ANSI-preserving truncation
	let out = "";
	let w = 0;
	let i = 0;
	let sawAnsi = false;
	while (i < str.length) {
		if (str[i] === "\x1b" && str[i + 1] === "[") {
			const m = str.slice(i).match(/^\x1b\[[0-9;?]*[ -/]*[@-~]/);
			if (m) {
				out += m[0];
				i += m[0].length;
				sawAnsi = true;
				continue;
			}
		}
		// Read next chunk up to next ESC
		const nextEsc = str.indexOf("\x1b", i);
		const chunk = nextEsc === -1 ? str.slice(i) : str.slice(i, nextEsc);
		i = nextEsc === -1 ? str.length : nextEsc;

		let stopped = false;
		for (const g of splitGraphemes(chunk)) {
			const gw = graphemeWidth(g);
			if (w + gw > budget) {
				stopped = true;
				break;
			}
			out += g;
			w += gw;
		}
		if (stopped) break;
	}
	if (ellW <= maxWidth && ellipsis) out += ellipsis;
	if (sawAnsi) out += "\x1b[0m";
	return out;
};

export const wrapText = (text: string, maxWidth: number): string[] => {
	const w = Math.max(1, Math.floor(maxWidth));
	const out: string[] = [];

	for (const para of text.split("\n")) {
		if (!para) {
			out.push("");
			continue;
		}
		const words = para.split(" ");
		let cur = "";
		let curW = 0;

		const pushHardWrapped = (word: string) => {
			let seg = "";
			let segW = 0;
			for (const g of splitGraphemes(word)) {
				const gw = graphemeWidth(g);
				if (segW + gw > w && seg) {
					out.push(seg);
					seg = g;
					segW = gw;
				} else {
					seg += g;
					segW += gw;
				}
			}
			cur = seg;
			curW = segW;
		};

		for (const word of words) {
			const ww = visibleWidth(word);
			if (!cur) {
				if (ww <= w) {
					cur = word;
					curW = ww;
				} else {
					pushHardWrapped(word);
				}
			} else if (curW + 1 + ww <= w) {
				cur += ` ${word}`;
				curW += 1 + ww;
			} else {
				out.push(cur);
				if (ww <= w) {
					cur = word;
					curW = ww;
				} else {
					cur = "";
					curW = 0;
					pushHardWrapped(word);
				}
			}
		}
		if (cur || words.length === 0) out.push(cur);
	}
	return out.length > 0 ? out : [""];
};
