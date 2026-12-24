-- Switches this build's undo steps on or off, and times both inside Studio, where no frame is in the way.
-- ChangeHistoryService: named so that this call isn't recorded itself.
local dispatch = getfenv(tart.state.live.Dispatch.Handle).script
local Exec = dispatch.Parent.Parent.Exec
local Runner, Steps, Deadline = require(Exec.Runner), require(Exec.Steps), require(Exec.Deadline)
local took = {}
if ARGS.rounds then
	local home = game:GetService("ServerStorage").LiveUndoSteps
	local jobs = {
		read = function() return 1 end,
		edit = function() tart.Make("Part", { Name = "Cost" }, home) end,
	}
	for kind, job in jobs do
		took[kind] = {}
		for name, record in { on = Steps.Begin, off = false } do
			Runner.Record = record or nil
			local each = {}
			for round = 1, ARGS.rounds do
				-- A thread of its own, which belongs to no call.
				local startedAt = os.clock()
				task.spawn(function() Runner.Run(job, { deadline = Deadline.In(5), code = kind }) end)
				each[round] = (os.clock() - startedAt) * 1000
				if round % 20 == 0 then task.wait() end
			end
			table.sort(each)
			took[kind][name] = each[#each // 2]
		end
	end
end
if ARGS.many then
	local ways = {
		{ "removing", "home:ClearAllChildren()" },
		{ "removing, in code that names Source,", "home:ClearAllChildren()", " -- Source" },
		{ "removing, then failing,", "home:ClearAllChildren() error('on purpose')" },
	}
	local home = Instance.new("Folder")
	home.Name = "Many"
	home.Parent = game:GetService("ServerStorage").LiveUndoSteps
	local function build()
		for _ = 1, ARGS.many do Instance.new("Part", home) end
	end
	local function timed(job, code)
		local startedAt = os.clock()
		task.spawn(function() Runner.Run(job, { deadline = Deadline.In(30), code = code }) end)
		local spent = (os.clock() - startedAt) * 1000
		task.wait(0.2)
		return spent
	end
	took.making, took["making, in code that names Source,"] = {}, {}
	for name, record in { on = Steps.Begin, off = false } do
		Runner.Record = record or nil
		took.making[name] = timed(build, "build")
		home:ClearAllChildren()
		took["making, in code that names Source,"][name] = timed(build, "Source")
		home:ClearAllChildren()
		for _, way in ways do
			build()
			task.wait(0.2)
			took[way[1]] = took[way[1]] or {}
			took[way[1]][name] = timed(function()
				home:ClearAllChildren()
				if string.find(way[2], "error") then error("on purpose") end
			end, way[2] .. (way[3] or ""))
			home:ClearAllChildren()
		end
	end
end
Runner.Record = if ARGS.on then Steps.Begin else nil
return took
