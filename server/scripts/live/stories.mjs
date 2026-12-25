// What mount_story takes for granted about React, asked of the real one.

import { isRed } from "./styles.mjs";

export const reactStory = {
	name: "react-story",
	proves: "a React story is drawn with the grouped control asked for, its effects are cleaned up and nothing of it stays, and one that raises says why",
	async run({ studio }) {
		if (!(await studio.probe("react_stories"))) return { skip: "no React here: put a wally Packages folder with React and ReactRoblox at .local/React" };
		const mount = (name, screenshot) => studio.raw(`return await studio.mount_story({ story: "ServerStorage.LiveStories.${name}", screenshot: ${screenshot}, controls: { Look: { Fill: "255,0,0" } } }).catch((err) => ({ text: String(err.message ?? err) }));`);
		const drawn = await mount("Draws", true);
		const raised = await mount("Raises", false);
		const left = await studio.probe("react_stories", { args: { ask: "left" } });
		const wrong = [
			...(isRed(drawn.images[0]) ? [] : ["the picture isn't red"]),
			...(left.effect === "cleaned up" ? [] : [`the effect is ${left.effect ?? "never run"}`]),
			...(left.mount ? ["StarterGui.TartStory stayed"] : []),
			...(/no theme for 1, 0, 0|drew nothing/.test(raised.text) ? [] : ["the one that raises doesn't say so"]),
		];
		return { ok: wrong.length === 0, value: [...wrong, drawn.text, raised.text].join("; ") };
	},
};
