--!strict

local Snapshot = require("../server/scripts/snapshot-tools")

local Spec = {}

Spec["server/plugin-tools.json matches the plugin's definitions"] = function()
	assert(Snapshot.Read() == Snapshot.Build(), "a Tool.Definition changed. Run: lune run server/scripts/snapshot-tools write")
end

return Spec
