# Changelog

## [0.1.0] - 2026-12-26

### Added
- Standalone core renderer (`ansiplot`) with a single runtime dependency (`yoga-layout`) and zero host TUI coupling.
- Observable Plot–inspired `<Plot>` Grammar of Graphics engine with shared scales (`linear`, `log`, `symlog`, `band`, `point`, `categorical`, `sequential`, `diverging`, `threshold`), 1-2-5 nice ticks, and `fx`/`fy` small-multiple facets.
- Composable marks: `<LineY>`, `<AreaY>`, `<BarX>`, `<BarY>`, `<RectY>`, `<RectX>`, `<Rect>`, `<Dot>`, `<BoxX>`, `<BoxY>`, `<Cell>`, `<RuleX>`, `<RuleY>`, `<TickX>`, `<TickY>`, `<Link>`, `<TextMark>`.
- Declarative transforms: `binX`/`binY`, `groupX`/`groupY`, `stack` (`zero`/`normalize`/`center`), `window`, and `sort`.
- Streaming prefix-safe auto-closing JSX compiler (`compileStreamingJsx`) + zero-capability pure expression sandbox (`evalExpr`).
- Pixel-aligned ANSI SVG export (`CellBuffer.toSvg()`) + True High-DPI Vector `<Plot>` SVG renderer (`renderJsxToHdSvg`) + Kitty Graphics Protocol encoder (`encodeKittyImage`).
- 22-archetype single-source-of-truth Gallery (`src/gallery.ts`) powering `npm test`, `ansiplot gallery`, `docs/GALLERY.md`, and `/ui gallery`.
- Pi package adapter (`./pi`) + on-demand `skills/ansiplot/SKILL.md` (zero auto-injected system prompt), registering the streaming `ui` tool (ANSI + `hd: true` Retina Kitty), `/ui gallery`, and `Alt+U`.
