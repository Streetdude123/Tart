/**
 * Prints what a script returned in as few tokens as it can without losing anything: the envelope
 * every call shares is dropped, lists of similar objects name their fields once, and a 32-bit float
 * prints as the number someone typed (0.3) and not as the double it became (0.30000001192092896).
 */

const MIN_TABLE_ROWS = 4;
const MAX_TABLE_COLUMNS = 24;
const MAX_TABLE_SHARE = 0.85;
const MIN_PREFIX_CHARS = 8;
const DOUBLE_DIGITS = 7;
const LARGE_NUMBER = 1_000;

type Fields = Record<string, unknown>;

function isObject(value: unknown): value is Fields {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function shortNumber(value: number): number {
	if (Number.isInteger(value) || !Number.isFinite(value)) return value;
	if (Math.fround(value) === value) {
		for (let digits = 1; digits <= 9; digits++) {
			const candidate = Number(value.toPrecision(digits));
			if (Math.fround(candidate) === value) return candidate;
		}
	}
	if (Math.abs(value) >= LARGE_NUMBER) return Math.round(value * 1_000) / 1_000;
	return Number(value.toPrecision(DOUBLE_DIGITS));
}

/** The dotted path every cell of a column starts with, worth naming once. */
function sharedPath(cells: unknown[]): string {
	const [first] = cells;
	if (typeof first !== "string") return "";
	let length = first.lastIndexOf(".") + 1;
	for (const cell of cells) {
		if (typeof cell !== "string") return "";
		while (length > 0 && !cell.startsWith(first.slice(0, length))) length = first.lastIndexOf(".", length - 2) + 1;
	}
	const prefix = first.slice(0, length);
	return prefix.length >= MIN_PREFIX_CHARS && !/\s{2}|\n/.test(prefix) ? prefix : "";
}

/** `{"cols":["path","size"],"rows":[["A",1],["B",2]]}`, with a shared path pulled out into `prefix`. */
function renderTable(rows: Fields[]): string | undefined {
	const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
	if (columns.length === 0 || columns.length > MAX_TABLE_COLUMNS) return undefined;

	const prefixes: Record<string, string> = {};
	for (const column of columns) {
		const prefix = sharedPath(rows.map((row) => row[column]));
		if (prefix) prefixes[column] = prefix;
	}
	const lines = rows.map((row) => {
		const cells = columns.map((column) => {
			const cell = row[column];
			const prefix = prefixes[column];
			return renderJson(prefix ? (cell as string).slice(prefix.length) : (cell ?? null));
		});
		return `[${cells.join(",")}]`;
	});
	const prefix = Object.keys(prefixes).length > 0 ? `,"prefix":${JSON.stringify(prefixes)}` : "";
	return `{"cols":${JSON.stringify(columns)}${prefix},"rows":[\n${lines.join(",\n")}]}`;
}

export function renderJson(value: unknown): string {
	if (typeof value === "number") return JSON.stringify(shortNumber(value));
	if (Array.isArray(value)) {
		const plain = `[${value.map((item) => renderJson(item ?? null)).join(",")}]`;
		if (value.length < MIN_TABLE_ROWS || !value.every(isObject)) return plain;
		const table = renderTable(value);
		return table && table.length < plain.length * MAX_TABLE_SHARE ? table : plain;
	}
	if (isObject(value)) {
		const fields = Object.entries(value).filter(([, item]) => item !== undefined);
		return `{${fields.map(([key, item]) => `${JSON.stringify(key)}:${renderJson(item)}`).join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}

function hasOnly(value: Fields, keys: readonly string[]): boolean {
	return Object.keys(value).every((key) => keys.includes(key));
}

/** What `return await gizmo.<tool>(...)` or `.data` prints, without the envelope around it. */
export function renderReturn(value: unknown): string {
	if (typeof value === "string") return value;
	if (!isObject(value)) return renderJson(value);
	if (hasOnly(value, ["text", "images"]) && typeof value.text === "string") return value.text;
	if (hasOnly(value, ["data", "images"]) && value.data !== undefined) return renderReturn(value.data);

	const isSnippetResult = value.ok === true && Array.isArray(value.logs) && hasOnly(value, ["ok", "value", "logs", "truncated"]);
	if (!isSnippetResult) return renderJson(value);
	const logs = value.logs as unknown[];
	const returned = value.value === undefined || value.value === null ? "" : renderReturn(value.value);
	if (logs.length === 0) return returned || "ok, returned nil";
	const clipped = value.truncated === true ? " (clipped)" : "";
	return `${returned || "returned nil"}\n[output${clipped}]\n${logs.map(String).join("\n")}`;
}
