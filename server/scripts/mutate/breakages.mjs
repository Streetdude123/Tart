// One small breakage for each changed line: what a plausible slip there would look like.

import ts from "typescript";

const TS_SWAPS = new Map([
	["===", "!=="], ["!==", "==="], ["==", "!="], ["!=", "=="],
	["<", "<="], ["<=", "<"], [">", ">="], [">=", ">"],
	["&&", "||"], ["||", "&&"], ["??", "&&"], ["+", "-"], ["-", "+"],
]);

/** Always the same pick for the same line, but not always the same kind of breakage. */
function pick(offered, key) {
	// Off by one is often no slip at all, as in a timeout, so it's only for lines with nothing better.
	const telling = offered.filter(({ to }) => !to.endsWith(" + 1)"));
	const candidates = telling.length > 0 ? telling : offered;
	let hash = 7;
	for (const character of key) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
	return candidates[hash % candidates.length];
}

function choose(byLine, file) {
	return [...byLine].map(([line, candidates]) => ({ file, line, ...pick(candidates, `${file}:${line}`) }));
}

/** Breakages are `{ file, line, from, to, start, end }`: replace source[start, end), which reads `from`, with `to`. */
export function tsBreakages(file, source, lines) {
	const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
	const byLine = new Map();
	const offer = (node, start, end, to) => {
		const line = tree.getLineAndCharacterOfPosition(start).line + 1;
		if (!lines.has(line)) return;
		byLine.set(line, [...(byLine.get(line) ?? []), { start, end, from: source.slice(start, end), to }]);
	};
	const visit = (node) => {
		if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isImportDeclaration(node)) return;
		const [start, end] = [node.getStart(), node.getEnd()];
		if (ts.isBinaryExpression(node)) {
			const operator = node.operatorToken;
			const to = TS_SWAPS.get(operator.getText());
			const joinsText = operator.getText() === "+" && [node.left, node.right].some((side) => /["'`]/.test(side.getText()));
			if (to && !joinsText) offer(node, operator.getStart(), operator.getEnd(), to);
		} else if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
			offer(node, start, start + 1, "");
		} else if (ts.isIfStatement(node) || ts.isConditionalExpression(node)) {
			const condition = ts.isIfStatement(node) ? node.expression : node.condition;
			offer(node, condition.getStart(), condition.getEnd(), `!(${condition.getText()})`);
		} else if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
			offer(node, start, end, node.kind === ts.SyntaxKind.TrueKeyword ? "false" : "true");
		} else if (ts.isNumericLiteral(node)) {
			offer(node, start, end, `(${node.getText()} + 1)`);
		} else if (ts.isExpressionStatement(node) && !ts.isStringLiteral(node.expression)) {
			offer(node, start, end, ";");
		} else if (ts.isReturnStatement(node) && node.expression && node.expression.getText() !== "undefined") {
			offer(node, start, end, "return undefined;");
		}
		ts.forEachChild(node, visit);
	};
	visit(tree);
	return choose(byLine, file);
}

/** `source` with the insides of comments and strings blanked, so nothing in them looks like code. */
export function maskLuau(source) {
	const blank = (text) => text.replace(/[^\n]/g, " ");
	return source.replace(
		/--\[(=*)\[[\s\S]*?\]\1\]|--[^\n]*|\[(=*)\[[\s\S]*?\]\2\]|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`/g,
		blank,
	);
}

const LUAU_SWAPS = [
	[/==/g, "~="], [/~=/g, "=="], [/<=/g, "<"], [/>=/g, ">"], [/(?<![<>=~-])<(?![=<])/g, "<="], [/(?<![<>=~-])>(?![=>])/g, ">="],
	[/\band\b/g, "or"], [/\bor\b/g, "and"], [/\bnot /g, ""], [/\btrue\b/g, "false"], [/\bfalse\b/g, "true"],
	[/(?<![\w.])\d+(?:\.\d+)?(?![\w.])/g, (number) => `(${number} + 1)`],
];

export function luauBreakages(file, source, lines) {
	const masked = maskLuau(source);
	const byLine = new Map();
	let at = 0;
	let typeDepth = 0;
	for (const [index, text] of masked.split("\n").entries()) {
		const line = index + 1;
		const lineStart = at;
		at += text.length + 1;
		if (typeDepth > 0 || /^\s*(export\s+)?type\s+\w/.test(text)) {
			typeDepth += (text.match(/[{(]/g) ?? []).length - (text.match(/[})]/g) ?? []).length;
			continue;
		}
		if (!lines.has(line) || /\bfunction\b.*\)\s*(:.*)?$/.test(text) || /^\s*--!/.test(source.slice(lineStart, at))) continue;
		const candidates = [];
		const offer = (from, to, replacement) =>
			candidates.push({ start: lineStart + from, end: lineStart + to, from: source.slice(lineStart + from, lineStart + to), to: replacement });
		for (const [pattern, replacement] of LUAU_SWAPS) {
			for (const match of text.matchAll(pattern)) {
				offer(match.index, match.index + match[0].length, typeof replacement === "string" ? replacement : replacement(match[0]));
			}
		}
		const condition = text.match(/^(\s*(?:else)?if )(.+?)( then\b)/);
		if (condition) {
			const [from, to] = [condition[1].length, condition[1].length + condition[2].length];
			offer(from, to, `not (${source.slice(lineStart + from, lineStart + to)})`);
		}
		const result = text.match(/^\s*return (?=\S)(?!(?:nil|false)\s*$|function\b|.*[{(]\s*$)/);
		if (result && !/^\s*[})]/.test(masked.slice(at).split("\n")[0])) offer(result[0].length - 7, text.trimEnd().length, "return nil");
		const statement = text.match(/^(\s*)[A-Za-z_][\w.:]*\([^\n]*\)\s*$/) ?? text.match(/^(\s*)[A-Za-z_][\w.]*(?:\[[^\]]*\])? [+-]?= [^\n]*[^\s{(,;]\s*$/);
		if (statement) offer(statement[1].length, text.trimEnd().length, "");
		if (candidates.length > 0) byLine.set(line, candidates);
	}
	return choose(byLine, file);
}

export function apply(source, { start, end, to }) {
	return source.slice(0, start) + to + source.slice(end);
}
