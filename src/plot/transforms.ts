/**
 * Pure functional data transforms for <Plot> (Observable Plot style):
 *   - Channel resolution (column name, constant number, array, or shorthand)
 *   - binX / binY (histograms & 1D binning, with optional grouping for stacked histograms)
 *   - groupX / groupY (categorical aggregation: count, sum, mean, median, min, max)
 *   - stackX / stackY (diverging-safe stacking with offset: zero | normalize | center)
 *   - windowY (rolling moving average / median / min / max per series)
 *   - sortDomain (ordinal sorting by channel value: "-y", "y", "-x", "x", asc/desc, limit)
 *   - computeBoxStats (Tukey quartiles, 1.5*IQR whiskers, and outliers)
 */

import { tickStep } from "./scales.ts";

export type Row = Record<string, unknown>;
export type ReducerName = "count" | "proportion" | "sum" | "mean" | "median" | "min" | "max" | "first" | "last";

export const normalizeRows = (raw: unknown): Row[] => {
	if (!Array.isArray(raw)) return [];
	return raw.map((item, idx) => {
		if (item && typeof item === "object" && !Array.isArray(item)) {
			return item as Row;
		}
		return { index: idx, value: item };
	});
};

export const isLiteralColor = (val: unknown, colorCheck: (s: string) => string | undefined): boolean => {
	if (typeof val !== "string") return false;
	return colorCheck(val) !== undefined;
};

/**
 * Resolve a channel specification against tabular rows:
 *   - number: constant for every row
 *   - array: parallel column array
 *   - string: property name on each row (returns row[name])
 *   - undefined: returns undefined array
 */
export const resolveChannel = (rows: Row[], spec: unknown, fallbackField?: string): unknown[] => {
	if (spec === undefined || spec === null) {
		if (fallbackField) return rows.map((r) => r[fallbackField]);
		return rows.map(() => undefined);
	}
	if (typeof spec === "number" || typeof spec === "boolean") {
		return rows.map(() => spec);
	}
	if (Array.isArray(spec)) {
		return rows.map((_, i) => spec[i]);
	}
	if (typeof spec === "string") {
		return rows.map((r) => r[spec]);
	}
	return rows.map(() => undefined);
};

export const reduceValues = (values: number[], reducer: ReducerName, totalCount = values.length): number => {
	if (reducer === "count") return values.length;
	if (reducer === "proportion") return totalCount > 0 ? values.length / totalCount : 0;
	const nums = values.filter(Number.isFinite);
	if (nums.length === 0) return 0;
	switch (reducer) {
		case "sum":
			return nums.reduce((a, b) => a + b, 0);
		case "mean":
			return nums.reduce((a, b) => a + b, 0) / nums.length;
		case "median": {
			const s = [...nums].sort((a, b) => a - b);
			const m = Math.floor(s.length / 2);
			return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
		}
		case "min":
			return Math.min(...nums);
		case "max":
			return Math.max(...nums);
		case "first":
			return nums[0]!;
		case "last":
			return nums[nums.length - 1]!;
	}
};

export interface BinOptions {
	field: string;
	valueField?: string;
	groupField?: string;
	facetField?: string;
	thresholds?: number;
	reduce?: ReducerName;
	axis: "x" | "y";
}

export interface BinnedRow extends Row {
	x1?: number;
	x2?: number;
	y1?: number;
	y2?: number;
	count: number;
	proportion: number;
	value: number;
}

export const applyBin = (rows: Row[], opts: BinOptions): BinnedRow[] => {
	const effectiveField =
		rows.some((r) => Number.isFinite(Number(r[opts.field])))
			? opts.field
			: rows.some((r) => Number.isFinite(Number(r.value)))
				? "value"
				: opts.field;
	const rawVals = rows.map((r) => Number(r[effectiveField])).filter(Number.isFinite);
	if (rawVals.length === 0) return [];

	const minV = Math.min(...rawVals);
	const maxV = Math.max(...rawVals);
	const targetBins = Math.max(3, Math.min(24, opts.thresholds ?? Math.ceil(Math.log2(rawVals.length) + 1)));
	const step = tickStep(minV, maxV === minV ? minV + 1 : maxV, targetBins);
	const start = Math.floor(minV / step) * step;
	const stop = Math.ceil(maxV / step) * step + (maxV === minV ? step : 0);
	const binCount = Math.max(1, Math.min(32, Math.round((stop - start) / step)));
	const reducer: ReducerName = opts.reduce ?? "count";

	const bucketKey = (bIdx: number, g: string, f: string) => `${f}\0${bIdx}\0${g}`;
	const buckets = new Map<string, { bIdx: number; group?: string; facet?: string; vals: number[]; count: number }>();

	for (const r of rows) {
		const v = Number(r[effectiveField]);
		if (!Number.isFinite(v)) continue;
		const idx = Math.max(0, Math.min(binCount - 1, Math.floor((v - start) / step)));
		const g = opts.groupField ? String(r[opts.groupField] ?? "") : "";
		const f = opts.facetField ? String(r[opts.facetField] ?? "") : "";
		const key = bucketKey(idx, g, f);
		let entry = buckets.get(key);
		if (!entry) {
			entry = { bIdx: idx, group: opts.groupField ? g : undefined, facet: opts.facetField ? f : undefined, vals: [], count: 0 };
			buckets.set(key, entry);
		}
		entry.count++;
		const val = opts.valueField ? Number(r[opts.valueField]) : v;
		if (Number.isFinite(val)) entry.vals.push(val);
	}

	const total = rawVals.length;
	const out: BinnedRow[] = [];
	const sortedEntries = [...buckets.values()].sort((a, b) => a.bIdx - b.bIdx);

	for (const b of sortedEntries) {
		const lo = Math.round((start + b.bIdx * step) * 1e10) / 1e10;
		const hi = Math.round((start + (b.bIdx + 1) * step) * 1e10) / 1e10;
		const reduced = reducer === "count" ? b.count : reducer === "proportion" ? b.count / total : reduceValues(b.vals, reducer, total);
		const row: BinnedRow = {
			count: b.count,
			proportion: b.count / total,
			value: reduced,
		};
		if (opts.axis === "x") {
			row.x1 = lo;
			row.x2 = hi;
			row.y = reduced;
		} else {
			row.y1 = lo;
			row.y2 = hi;
			row.x = reduced;
		}
		if (opts.groupField && b.group !== undefined) row[opts.groupField] = b.group;
		if (opts.facetField && b.facet !== undefined) row[opts.facetField] = b.facet;
		out.push(row);
	}
	return out;
};

export interface GroupOptions {
	keyField: string;
	valueField?: string;
	groupField?: string;
	facetField?: string;
	reduce?: ReducerName;
	outputField: string;
}

export const applyGroup = (rows: Row[], opts: GroupOptions): Row[] => {
	const reducer: ReducerName = opts.reduce ?? "count";
	const buckets = new Map<string, { key: unknown; group?: unknown; facet?: unknown; vals: number[]; count: number }>();

	for (const r of rows) {
		const k = r[opts.keyField];
		if (k === undefined || k === null) continue;
		const g = opts.groupField ? r[opts.groupField] : undefined;
		const f = opts.facetField ? r[opts.facetField] : undefined;
		const mapKey = `${String(f ?? "")}\0${String(k)}\0${String(g ?? "")}`;
		let entry = buckets.get(mapKey);
		if (!entry) {
			entry = { key: k, group: g, facet: f, vals: [], count: 0 };
			buckets.set(mapKey, entry);
		}
		entry.count++;
		if (opts.valueField) {
			const n = Number(r[opts.valueField]);
			if (Number.isFinite(n)) entry.vals.push(n);
		}
	}

	const total = rows.length;
	const out: Row[] = [];
	for (const b of buckets.values()) {
		const row: Row = { [opts.keyField]: b.key };
		const reduced = reducer === "count" ? b.count : reducer === "proportion" ? b.count / Math.max(1, total) : reduceValues(b.vals, reducer, total);
		row[opts.outputField] = reduced;
		if (opts.groupField && b.group !== undefined) row[opts.groupField] = b.group;
		if (opts.facetField && b.facet !== undefined) row[opts.facetField] = b.facet;
		out.push(row);
	}
	return out;
};

export interface StackPoint {
	rowIndex: number;
	key: string;
	v1: number;
	v2: number;
}

export const computeStack = (
	keys: string[],
	values: number[],
	offset: "zero" | "normalize" | "center" = "zero",
): StackPoint[] => {
	const groups = new Map<string, Array<{ rowIndex: number; val: number }>>();
	for (let i = 0; i < keys.length; i++) {
		const k = keys[i]!;
		const v = values[i] ?? 0;
		if (!Number.isFinite(v)) continue;
		let arr = groups.get(k);
		if (!arr) {
			arr = [];
			groups.set(k, arr);
		}
		arr.push({ rowIndex: i, val: v });
	}

	const out: StackPoint[] = [];
	for (const [key, items] of groups.entries()) {
		let posSum = 0;
		let negSum = 0;
		const staged: Array<{ rowIndex: number; v1: number; v2: number }> = [];
		for (const item of items) {
			if (item.val >= 0) {
				staged.push({ rowIndex: item.rowIndex, v1: posSum, v2: posSum + item.val });
				posSum += item.val;
			} else {
				staged.push({ rowIndex: item.rowIndex, v1: negSum + item.val, v2: negSum });
				negSum += item.val;
			}
		}

		if (offset === "normalize") {
			const total = Math.max(1e-9, posSum - negSum);
			for (const s of staged) {
				out.push({ rowIndex: s.rowIndex, key, v1: s.v1 / total, v2: s.v2 / total });
			}
		} else if (offset === "center") {
			const shift = -(posSum + negSum) / 2;
			for (const s of staged) {
				out.push({ rowIndex: s.rowIndex, key, v1: s.v1 + shift, v2: s.v2 + shift });
			}
		} else {
			for (const s of staged) {
				out.push({ rowIndex: s.rowIndex, key, v1: s.v1, v2: s.v2 });
			}
		}
	}
	return out;
};

export const applyWindow = (values: number[], k: number, reduce: "mean" | "median" | "min" | "max" = "mean"): number[] => {
	const win = Math.max(1, Math.floor(k));
	if (win <= 1) return values;
	const half = Math.floor(win / 2);
	return values.map((_, idx) => {
		const lo = Math.max(0, idx - half);
		const hi = Math.min(values.length, lo + win);
		const slice = values.slice(lo, hi).filter(Number.isFinite);
		return reduceValues(slice, reduce);
	});
};

export const sortOrdinalDomain = (
	categories: string[],
	valuesByCat: Map<string, number[]>,
	order: "asc" | "desc",
	reduce: ReducerName = "max",
	limit?: number,
): string[] => {
	const scored = categories.map((cat) => ({
		cat,
		score: reduceValues(valuesByCat.get(cat) ?? [], reduce),
	}));
	scored.sort((a, b) => (order === "desc" ? b.score - a.score : a.score - b.score));
	const sorted = scored.map((s) => s.cat);
	if (limit !== undefined && Number.isFinite(limit) && limit > 0) {
		return sorted.slice(0, Math.floor(limit));
	}
	return sorted;
};

export interface BoxStats {
	category: string;
	min: number;
	whiskerLow: number;
	q1: number;
	median: number;
	q3: number;
	whiskerHigh: number;
	max: number;
	outliers: number[];
	count: number;
}

const quantileSorted = (sorted: number[], p: number): number => {
	if (sorted.length === 0) return 0;
	if (sorted.length === 1) return sorted[0]!;
	const idx = p * (sorted.length - 1);
	const lo = Math.floor(idx);
	const hi = Math.ceil(idx);
	return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
};

export const computeBoxStats = (category: string, rawValues: number[]): BoxStats | null => {
	const sorted = rawValues.filter(Number.isFinite).sort((a, b) => a - b);
	if (sorted.length === 0) return null;
	const q1 = quantileSorted(sorted, 0.25);
	const median = quantileSorted(sorted, 0.5);
	const q3 = quantileSorted(sorted, 0.75);
	const iqr = q3 - q1;
	const loFence = q1 - 1.5 * iqr;
	const hiFence = q3 + 1.5 * iqr;

	const inliers = sorted.filter((v) => v >= loFence && v <= hiFence);
	const outliers = sorted.filter((v) => v < loFence || v > hiFence);

	return {
		category,
		min: sorted[0]!,
		whiskerLow: Math.min(q1, inliers[0] ?? q1),
		q1,
		median,
		q3,
		whiskerHigh: Math.max(q3, inliers[inliers.length - 1] ?? q3),
		max: sorted[sorted.length - 1]!,
		outliers,
		count: sorted.length,
	};
};
