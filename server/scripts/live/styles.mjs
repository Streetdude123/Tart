// What audit_ui, inspect_style and screenshot_ui take for granted about StyleSheets.

import { ms } from "./studio.mjs";

const MISSING = /^raised .*(not found|does not exist)/;
// audit_ui doesn't wait, so styles must be there by the time a second call reaches Studio.
const MOST_FRAMES = 2;

/** A check that asks probes/styles.luau one question, and wants each answer to equal or match what is given. */
function asks(name, ask, proves, wanted) {
	return {
		name,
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
	{
		name: "style-soon",
		proves: `a linked sheet's styles can be read within ${MOST_FRAMES} frames, so audit_ui needn't wait`,
		async run({ studio }) {
			const { frames, ms: took, value } = await studio.probe("styles", { args: { ask: "soon" } });
			return { ok: value === "31" && frames <= MOST_FRAMES, value: `${value === "31" ? "there" : `still ${value}`} after ${frames} frames, ${ms(took)}` };
		},
	},
];
