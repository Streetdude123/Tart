--!strict

-- Runs the plugin's pure-logic specs offline: `lune run tests/run`. Prints failures and one summary line.
-- `lune run tests/run Links` runs the cases whose name, like `Links: messages cross both ways`, contains that.
-- `lune run tests/run "" Links Wire` runs only those specs.

local fs = require("@lune/fs")
local process = require("@lune/process")

local Virtual = require("./virtual")

-- A wait that never ends has to fail the run rather than hang it.
local CASE_SECONDS: number = 20

local wanted: string = string.lower(process.args[1] or "")
local specs: { string } = table.move(process.args :: any, 2, #process.args, 1, {})
local names: { string } = {}
local cases: { [string]: () -> () } = {}
for _, file: string in fs.readDir("tests") do
	local specName: string? = string.match(file, "^(.+)%.spec%.luau$")
	if not specName or #specs > 0 and not table.find(specs, specName) then continue end
	for caseName: string, case: () -> () in Virtual.Load(`tests/{specName}.spec`) do
		local name: string = `{specName}: {caseName}`
		if not string.find(string.lower(name), wanted, 1, true) then continue end
		table.insert(names, name)
		cases[name] = case
	end
end
table.sort(names)

local failedCount: number = 0
for _, name in names do
	local ok: boolean, problem: any = Virtual.Run(cases[name], CASE_SECONDS)
	if ok then continue end
	failedCount += 1
	print(`FAIL {name}\n  {problem}`)
end
if #names == 0 then print(`no case is named like "{wanted}"`) end
print(`{#names - failedCount} passed, {failedCount} failed`)
process.exit(if failedCount == 0 and #names > 0 then 0 else 1)
