/**
 * ansiplot — Streaming JSX, Yoga Flexbox & Observable Plot–inspired Grammar of Graphics for terminals.
 * Zero React, zero browser, single runtime dependency (yoga-layout).
 */

export { CellBuffer, type CellStyle } from "./core/buffer.ts";
export { BrailleGrid, HalfBlockGrid, renderSmoothBar, renderSparklineString } from "./core/canvas.ts";
export {
	computeKittyRows,
	detectKittySupport,
	encodeKittyImage,
	readPngDimensions,
	svgToPng,
	type KittyEncodeOptions,
	type PngResult,
	type RasterizeOptions,
} from "./core/kitty.ts";
export {
	compileStreamingJsx,
	computeScope,
	type AstNode,
	type CompiledJsx,
	type DerivedDecl,
	type ElementNode,
} from "./core/compiler.ts";
export { evalExpr, formatExprVal, type Scope } from "./core/expr.ts";
export { renderCompiledToLines, renderJsx, type RenderResult } from "./core/layout.ts";
export {
	DEFAULT_DARK_PALETTE,
	DEFAULT_LIGHT_PALETTE,
	getThemePalette,
	resolveColor,
	type BorderStyleName,
	type ResolvedStyle,
	type ThemeInput,
	type ThemePalette,
} from "./core/style.ts";
export { stripAnsi, truncateToWidth, visibleWidth, wrapText } from "./core/text.ts";
export { GALLERY, type GalleryCategory, type GalleryItem } from "./gallery.ts";
export { renderJsxToHdSvg, renderPlotElementToHdSvg, renderPlotHdSvg, type HdSvgOptions } from "./plot/hd-svg.ts";
export { planPlot, type PlotPlan, type PreparedMark } from "./plot/plan.ts";
export { paintPlot, type PlotMarkInput, type PlotRenderOptions } from "./plot/render.ts";
export {
	createBandScale,
	createColorScale,
	createContinuousScale,
	createPointScale,
	formatSingleValue,
	formatTickSet,
	formatTimeTicks,
	generateLinearTicks,
	generateLogTicks,
	generateTimeTicks,
	isTimeSeriesValues,
	niceDomain,
	parseTimeValue,
	type BandScale,
	type ColorScale,
	type ColorScaleConfig,
	type ContinuousScale,
	type PointScale,
	type PositionScale,
	type PositionScaleConfig,
} from "./plot/scales.ts";
export {
	applyBin,
	applyGroup,
	applyWindow,
	computeBoxStats,
	computeStack,
	normalizeRows,
	resolveChannel,
	sortOrdinalDomain,
	type BoxStats,
	type ReducerName,
	type Row,
} from "./plot/transforms.ts";
