--!strict

local Analytics = require(script.Parent.Analytics)
local BaitShop = require(script.Parent.BaitShop)
local Gifts = require(script.Parent.Gifts)
local RoundService = require(script.Parent.RoundService)
local Wallets = require(script.Parent.Wallets)

Analytics.send("started", {})
Wallets.start()
Gifts.start()
BaitShop.start()
RoundService.start()
