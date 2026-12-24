--!strict

-- The broad one. Everything the narrow builders would have done is a snippet through here.
--
-- Where it runs is the server's business, not this file's: a call naming a live context is routed
-- to the copy of the plugin loaded into that DataModel, and this same code runs there. So the only
-- choice left here is which VM inside that DataModel -- the plugin's, or the game's own.

local Buffer = require(script.Parent.Parent.Log.Buffer)
local Env = require(script.Parent.Parent.Env)
local GameVm = require(script.Parent.Parent.Exec.GameVm)
local Inject = require(script.Parent.Parent.Exec.Inject)
local Libs = require(script.Parent.Parent.Exec.Libs)
local Serialize = require(script.Parent.Parent.Exec.Serialize)

local MAX_TIMEOUT = 60
local MAX_OUTPUT_LINES = 200
local MAX_OUTPUT_CHARS = 6000

type Result = {
	content: { { type: "text", text: string } },
	structuredContent: { [string]: any }?,
	isError: boolean?,
	postProcess: { [string]: any }?,
}

local Tool = {}

Tool.Definition = {
	name = "run_luau",
	description = "Runs Luau and returns what it returned plus anything it printed. Return plain "
		.. "values, not JSON: tables, Instances and datatypes print as Luau, lists of similar tables "
		.. "print as compact rows, and a repeated path prefix is named once (P1). context picks the "
		.. "DataModel: plugin is Studio's edit session, server and client are a live playtest (start "
		.. "one with the playtest tool first). vm = game shares the running game's require cache, the "
		.. "only way to see the state a module has built up. Helpers on `gizmo`: Find(roots?, "
		.. "classOrPredicate?) lists descendants, of the place's services by default; Rows(instances, "
		.. "{\"Name\", \"path\", \"lines\", label = function(instance)}) gives one row per instance, nil "
		.. "where a property is missing; Count(instances) counts by ClassName; Grep(scriptOrSource, "
		.. "luaPattern) returns \"line: text\" matches; Tool(name, args) calls another Gizmo tool. "
		.. "Example: return gizmo.Rows(gizmo.Find(nil, \"LuaSourceContainer\"), {\"path\", \"ClassName\", "
		.. "\"lines\"}). To get bytes onto disk without printing them, return { postProcess = { kind = "
		.. "\"file\", name = \"x\", ext = \"bin\", data = <base64 string> } } and the server writes "
		.. "~/.gizmo/files/x.bin (ext: bin, json, txt, csv, obj, glb, gltf, rbxm).",
	inputSchema = {
		type = "object",
		properties = {
			code = {
				type = "string",
				description = "Luau source. Runs as a function body, so `return` works and is how "
					.. "you get a value back.",
			},
			context = {
				type = "string",
				description = "Which DataModel. Defaults to plugin.",
				enum = { "plugin", "server", "client" },
			},
			player = {
				type = "integer",
				description = "Which test client, 1-based. Only meaningful with context client.",
				minimum = 1,
				maximum = 8,
			},
			vm = {
				type = "string",
				description = "plugin (default) or game. game shares the running scripts' require "
					.. "cache, so require(SomeModule) hands back the live one rather than a fresh "
					.. "copy. Needs a playtest.",
				enum = { "plugin", "game" },
			},
			waitUntil = {
				type = "string";
				description = "Optional read-only Luau body. Return truthy when ready, then code runs once. Shares timeoutSeconds.";
			};
			format = {
				type = "string",
				description = "text (default) or json. json returns structuredContent {ok, value, logs, truncated?} for programmatic filtering.",
				enum = { "text", "json" },
			},
			timeoutSeconds = {
				type = "number",
				description = "Give up after this long. Defaults to 10, max 60.",
				minimum = 1,
				maximum = MAX_TIMEOUT,
			},
		},
		required = { "code" },
	},
	example = 'gizmo.run_luau({code: "return gizmo.Count(gizmo.Find(workspace))"})',
	tags = { title = "Run Luau", destructive = true },
	timeoutMs = 70000,
}

-- MessageOut lands one or two frames after the print that caused it, so the snippet's last lines
-- would be missing without waiting until a frame goes by with nothing new.
local OUTPUT_SETTLE = { minFrames = 3, maxFrames = 15 }

local function WaitForOutputToSettle()
	for frame = 1, OUTPUT_SETTLE.maxFrames do
		local writtenBefore: number = Buffer.written
		task.wait()
		if frame >= OUTPUT_SETTLE.minFrames and Buffer.written == writtenBefore then
			return
		end
	end
end

local function capLoggedLines(logged: { { severity: string, text: string } }): ({ string }, boolean)
	if #logged == 0 then
		return {}, false
	end

	local raw: { string } = table.create(#logged)
	for _, entry in logged do
		table.insert(raw, `  [{entry.severity}] {entry.text}`)
	end

	local truncated = false
	local kept: { string } = raw
	if #raw > MAX_OUTPUT_LINES then
		truncated = true
		local headCount = math.floor(MAX_OUTPUT_LINES * 0.6)
		local tailCount = MAX_OUTPUT_LINES - headCount
		local dropped = #raw - MAX_OUTPUT_LINES
		kept = {}
		for i = 1, headCount do
			table.insert(kept, raw[i])
		end
		table.insert(kept, `  …(+{dropped} lines dropped; use get_logs for full output)`)
		for i = #raw - tailCount + 1, #raw do
			table.insert(kept, raw[i])
		end
	end

	local joined = table.concat(kept, "\n")
	if #joined > MAX_OUTPUT_CHARS then
		truncated = true
		local half = math.floor(MAX_OUTPUT_CHARS * 0.6)
		local tail = MAX_OUTPUT_CHARS - half
		local omitted = #joined - MAX_OUTPUT_CHARS
		return {
			`{string.sub(joined, 1, half)}\n  …(+{omitted} chars dropped; use get_logs for full output)\n{string.sub(joined, #joined - tail + 1)}`,
		}, true
	end

	return kept, truncated
end

function Tool.Run(arguments: {
	code: string?,
	vm: string?,
	timeoutSeconds: number?,
	waitUntil: string?,
	format: string?,
	_libs: { [string]: Libs.LibPayload }?,
	_libsDeleted: { string }?,
	_defineLib: { name: string, hash: string, source: string }?,
	-- The server sets this for code it knows can't log, which skips the wait for trailing output.
	_quiet: boolean?,
}): Result
	-- Server-initiated library definition/compile check
	local defineLib = arguments._defineLib
	if type(defineLib) == "table" and type(defineLib.name) == "string" and type(defineLib.source) == "string" then
		local okDef, exportsOrErr = Libs.Define(defineLib.name, tostring(defineLib.hash or ""), defineLib.source)
		if not okDef then
			return { content = { { type = "text", text = tostring(exportsOrErr) } }, isError = true }
		end
		local payload = { ok = true, value = { name = defineLib.name, exports = exportsOrErr }, logs = {} }
		return {
			content = { { type = "text", text = `defined lib {defineLib.name}` } },
			structuredContent = payload,
		}
	end

	Libs.Sync(arguments._libs, arguments._libsDeleted)

	local code = arguments.code
	if type(code) ~= "string" or code == "" then
		return { content = { { type = "text", text = "code must be a non-empty string" } }, isError = true }
	end

	local waitUntil: string? = arguments.waitUntil
	if waitUntil ~= nil and (type(waitUntil) ~= "string" or waitUntil == "") then
		return { content = { { type = "text", text = "waitUntil needs a Luau body" } }, isError = true }
	end

	local timeout = math.clamp(arguments.timeoutSeconds or 10, 1, MAX_TIMEOUT)
	local cursor = Buffer.written

	local wantsJson: boolean = arguments.format == "json"
	local ok: boolean
	local rendered: string = ""
	local jsonValue: any = nil
	local directive: { [string]: any }? = nil
	local copied: string? = nil

	if arguments.vm == "game" then
		ok, rendered, jsonValue = GameVm.Run(code, {
			timeoutSeconds = timeout,
			waitUntil = waitUntil,
			format = if wantsJson then "json" else "text",
		})
	else
		Libs.Preload(`{code}\n{waitUntil or ""}`)
		local watchedRequire, copiedModule = Inject.WatchedRequire()
		local produced: any
		ok, produced = Inject.Run(code, Env.Proxy, timeout, waitUntil, watchedRequire)
		copied = copiedModule()
		-- A snippet asks for work on the Gizmo server -- writing a Canvas recording out as a PNG, or
		-- its own bytes out as a file -- by returning a table with a postProcess field. It rides back untouched.
		directive = if ok and type(produced) == "table" then produced.postProcess else nil

		if directive then
			rendered = `a {tostring(directive.kind)} job for the Gizmo server to finish`
		elseif not ok then
			rendered = tostring(produced)
		elseif wantsJson then
			ok, jsonValue = pcall(Serialize.ToJsonValue, produced)
			if not ok then rendered = `the code ran, but {jsonValue}` end
		else
			rendered = Serialize.Render(produced)
		end
	end

	if not arguments._quiet then
		WaitForOutputToSettle()
	end
	local logged = Buffer.Since(cursor)
	local cappedLines, logsTruncated = capLoggedLines(logged)

	local note: string? = if copied
		then `{copied} was a fresh copy here, not the running game's; vm="game" reads the live one`
		else nil

	-- The server writes the text for a structured result, so a success doesn't send its value twice.
	if ok and wantsJson and not directive then
		local structuredOnly: any = {
			structuredContent = {
				ok = true,
				value = jsonValue,
				logs = cappedLines,
				truncated = if logsTruncated then true else nil,
				note = note,
			},
		}
		return structuredOnly
	end

	local parts = { if ok then `returned: {rendered}` else `error: {rendered}` }
	if note then
		table.insert(parts, `note: {note}`)
	end
	if #cappedLines > 0 then
		-- Studio logs everything to one place, so a noisy game script can land in here too.
		table.insert(parts, `output during the run:\n{table.concat(cappedLines, "\n")}`)
	end

	local structured: { [string]: any }? = nil
	if wantsJson and not directive then
		structured = {
			ok = false,
			value = rendered,
			logs = cappedLines,
			truncated = if logsTruncated then true else nil,
			note = note,
		}
	end

	return {
		content = { { type = "text", text = table.concat(parts, "\n\n") } },
		structuredContent = structured,
		isError = not ok,
		postProcess = directive,
	}
end

return Tool
