--!strict

-- Arguments that several tools take, described once. Only data: server/scripts/snapshot-tools.luau reads it too.

return {
	ready = {
		type = "boolean",
		description = "false answers once connected, without waiting until the game has loaded and settled, or .tart/ready.*.luau says so.",
	},
	script = { type = "string", description = 'Dotted path, like "ServerScriptService.Combat".' },
	source = { type = "string", description = "The complete new Source. For a small change send `edits` instead." },
	edits = {
		type = "array",
		description = "Changes to the Source it has now, instead of `source`. Each `old` must be in it exactly once. All apply or none.",
		items = {
			type = "object",
			properties = { old = { type = "string" }, new = { type = "string" } },
			required = { "old", "new" },
		},
	},
}
