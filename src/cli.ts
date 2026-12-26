#!/usr/bin/env node
/**
 * ansiplot CLI & Docs Exporter (zero host runtime required).
 *
 * Usage:
 *   ansiplot gallery                       # Print full truecolor ANSI gallery to terminal
 *   ansiplot gallery --list                # List all gallery IDs & categories
 *   ansiplot gallery --filter box          # Render matching gallery items
 *   ansiplot gallery --width 76            # Set column width
 *   ansiplot gallery --export ./docs       # Export crisp SVGs + GALLERY.md for GitHub/OSS
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderJsx } from "./core/layout.ts";
import { GALLERY, type GalleryCategory } from "./gallery.ts";

const args = process.argv.slice(2);
const flagVal = (name: string): string | undefined => {
	const i = args.indexOf(name);
	return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
};

const filter = (flagVal("--filter") ?? "").toLowerCase();
const width = Math.max(40, Math.min(140, Number(flagVal("--width") ?? 76) || 76));
const exportDir = flagVal("--export");
const listOnly = args.includes("--list");
const light = args.includes("--light");

const items = filter
	? GALLERY.filter(
			(g) =>
				g.id.toLowerCase().includes(filter) ||
				g.title.toLowerCase().includes(filter) ||
				g.category.toLowerCase().includes(filter),
		)
	: GALLERY;

if (listOnly) {
	for (const g of items) {
		console.log(`${g.id.padEnd(24)} [${g.category}]  ${g.title}`);
	}
	process.exit(0);
}

if (exportDir) {
	const imgDir = join(exportDir, "gallery");
	mkdirSync(imgDir, { recursive: true });

	const byCat = new Map<GalleryCategory, typeof items>();
	for (const item of items) {
		const arr = byCat.get(item.category) ?? [];
		arr.push(item);
		byCat.set(item.category, arr);
	}

	const md: string[] = [
		"# ansiplot Visualization Gallery",
		"",
		`All **${items.length}** examples below are auto-generated directly from [\`src/gallery.ts\`](../src/gallery.ts) (our single source of truth that also powers \`/ui gallery\`, \`ansiplot gallery\`, and \`npm test\`).`,
		"",
	];

	for (const [cat, catItems] of byCat.entries()) {
		md.push(`## ${cat}`, "");
		for (const item of catItems) {
			const res = renderJsx(item.jsx, {
				width,
				id: item.id,
				theme: light ? { appearance: "light" } : undefined,
			});
			const svgFile = `${item.id}.svg`;
			const svg = res.buffer.toSvg(light ? { bg: "#f8fafc", fg: "#0f172a" } : { bg: "#0e141b", fg: "#f5e8c8" });
			writeFileSync(join(imgDir, svgFile), svg, "utf8");

			md.push(
				`### ${item.title}`,
				"",
				item.description,
				"",
				`![${item.title}](./gallery/${svgFile})`,
				"",
				"<details>",
				"<summary>JSX Source</summary>",
				"",
				"```jsx",
				item.jsx.trim(),
				"```",
				"",
				"</details>",
				"",
			);
		}
	}

	const mdPath = join(exportDir, "GALLERY.md");
	writeFileSync(mdPath, md.join("\n"), "utf8");
	console.log(`Exported ${items.length} SVGs to ${imgDir} and wrote ${mdPath}`);
	process.exit(0);
}

// Terminal truecolor ANSI showcase
for (const item of items) {
	const res = renderJsx(item.jsx, {
		width,
		id: item.id,
		theme: light ? { appearance: "light" } : undefined,
	});
	console.log(`\n\x1b[1m◆ [${item.category}] ${item.title}\x1b[0m \x1b[2m(${item.id})\x1b[0m`);
	console.log(`\x1b[2m${item.description}\x1b[0m`);
	console.log(res.lines.join("\n"));
}
