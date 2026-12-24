-- gizmo doesn't offer Handover, but a function's environment names the script it came from.
local library = (getfenv :: any)(gizmo.Exploit.FromTraffic).script.Parent
local Handover = (require :: any)(library:WaitForChild("Handover", 2))
local got, problem = Handover.Take(game:GetService("HttpService"):JSONDecode(ARGS.ticket))
if not got then
	error(problem)
end
local count, expected = (require :: any)(game:GetService("ReplicatedStorage"):WaitForChild("OddValues"))()

local function same(a: any, b: any): boolean
	if typeof(a) ~= typeof(b) then
		return false
	elseif type(a) == "buffer" then
		return buffer.tostring(a) == buffer.tostring(b)
	elseif type(a) == "table" then
		for key, value in a do
			if not same(value, b[key]) then return false end
		end
		for key in b do
			if a[key] == nil then return false end
		end
		return true
	end
	return a == b
end

local changed = {}
for index = 1, math.max(count, got.n) do
	if not same(got[index], expected[index]) then
		table.insert(changed, `{index}: {typeof(expected[index])} became {typeof(got[index])}`)
	end
end
return { count = got.n, expected = count, changed = changed }
