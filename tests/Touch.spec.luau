--!strict

local Roblox = require("@lune/roblox")
local task = require("@lune/task")

local loadPlugin = require("./loadPlugin")

local Spec = {}

-- Like VirtualInput:SendTouch, it refuses a finger that's already down, or one that isn't.
-- As measured in Studio 0.752, a game is handed what was sent at the next drawn frame, all of it at once: `frames` holds
-- what each one handed over. `studio.isDrawing` is false while the display is off.
local function newInput(): (any, { string }, any)
	local sent: { string } = {}
	local down: { [any]: boolean } = {}
	local studio = { isDrawing = true, waits = 0, frames = {} :: { string }, unseen = {} :: { string } }
	local function send(what: string)
		table.insert(studio.unseen, what)
	end
	local virtual = {
		SendKey = function(_: any, isDown: boolean, key: string)
			assert(key ~= "Escape", "Escape is bound to a core action")
			send(`{key} {if isDown then "down" else "up"}`)
		end,
		SendMousePosition = function(_: any, at: any) send(`at {at.X}`) end,
		SendMouseButton = function(_: any, at: any, button: string, isDown: boolean)
			assert(at.Y >= 58, "over the top bar")
			assert((down[button] == true) ~= isDown, `{button} is already so`)
			down[button] = isDown
			send(`{button} {if isDown then "down" else "up"}`)
		end,
		SendPointerAction = function() send("wheel") end,
		SendTextInput = function() send("text") end,
		SendTouch = function(_: any, id: number, state: string, at: any)
			assert((down[id] == true) == (state ~= "Begin"), `finger {id} can't {state}`)
			assert(at.X >= 0, "off the screen")
			down[id] = state ~= "End"
			send(`{id} {state}`)
			table.insert(sent, `{id} {state} {at.X},{at.Y}`)
		end,
	}
	local Runtime = loadPlugin("Timeline/Runtime", {
		modules = { Bridge = {}, Aim = {} },
		drawn = {
			FROZEN = "Studio isn't drawing",
			Frames = function(_: number, seconds: number): boolean
				studio.waits += 1
				task.wait()
				if not studio.isDrawing then
					task.wait(seconds / 20)
					return false
				end
				table.insert(studio.frames, table.concat(studio.unseen, ","))
				table.clear(studio.unseen)
				return true
			end,
		},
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
	return Runtime.Input(), sent, studio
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

Spec["every call returns once the game has seen it"] = function()
	local input, _, studio = newInput()
	for name, call in {
		Hold = function() input:Hold("W") end,
		Release = function() input:Hold("E") input:Release("E") end,
		Tap = function() input:Tap("Q") end,
		Move = function() input:Move(5, 100) end,
		Click = function() input:Click(5, 100) end,
		Drag = function() input:Drag(5, 100, 9, 100, 3) end,
		Touch = function() input:Touch({ 5, 100, 9, 100 }, 0) end,
		Scroll = function() input:Scroll(5, 100, -1) end,
		Type = function() input:Type("hi") end,
	} :: { [string]: () -> () } do
		table.clear(studio.frames)
		call()
		assert(#studio.unseen == 0 and #studio.frames > 0, `{name} came back before {table.concat(studio.unseen, ",")} was seen`)
	end
	assert(#input.problems == 0, input.problems[1])
end

Spec["a press is still down when a frame ends, however short it is"] = function()
	local input, _, studio = newInput()
	input:Tap("Q", 0)
	input:Click(5, 100)
	input:Touch({ 5, 100 }, 0)
	local expected = "Q down|Q up|at 5,MouseButton1 down|MouseButton1 up|1 Begin|1 End"
	assert(table.concat(studio.frames, "|") == expected, table.concat(studio.frames, "|"))
end

Spec["a drag is seen where it ends before the button comes up"] = function()
	local input, _, studio = newInput()
	input:Drag(0, 100, 9, 100, 3)
	local expected = "at 0,MouseButton1 down|at 3,at 6,at 9|MouseButton1 up"
	assert(table.concat(studio.frames, "|") == expected, table.concat(studio.frames, "|"))
end

Spec["a press that failed waits for nothing"] = function()
	local input, _, studio = newInput()
	local startedAt = os.clock()
	input:Tap("Escape", 5)
	input:Click(5, 10)
	input:Drag(5, 10, 5, 100)
	assert(studio.waits == 0 and os.clock() - startedAt < 1)
	assert(#input.problems == 3, table.concat(input.problems, "|"))
end

Spec["with the display off a run waits long only once, says so once for its pointer, and goes on when it's back"] = function()
	local input, _, studio = newInput()
	studio.isDrawing = false
	input:Tap("Q", 0)
	assert(#input.problems == 0, input.problems[1])
	local startedAt = os.clock()
	for _ = 1, 3 do
		input:Move(5, 100)
	end
	assert(os.clock() - startedAt < 1, "a later call waited as long again")
	assert(#input.problems == 1 and input.problems[1] == "Studio isn't drawing", table.concat(input.problems, "|"))
	studio.isDrawing = true
	table.clear(studio.frames)
	input:Move(7, 100)
	assert(string.find(studio.frames[1] or "", "at 7$"), "it still took the display for off")
	input:ReleaseEverything()
end

Spec["a run whose time is over during a wait isn't told the display is off"] = function()
	local input, _, studio = newInput()
	studio.isDrawing = false
	local Scope, Deadline = loadPlugin("Exec/Scope"), loadPlugin("Exec/Deadline")
	Scope.Spawn(Scope.Root(Deadline.In(0.01), 0), input.Move, input, 5, 100)
	task.wait(0.3)
	assert(studio.waits == 1 and #input.problems == 0, input.problems[1])
end

Spec["teardown during a wait lets go at once, where the button was, and nothing is sent after it"] = function()
	local input, sent, studio = newInput()
	task.spawn(input.Tap, input, "Q")
	task.spawn(input.Drag, input, 5, 100, 9, 100)
	task.spawn(input.Touch, input, { 20, 20, 30, 30 }, 0.05)
	local waits = studio.waits
	input:ReleaseEverything()
	assert(studio.waits == waits, "teardown waited")
	task.wait(0.4)
	local all = `{table.concat(studio.frames, ",")},`
	for _, up in { "Q up", "MouseButton1 up", "1 End" } do
		assert(select(2, string.gsub(all, up, "")) == 1, `{up}: {all}`)
	end
	assert(string.find(all, "1 End,+$"), all)
	assert(#sent == 2 and #input.problems == 0, table.concat(input.problems, "|"))
end

return Spec
