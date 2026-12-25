--!strict

local Report = require("../src/plugin/Timeline/Report")

local Spec = {}

local SNAPSHOT = {
	values = { b = 2, a = 1 } :: { [string]: any },
	writes = {
		{ at = 100, from = "server", key = "a" },
		{ at = 100.1, from = "server", key = "a" },
		{ at = 100.5, from = "client 1", key = "b" },
	},
	notes = { "[server] tick", "[server] tick", "done" },
}

Spec["a passing run gives its values and output, and no write log"] = function()
	local text = Report.Render(true, "assertion passed", SNAPSHOT, nil, tostring)
	assert(
		text == "PASS -- assertion passed\nctx:\n  a = 1\n  b = 2\nnotes and output:\n  [server] tick x2\n  done",
		text
	)
end

Spec["a failing run adds what was written when, and a reused playtest says so"] = function()
	local text = Report.Render(false, "server failed", SNAPSHOT, "90s old, 1 client", tostring)
	assert(string.find(text, "\nwrites: +0.00s server a x2, +0.50s client 1 b\n", 1, true), text)
	assert(string.find(text, "\nreused the open playtest (90s old, 1 client)", 1, true), text)
end

Spec["a value that is no verdict is given back as one, neither passed nor failed"] = function()
	local text = Report.Render(nil, "assertion returned 3", SNAPSHOT, nil, tostring)
	assert(string.find(text, "^DONE %-%- assertion returned 3\n") and not string.find(text, "writes:", 1, true), text)
end

return Spec
