--!strict

local loadPlugin = require("./loadPlugin")

local PlaceIdentity = loadPlugin("Bridge/PlaceIdentity")

local Spec = {}

local function guid(): string
	return "machine-guid"
end

Spec["a local file is named after itself, with an id of its own that never changes"] = function()
	local id, name = PlaceIdentity.For(0, "order test5.rbxl", guid)
	assert(name == "order test5", name)
	assert(string.match(id, "^file%-order_test5%-%x%x%x%x%x%x%x%x$"), id)
	assert(id == PlaceIdentity.For(0, "order test5.rbxl", guid), "the id moved")
	assert(id ~= PlaceIdentity.For(0, "order_test5.rbxl", guid), "two files share an id")
	assert(#PlaceIdentity.For(0, string.rep("x", 200) .. ".rbxlx", guid) <= 64, "too long for a ledger file name")
end

Spec["published and unnamed places keep the ids they had"] = function()
	local id, name = PlaceIdentity.For(123, "My Game", guid)
	assert(id == "123" and name == "My Game")
	id, name = PlaceIdentity.For(0, "Place1", guid)
	assert(id == "machine-guid" and name == "Place1", name)
	id, name = PlaceIdentity.For(0, "Game", guid)
	assert(id == "machine-guid" and name == "Unsaved Place", name)
end

return Spec
