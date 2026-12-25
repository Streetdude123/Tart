--!strict

-- Settings of the person's that a test runs on. Studio saves any change a second later as if they had made it, so one that
-- dies before it's undone would keep it for good. The server notes what each was before it's changed, and the next window
-- to connect puts back what is still noted. What a plugin saves with SetSetting isn't on disk while Studio runs.

local Bridge = require(script.Parent.Parent.Bridge)

local Loans = {}

local giveBack: { [string]: (was: any) -> () } = {}
-- In the order they were borrowed.
local out: { { name: string, undo: () -> () } } = {}

local function indexOf(name: string): number?
	for index, loan in out do
		if loan.name == name then return index end
	end
	return nil
end

function Loans.Define(name: string, how: (was: any) -> ())
	giveBack[name] = how
end

function Loans.Has(name: string): boolean
	return indexOf(name) ~= nil
end

-- For what Studio doesn't save, so that nothing is left of it in one that dies.
function Loans.Undo(name: string, undo: () -> ())
	out[indexOf(name) or #out + 1] = { name = name, undo = undo }
end

function Loans.Forget(name: string)
	local index = indexOf(name)
	if index then table.remove(out, index) end
end

-- Before the setting is changed. False when no note can be kept, and then it must stay as it is.
function Loans.Take(name: string, was: any): boolean
	Loans.Undo(name, function()
		giveBack[name](was)
		-- Not reached if that fails, so it stays noted.
		task.spawn(Bridge.Test, "return", { name = name })
	end)
	if not Bridge.Test("borrow", { name = name, was = was }) then Loans.Forget(name) end
	-- The test may have ended meanwhile, and all been returned.
	return Loans.Has(name)
end

function Loans.Return(name: string)
	local loan = out[indexOf(name) or 0]
	Loans.Forget(name)
	if loan then pcall(loan.undo) end
end

function Loans.ReturnAll()
	while #out > 0 do
		Loans.Return(out[#out].name)
	end
end

-- Not what this window's own test has. During another window's, that one keeps what it has: only what this one took over
-- from the saved settings is undone.
function Loans.PutBack(noted: { [string]: any }): boolean
	local isDone = true
	for name, was in noted do
		isDone = not Loans.Has(name) and giveBack[name] ~= nil and pcall(giveBack[name], was) and isDone
	end
	return isDone
end

return Loans
