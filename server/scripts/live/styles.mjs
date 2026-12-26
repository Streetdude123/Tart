// What audit_ui, inspect_style and screenshot_ui take for granted about StyleSheets.

import { decodePng } from "../../dist/image.js";
import { ms, probe } from "./studio.mjs";

const MISSING = /^raised .*(not found|does not exist)/;
const SCREEN = "StarterGui.LiveStyles";

// Each tool gets a screen of its own, set up just before it: styles that had time to arrive would prove nothing.
const READ_AT_ONCE = `
const said = [];
let images;
try {
	for (const [tool, args] of ${JSON.stringify([
		["audit_ui", { root: SCREEN }],
		["inspect_style", { root: `${SCREEN}.Red`, properties: ["BackgroundColor3"] }],
		["screenshot_ui", { root: SCREEN }],
	])}) {
		await studio.run_luau({ code: luau.left });
		const reply = await studio[tool](args);
		said.push(reply.text);
		images = reply.images ?? images;
	}
} finally {
	await studio.run_luau({ code: luau.gone });
}
return { text: said.join("\\n"), images };`;

export function isRed(png) {
	const surface = png && decodePng(png);
	if (!surface) return false;
	const at = (Math.floor(surface.height / 2) * surface.width + Math.floor(surface.width / 2)) * 4;
	const [red, green, blue] = surface.pixels.subarray(at, at + 3);
	return red > 200 && green < 60 && blue < 60;
}

/** A check that asks probes/styles.luau one question, and wants each answer to equal or match what is given. */
function asks(name, ask, proves, wanted) {
	return {
		name,
		asksStudio: true,
		proves,
		async run({ studio }) {
			const answers = await studio.probe("styles", { args: { ask } });
			const wrong = Object.entries(wanted)
				.filter(([key, want]) => (want instanceof RegExp ? !want.test(answers[key]) : answers[key] !== want))
				.map(([key, want]) => `${key} should be ${want}`);
			return { ok: wrong.length === 0, value: [...wrong, Object.entries(answers).map(([key, value]) => `${key}: ${value}`).join(", ")].join("; ") };
		},
	};
}

export const styles = [
	asks("style-unset", "unset", "StyleRule:GetProperty gives nil, and no error, for a property the rule doesn't set", { ok: true, value: "nil", set: "7" }),
	asks("style-nested", "nested", "a rule inside a rule adds to its selector (a bare class name narrows it, and only an arrow reaches into it), each side of a comma counts, and the higher priority wins", {
		phantom: "0, 11", tag: "12", child: "13", class: "14", left: "15", right: "15", listed: "16", strong: "17", narrow: "19", under: "0",
	}),
	asks("style-phantom", "phantom", "GetStyled reads a phantom by its selector, a named one by its name too, and raises when there is none", {
		corner: "0, 9", off: "false", named: "4", gradient: "true", shadow: "true", missingCorner: MISSING, missingStroke: MISSING, plain: "0",
	}),
	asks("style-tokens", "tokens", "a token can stand for another token, and a rule gives back the token rather than its value", { one: "21", two: "21", stored: "$LiveAlias" }),
	asks("style-sheets", "sheets", "the nearest link's sheet counts, then the nearer sheet, the derive's priority and the later derive, then a rule's priority beside its siblings; a token is looked up from the rule's own sheet; and tart.Style names the same winner", {
		own: "1", later: "2", nearer: "1", level: "2", tie: "2", nestOuter: "2", nestLow: "2", nestHigh: "1", nestTie: "2", derivePriority: "1",
		tokenOver: "2", tokenHop: "1", tokenBase: "3", tokenLater: "5", tokenNearer: "1", tokenUp: "0", tokenBeside: "0", tokenPriority: "1",
		linkItself: "2", linkInside: "2", linkPair: "2", linkEmpty: "1", linkOuter: "0", linkSecond: "0", helper: "agrees",
	}),
	asks("style-selector", "selector", "a selector's error comes with the next drawn frame, in a linked sheet or not, and never outside the DataModel, and tart.Style.Selector waits for it", {
		atOnce: "", drawn: /Unknown state/, stale: /Unknown state/, fixed: "", unlinked: /Unknown state/, loose: "",
		helper: /Unknown state/, helperFixed: "nil", helperLoose: /not read yet.*DataModel/,
	}),
	{
		name: "style-soon",
		proves: "a linked sheet's styles can be read after one drawn frame, and audit_ui, inspect_style and screenshot_ui called right after they are set give the styled answer",
		async run({ studio }) {
			const { ms: took, value, corner } = await studio.probe("styles", { args: { ask: "soon" } });
			const { text, images } = await studio.raw(READ_AT_ONCE, { left: probe("styles", { ask: "left" }), gone: probe("styles", { ask: "gone" }) });
			const wrong = [
				...(value === "31" && corner === "0, 8" ? [] : [`after one drawn frame Rotation was ${value} and the corner ${corner}`]),
				...(text.includes(": 1 boxes,") ? [] : ["audit_ui missed the styles"]),
				...(/BackgroundColor3 rgb\(255, 0, 0\), from a rule/.test(text) ? [] : ["inspect_style missed the styles"]),
				...(isRed(images[0]) ? [] : ["screenshot_ui drew no styles"]),
			];
			return { ok: wrong.length === 0, value: wrong.length ? `${wrong.join("; ")}: ${text}` : `there after one drawn frame, ${ms(took)}, and in all three answers` };
		},
	},
];
