--!strict

-- Fails when RunService's attribute LiveCrash is set, for crash-questions.mjs. first/Crash.client.luau is the client's.
local RunService = game:GetService("RunService")

local prices = { shield = 80, sword = 50 }

local function buy(item: string, wallet: any, amount: number): (number, number)
	local who = "bob"
	local price: any = (prices :: any)[item]
	wallet.coins -= price * amount
	return wallet.coins, #who + #item + amount
end

RunService:GetAttributeChangedSignal("LiveCrash"):Connect(function()
	if not RunService:GetAttribute("LiveCrash") then return end
	-- Not called by name, or Luau inlines it and its parameters are gone.
	task.spawn(buy, "swrod", { coins = 120, owner = "Bob", apiToken = "fixture0123456789abcdefghij" }, 2)
end)
