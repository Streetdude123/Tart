-- Switches this build's undo steps on or off, and times both inside Studio, where no frame is in the way.
-- ChangeHistoryService: named so that this call isn't recorded itself.
local dispatch = getfenv(tart.state.live.Dispatch.Handle).script
local Exec = dispatch.Parent.Parent.Exec
local Runner, Steps, Deadline = require(Exec.Runner), require(Exec.Steps), require(Exec.Deadline)
local took = {}
if ARGS.rounds and not ARGS.many then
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
	local home = Instance.new("Folder")
	home.Name = "Many"
	home.Parent = game:GetService("ServerStorage").LiveUndoSteps
	local function build()
		for _ = 1, ARGS.many do
			local part = Instance.new("Part")
			part.Name = "Many"
			part.Anchored = true
			part.Parent = home
		end
	end
	local function clear() home:ClearAllChildren() end
	local function move()
		for _, part in home:GetChildren() do part.Position += Vector3.yAxis end
	end
	-- With what the run leaves to do right after its reply.
	local function timed(each, job, code)
		local startedAt = os.clock()
		task.spawn(function() Runner.Run(job, { deadline = Deadline.In(30), code = code }) end)
		task.defer(coroutine.running())
		coroutine.yield()
		table.insert(each, (os.clock() - startedAt) * 1000)
	end
	local jobs = { { "making", build, "build" }, { "moving", move, "move" }, { "moving, in code that names Source,", move, "Source" }, { "removing", clear, "clear" } }
	for _, job in jobs do took[job[1]] = { on = {}, off = {} } end
	for round = 1, ARGS.rounds do
		for _, name in if round % 2 == 0 then { "on", "off" } else { "off", "on" } do
			Runner.Record = if name == "on" then Steps.Begin else nil
			for _, job in jobs do timed(took[job[1]][name], job[2], job[3]) end
			task.wait()
		end
	end
	for _, each in took do
		for name, list in each do
			table.sort(list)
			each[name] = list[#list // 2 + 1]
		end
	end
end
Runner.Record = if ARGS.on then Steps.Begin else nil
return took
