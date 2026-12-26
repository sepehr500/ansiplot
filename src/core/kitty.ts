/**
 * Kitty Graphics Protocol encoder & high-DPI SVG → PNG rasterizer.
 * Enables Retina inline plotting in Ghostty, Herdr (libghostty), Kitty, WezTerm, and Konsole,
 * with graceful fallback to ANSI/Unicode everywhere else.
 */

import { spawnSync } from "node:child_process";

export interface KittyEncodeOptions {
	/** Target display width in terminal columns. */
	cols?: number;
	/** Target display height in terminal rows. */
	rows?: number;
	/** Suppress terminal OK responses (default: true -> q=2). */
	quiet?: boolean;
	/** Optional numeric image ID for reuse/replacement. */
	id?: number;
	/** Optional chunk size in base64 bytes (default: 4096 per Kitty spec). */
	chunkSize?: number;
}

export interface RasterizeOptions {
	/** Device pixel ratio / zoom multiplier (default: 2 for crisp Retina rendering). */
	scale?: number;
	/** Optional explicit output pixel width. */
	width?: number;
}

export interface PngResult {
	data: Uint8Array;
	width: number;
	height: number;
}

/** Detect whether the current terminal supports the Kitty Graphics Protocol. */
export const detectKittySupport = (env: Record<string, string | undefined> = process.env): boolean => {
	if (env.ANSIPLOT_KITTY === "1") return true;
	if (env.ANSIPLOT_KITTY === "0") return false;
	if (env.KITTY_WINDOW_ID) return true;
	if (env.GHOSTTY_RESOURCES_DIR) return true;
	if (env.WEZTERM_PANE) return true;
	if (env.KONSOLE_VERSION) return true;
	const prog = (env.TERM_PROGRAM ?? "").toLowerCase();
	if (prog.includes("ghostty") || prog.includes("kitty") || prog.includes("wezterm")) return true;
	const term = (env.TERM ?? "").toLowerCase();
	if (term.includes("kitty") || term.includes("ghostty")) return true;
	return false;
};

/** Parse width & height from PNG IHDR header (bytes 16..24, big-endian). */
export const readPngDimensions = (png: Uint8Array): { width: number; height: number } => {
	if (png.length < 24 || png[0] !== 0x89 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) {
		return { width: 0, height: 0 };
	}
	const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
	return {
		width: view.getUint32(16, false),
		height: view.getUint32(20, false),
	};
};

/**
 * Rasterize an SVG string to a Retina PNG buffer using an installed SVG rasterizer
 * (`rsvg-convert`, `resvg`, or ImageMagick `magick`).
 * Returns `null` if no SVG rasterizer binary is available on PATH.
 */
export const svgToPng = (svg: string, opts: RasterizeOptions = {}): PngResult | null => {
	const scale = Math.max(1, Math.min(4, opts.scale ?? 2));

	// 1. rsvg-convert (fastest, ~12-20ms, standard on Linux/macOS)
	const rsvgArgs = opts.width ? ["-w", String(Math.round(opts.width))] : ["-z", String(scale)];
	const rsvg = spawnSync("rsvg-convert", rsvgArgs, {
		input: svg,
		maxBuffer: 32 * 1024 * 1024,
	});
	if (rsvg.status === 0 && rsvg.stdout && rsvg.stdout.length > 24) {
		const data = new Uint8Array(rsvg.stdout.buffer, rsvg.stdout.byteOffset, rsvg.stdout.byteLength);
		const dims = readPngDimensions(data);
		if (dims.width > 0 && dims.height > 0) return { data, ...dims };
	}

	// 2. resvg CLI (Rust SVG renderer)
	const resvgArgs = opts.width ? ["--width", String(Math.round(opts.width)), "-", "-c"] : ["--zoom", String(scale), "-", "-c"];
	const resvg = spawnSync("resvg", resvgArgs, {
		input: svg,
		maxBuffer: 32 * 1024 * 1024,
	});
	if (resvg.status === 0 && resvg.stdout && resvg.stdout.length > 24) {
		const data = new Uint8Array(resvg.stdout.buffer, resvg.stdout.byteOffset, resvg.stdout.byteLength);
		const dims = readPngDimensions(data);
		if (dims.width > 0 && dims.height > 0) return { data, ...dims };
	}

	// 3. ImageMagick `magick`
	const magick = spawnSync("magick", ["-background", "none", "-density", String(Math.round(96 * scale)), "svg:-", "png:-"], {
		input: svg,
		maxBuffer: 32 * 1024 * 1024,
	});
	if (magick.status === 0 && magick.stdout && magick.stdout.length > 24) {
		const data = new Uint8Array(magick.stdout.buffer, magick.stdout.byteOffset, magick.stdout.byteLength);
		const dims = readPngDimensions(data);
		if (dims.width > 0 && dims.height > 0) return { data, ...dims };
	}

	return null;
};

/**
 * Encode raw PNG bytes into chunked Kitty Graphics Protocol APC escape sequences
 * (`\x1b_Ga=T,f=100,...;<base64>\x1b\\`).
 */
export const encodeKittyImage = (png: Uint8Array, opts: KittyEncodeOptions = {}): string => {
	const b64 = Buffer.from(png.buffer, png.byteOffset, png.byteLength).toString("base64");
	const chunkSize = Math.max(256, opts.chunkSize ?? 4096);
	const quiet = opts.quiet !== false ? 2 : 0;

	const headerParts = ["a=T", "f=100", "t=d"];
	if (quiet > 0) headerParts.push(`q=${quiet}`);
	if (opts.id !== undefined) headerParts.push(`i=${Math.floor(opts.id)}`);
	if (opts.cols !== undefined && opts.cols > 0) headerParts.push(`c=${Math.floor(opts.cols)}`);
	if (opts.rows !== undefined && opts.rows > 0) headerParts.push(`r=${Math.floor(opts.rows)}`);

	if (b64.length <= chunkSize) {
		return `\x1b_G${headerParts.join(",")};${b64}\x1b\\`;
	}

	const chunks: string[] = [];
	for (let i = 0; i < b64.length; i += chunkSize) {
		const slice = b64.slice(i, i + chunkSize);
		const more = i + chunkSize < b64.length ? 1 : 0;
		if (i === 0) {
			chunks.push(`\x1b_G${headerParts.join(",")},m=${more};${slice}\x1b\\`);
		} else {
			chunks.push(`\x1b_Gm=${more};${slice}\x1b\\`);
		}
	}
	return chunks.join("");
};

/**
 * Compute terminal row height for an image placed across `cols` terminal columns
 * assuming typical monospace cell aspect ratio (~9×18 px).
 */
export const computeKittyRows = (
	imgWidth: number,
	imgHeight: number,
	cols: number,
	cellWidthPx = 9,
	cellHeightPx = 18,
): number => {
	if (imgWidth <= 0 || imgHeight <= 0 || cols <= 0) return 10;
	const targetPxW = cols * cellWidthPx;
	const targetPxH = (imgHeight / imgWidth) * targetPxW;
	return Math.max(2, Math.ceil(targetPxH / cellHeightPx));
};
