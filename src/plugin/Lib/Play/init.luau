--!strict

-- What playing a game takes beyond single keys and clicks. The verbs join `tart.input`, and `tart.Screen` says what came of them.

local EitherWay = require(script.Parent.Parent.Exec.EitherWay)
local Input: any = require(script.Parent.Input)
local Look = require(script.Look)
local Screen = require(script.Screen)
local Thing = require(script.Thing)
local Use = require(script.Use)
local Walk = require(script.Walk)

local REACH_THING, REACH_PLACE = 3, 2
-- A root stands about 3 studs above its floor, and a thing may hang above the head.
local STOREY, STANDING = 7, 3

local click = Input.Click

-- `inner` with the call's name before whatever it raises.
local function as(what: string, inner: () -> ())
	local ok, problem = pcall(inner)
	if ok then return true end
	-- One input call inside another needs no two names and lines.
	return error(`input.{what}: {string.gsub(tostring(problem), "%S+:%d+: input%.%a+: ", "")}`, 0)
end

-- How much further above its floor the root of a larger character is.
local function taller(): number
	local root = Thing.Root()
	local humanoid = root and root.Parent:FindFirstChildOfClass("Humanoid")
	if not humanoid then return 0 end
	-- HipHeight is without the leg where that is one part, as on R6.
	local leg = root.Parent:FindFirstChild("Left Leg")
	return math.max(0, humanoid.HipHeight + root.Size.Y / 2 + (if leg and leg:IsA("BasePart") then leg.Size.Y else 0) - STANDING)
end

local methods = {}

function methods.WalkTo(target: any, reach: number?): boolean
	return as("WalkTo", function()
		local thing = Thing.From(target)
		local isPlace = thing.instance == nil
		local within = reach or (if isPlace then REACH_PLACE else REACH_THING)
		local below = STOREY + taller()
		Walk.To({
			thing = thing,
			stand = math.min(1.5, within / 2),
			isReached = function(root: Vector3): boolean
				local near = Thing.Nearest(thing, root)
				if near.Y - root.Y > STOREY or root.Y - near.Y > below then return false end
				if isPlace then near = Vector3.new(near.X, root.Y, near.Z) end
				local way = near - root
				return Vector3.new(way.X, 0, way.Z).Magnitude <= within and not Thing.Between(root, near, thing, false)
			end,
		})
	end)
end

function methods.LookAt(target: any): boolean
	return as("LookAt", function()
		Look.At(Thing.From(target))
	end)
end

function methods.Use(target: any): boolean
	return as("Use", function()
		Use.It(Thing.From(target, true))
	end)
end

-- Input's own, which also takes what a button says.
function methods.Click(first: any, ...: any)
	local rest = table.pack(...)
	as("Click", function()
		-- A place takes two numbers, so one is what a button says.
		local isSaid = type(first) == "string" and not (tonumber(first) and tonumber(rest[1]))
		click(if isSaid then Screen.Button(first) else first, table.unpack(rest, 1, rest.n))
	end)
end

EitherWay(Input, methods, Input)
table.freeze(Input)

return table.freeze({ Screen = Screen.Text })
