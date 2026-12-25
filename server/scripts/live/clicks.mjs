// What pointing at a GuiObject takes for granted about AbsolutePosition, insets, clipping and who gets a click.

import { client, probe } from "./studio.mjs";

const WANTED = {
	coreInsets: /^1$/,
	ignoreInset: /^1$/,
	noInsets: /^1$/,
	touch: /^1$/,
	addedInset: /^1$/,
	justShown: /^1$/,
	uncovered: /^1$/,
	scaled: /^1$/,
	rotated: /^1$/,
	halfScrolled: /^1$/,
	scrolledAway: /^0: .*out of view/,
	covered: /^0: .*covered by LiveClicks\.Shade/,
	seenThrough: /^1$/,
	inactive: /^0: .*inactive/,
	lockedModal: /^1$/,
	locked: /^0: .*mouse is locked/,
	// The numbers of AbsolutePosition itself miss a button lower than the top bar is high.
	rawNumbers: /^0/,
};
/** Not known, so any answer passes and is there to read. */
const ASKED = ["found", "underInactiveButton", "inDisabledFrame"];

export const clicks = {
	name: "click-by-name",
	seconds: 13,
	proves: "input:Click(object) presses the middle of what shows of it, whatever the insets, scale, rotation or scrolling, waits for one that is coming up, and refuses what can't be pressed",
	async run({ studio }) {
		const event = { at: 0, context: "client", blocking: true, code: probe("clicks") };
		const { data, text = JSON.stringify(data) } = await studio.tool("run_timeline", { players: 1, duration: 0, keepOpen: true, events: [event] }).catch((err) => ({ text: err.message }));
		const answers = (await studio.luau("return tart.state.clicks", client(1))) ?? {};
		const wrong = Object.entries(WANTED)
			.filter(([name, want]) => !want.test(answers[name] ?? ""))
			.map(([name, want]) => `${name} should match ${want.source}, was "${answers[name] ?? "never reached"}"`);
		if (wrong.length > 0 && !data?.passed) wrong.push(text);
		return { ok: wrong.length === 0, value: [...wrong, ...ASKED.map((name) => `${name}: ${answers[name]}`)].join("; ") };
	},
};
