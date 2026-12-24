--!strict

-- Fails in the way the attribute LiveCrash on RunService asks for, for crash-questions.mjs. first/Crash.client.luau is the client's.
local RunService = game:GetService("RunService")

local prices = { shield = 80, sword = 50 }

local function buy(item: string, wallet: any, amount: number): (number, number)
	local who = "bob"
	local price: any = (prices :: any)[item]
	wallet.coins -= price * amount
	return wallet.coins, #who + #item + amount
end

local function fail(kind: string)
	local wallet = { coins = 120, owner = "Bob", apiToken = "fixture0123456789abcdefghij" }
	if kind == "nil" then
		-- Not called by name, or Luau inlines it and its parameters are gone.
		task.spawn(buy, "swrod", wallet, 2)
	elseif kind == "raise" then
		error("[fixture] crash raised")
	elseif kind == "caught" then
		pcall(buy, "swrod", wallet, 2)
	end
end

RunService:GetAttributeChangedSignal("LiveCrash"):Connect(function()
	local kind = RunService:GetAttribute("LiveCrash")
	if kind == "spam" then
		local beats = 0
		local beat: RBXScriptConnection
		beat = RunService.Heartbeat:Connect(function()
			beats += 1
			if beats == 120 then beat:Disconnect() end
			fail("nil")
		end)
	elseif type(kind) == "string" then
		fail(kind)
	end
end)
