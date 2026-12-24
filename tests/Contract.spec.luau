--!strict

-- Holds fakePlaytest to what the real Studio answered to the same questions. server/scripts/live records the answers;
-- a fact nobody has recorded yet is named, not passed.

local fs = require("@lune/fs")
local serde = require("@lune/serde")

local fakePlaytest = require("./fakePlaytest")

-- What the fake models, by the VM to ask in. The simulated Studio is held to the rest in test-live-runner.mjs.
local STANDS_FOR: { [string]: { string } } = {
	plugin = {
		"cancelCaller", "cancelFinished", "cancelInvoking", "cancelSelf", "cancelWaiting", "deferOrder", "deferSelf",
		"invokeError", "invokeMixedTable", "invokeYields", "jsonGap", "jsonInfinity", "jsonMixedTable", "jsonVector3", "scriptStart",
	},
	game = { "gameWritesSource" },
}

local Spec = {}

Spec["the fake playtest answers as the real Studio did"] = function()
	local recorded: { [string]: any } = serde.decode("json", fs.readFile("tests/studio-facts.json"))
	local questions = fs.readFile("server/scripts/live/probes/facts.luau")
	local wrong: { string }, unknown: { string } = {}, {}
	local matched = 0

	for vm, names in STANDS_FOR do
		local reply = fakePlaytest().tool("RunLuau", {
			code = `local ARGS = \{ only = \{ "{table.concat(names, '", "')}" } }; {questions}`,
			vm = vm,
			format = "json",
		})
		assert(not reply.isError, if reply.content then reply.content[1].text else "no answer")
		local answers = reply.structuredContent.value
		for _, name in names do
			local fact, answer = recorded[name], answers[name]
			assert(fact ~= nil, `{name} isn't in tests/studio-facts.json`)
			if type(answer) ~= "string" or string.find(answer, "couldn't ask", 1, true) then
				table.insert(wrong, `{name}: the fake can't say ({answer})`)
			elseif type(fact) ~= "table" then
				table.insert(unknown, `{name}={answer}`)
			elseif fact.answer == answer then
				matched += 1
			else
				table.insert(wrong, `{name}: Studio said "{fact.answer}" on {fact.studio}, the fake says "{answer}"`)
			end
		end
	end

	table.sort(unknown)
	if #unknown > 0 then
		print(`fake playtest contract: {matched} facts match Studio; not recorded, so unproven: {table.concat(unknown, "; ")}`)
	end
	assert(#wrong == 0, table.concat(wrong, "\n"))
end

return Spec
