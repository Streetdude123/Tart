--!strict

local Roblox = require("@lune/roblox")
local task = require("@lune/task")

local loadPlugin = require("./loadPlugin")

local Spec = {}

-- Like VirtualInput:SendTouch, it refuses a finger that's already down, or one that isn't.
local function newInput(): (any, { string })
	local sent: { string } = {}
	local down: { [number]: boolean } = {}
	local virtual = {
		SendTouch = function(_: any, id: number, state: string, at: any)
			assert((down[id] == true) == (state ~= "Begin"), `finger {id} can't {state}`)
			assert(at.X >= 0, "off the screen")
			down[id] = state ~= "End"
			table.insert(sent, `{id} {state} {at.X},{at.Y}`)
		end,
	}
	local Runtime = loadPlugin("Timeline/Runtime", {
		modules = setmetatable({}, {
			__index = function()
				return {}
			end,
		}) :: any,
		globals = {
			Vector2 = (Roblox :: any).Vector2,
			Enum = setmetatable({}, {
				__index = function()
					return setmetatable({}, {
						__index = function(_: any, item: string)
							return item
						end,
					})
				end,
			}),
			game = {
				GetService = function()
					return {
						CreateVirtualInput = function()
							return virtual
						end,
					}
				end,
			},
		},
	})
	return Runtime.Input(), sent
end

Spec["a tap goes down and up where it was asked"] = function()
	local input, sent = newInput()
	input:Touch({ 640, 400 })
	assert(table.concat(sent, "|") == "1 Begin 640,400|1 End 640,400", table.concat(sent, "|"))
end

Spec["a pinch moves both fingers together and lifts them at their last points"] = function()
	local input, sent = newInput()
	input:Touch({ { 300, 400, 200, 400 }, { 500, 400, 600, 400 } }, 0.1)
	assert(sent[1] == "1 Begin 300,400" and sent[2] == "2 Begin 500,400")
	assert(#sent > 5, "the fingers never moved")
	local ending = { sent[#sent - 1], sent[#sent] }
	table.sort(ending)
	assert(ending[1] == "1 End 200,400" and ending[2] == "2 End 600,400", table.concat(sent, "|"))
end

Spec["a finger follows every point it's given"] = function()
	local input, sent = newInput()
	input:Touch({ 0, 0, 100, 0, 100, 100 }, 0)
	assert(sent[#sent] == "1 End 100,100", table.concat(sent, "|"))
end

Spec["a second gesture running at once gets its own finger, and teardown lifts both"] = function()
	local input, sent = newInput()
	task.spawn(input.Touch, input, { 10, 10 }, 5)
	task.spawn(input.Touch, input, { 20, 20, 30, 30 }, 5)
	assert(sent[2] == "2 Begin 20,20")
	input:ReleaseEverything()
	local ups = 0
	for _, line in sent do
		if string.find(line, "End", 1, true) then ups += 1 end
	end
	assert(ups == 2 and #input.problems == 0, table.concat(input.problems, "|"))
end

Spec["a finger that can't go down lifts the others and is reported"] = function()
	local input, sent = newInput()
	input:Touch({ { 10, 10 }, { -5, 10 } }, 1)
	assert(sent[#sent] == "1 End 10,10" and #input.problems == 1)
	input:Touch({ 1, 2, 3 })
	assert(#input.problems == 2)
end

return Spec
