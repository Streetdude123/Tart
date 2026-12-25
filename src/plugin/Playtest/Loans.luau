--!strict

-- Settings of the person's that a test runs on. Studio saves any change a second later as if they had made it, so one that
-- dies before it's undone would keep it for good. The server notes what each was before it's changed, and the next window
-- to connect puts back what is still noted. What a plugin saves with SetSetting isn't on disk while Studio runs.

local Bridge = require(script.Parent.Parent.Bridge)

local Loans = {}

local giveBack: { [string]: (was: any) -> () } = {}
local isForgotten: { [string]: boolean? } = {}
local out: { [string]: any } = {}

-- `forgotten` is for what Studio doesn't save, so there is nothing to note.
function Loans.Define(name: string, how: (was: any) -> (), forgotten: boolean?)
	giveBack[name], isForgotten[name] = how, forgotten
end

-- Before the setting is changed. False when no note can be kept, and then it must stay as it is.
function Loans.Take(name: string, was: any): boolean
	out[name] = was
	if not isForgotten[name] and not Bridge.Test("borrow", { name = name, was = was }) then out[name] = nil end
	-- The test may have ended meanwhile, and all been returned.
	return out[name] ~= nil
end

function Loans.Return(name: string)
	local was = out[name]
	if was == nil then return end
	out[name] = nil
	-- Still noted if that fails.
	if pcall(giveBack[name], was) and not isForgotten[name] then task.spawn(Bridge.Test, "return", { name = name }) end
end

function Loans.ReturnAll()
	for name in table.clone(out) do Loans.Return(name) end
end

-- Not in the middle of this window's own test. During another window's, that one keeps what it has: only what this one took
-- over from the saved settings is undone.
function Loans.PutBack(noted: { [string]: any }): boolean
	if next(out) ~= nil then return false end
	local isDone = true
	for name, was in noted do
		isDone = giveBack[name] ~= nil and pcall(giveBack[name], was) and isDone
	end
	return isDone
end

return Loans
