-- Goes ahead of Rojo's own start script (server/src/studio/rojo-plugin.ts), as Rojo's plugin has no way in for others: https://github.com/rojo-rbx/rojo/pull/639
if plugin and game:GetService("RunService"):IsEdit() then
	local MOST_NAMED = 20

	local door = Instance.new("BindableFunction")
	door.Name = "TartRojoDoor"
	door.Archivable = false
	plugin.Unloading:Connect(function()
		door:Destroy()
	end)

	local app: any
	local asking: any
	local applied: any
	local wanted: any
	local guard: (session: any, to: any) -> ()
	local failure: string?
	-- Rojo's App shows these only once its panel is drawn, which with the display off is never.
	local last = { status = "NotConnected" } :: any

	local function take()
		local Component = require(script.Parent.Packages.Roact).Component
		local extend = Component.extend
		local class
		function Component.extend(self, name, ...)
			local made = extend(self, name, ...)
			if name == "App" then
				class = made
			end
			return made
		end
		local ok, err = pcall(require, script.App)
		Component.extend = extend
		assert(ok, err)
		for _, method in { "init", "startSession", "getPriorSyncInfo", "isSyncLockAvailable" } do
			assert(class and class[method], `its App has no {method}`)
		end
		local ServeSession = require(script.ServeSession)
		local onStatusChanged = ServeSession.onStatusChanged
		function ServeSession.onStatusChanged(self, callback)
			return onStatusChanged(self, function(status, detail)
				last = { status = status, detail = detail, address = self.__apiContext.__baseUrl }
				return callback(status, detail)
			end)
		end
		-- Rojo's own reconnect as it loads doesn't look whether something else was quicker, and two sessions add everything twice.
		local startSession = class.startSession
		function class.startSession(self)
			if last.status == "Connecting" or last.status == "Connected" then
				return
			end
			applied = nil
			startSession(self)
			-- It is nil where Rojo couldn't start one.
			if self.serveSession then
				guard(self.serveSession, wanted)
			end
		end
		local init = class.init
		function class.init(self, ...)
			app = self
			return init(self, ...)
		end
	end

	local function named(all: { string }, name: string)
		if #all < MOST_NAMED then
			table.insert(all, name)
		end
	end

	local function changesIn(instanceMap: any, patch: any): any
		local changes = { deletes = {}, deleted = #patch.removed, edits = {}, edited = 0, added = 0 }
		for _, gone in patch.removed do
			local instance = if typeof(gone) == "Instance" then gone else instanceMap.fromIds[gone]
			named(changes.deletes, if instance then `{instance:GetFullName()} ({instance.ClassName})` else tostring(gone))
		end
		for _, update in patch.updated do
			local instance = instanceMap.fromIds[update.id]
			local what = {}
			for property in update.changedProperties do
				table.insert(what, property)
			end
			if update.changedClassName then
				table.insert(what, "ClassName")
			end
			-- Studio names the place after its file, so Rojo has that to change each time.
			if instance == game and #what == 0 then
				continue
			end
			table.sort(what)
			changes.edited += 1
			named(changes.edits, `{if instance then instance:GetFullName() else update.id}: {table.concat(what, ", ")}`)
		end
		for _ in patch.added do
			changes.added += 1
		end
		return changes
	end

	local function look(): any
		if not app then
			return { status = "Broken", failure = failure or "its App never started" }
		end
		local isConnected = last.status == "Connected"
		return {
			status = if asking then "Asking" else last.status,
			project = if isConnected then last.detail else nil,
			address = if last.status == "NotConnected" or last.status == "Disconnected" then nil else last.address,
			failure = if last.status == "Disconnected" and last.detail then tostring(last.detail) else nil,
			before = app:getPriorSyncInfo().projectName,
			changes = asking or applied,
		}
	end

	local function mayAccept(changes: any, to: any): boolean
		return to.isSure or (to.isKnown and changes.deleted == 0)
	end

	-- Every session comes through here, also one that Rojo or a person started, for which `to` is nil.
	function guard(session: any, to: any)
		local ask = session.__userConfirmCallback
		session:setConfirmCallback(function(instanceMap, patch, server)
			-- Studio makes these two itself, so a Workspace kept in files often lacks them. Without them Rojo often has nothing left to ask.
			for at = #patch.removed, 1, -1 do
				local gone = patch.removed[at]
				if gone == workspace.CurrentCamera or gone == workspace.Terrain then
					table.remove(patch.removed, at)
				end
			end
			local changes = changesIn(instanceMap, patch)
			local answer = "Accept"
			if not to or not mayAccept(changes, to) then
				if to and to.isUnasked then
					return "Abort"
				end
				if to then
					-- Rojo asks no more about a project that this window has synced with.
					app.knownProjects[server.projectName] = nil
				end
				asking = changes
				answer = ask(instanceMap, patch, server)
				asking = nil
			end
			applied = if answer == "Accept" then changes else nil
			return answer
		end)
	end

	local function start(to: any)
		app.setHost(to.host)
		app.setPort(to.port)
		local isFree, owner = app:isSyncLockAvailable()
		if not isFree then
			last = { status = "Disconnected", detail = `{owner} is syncing this place already` }
			return
		end
		wanted = to
		app:startSession()
		wanted = nil
	end

	-- Rojo's own session may be with another server than the one meant.
	local function isAnswered(to: any): boolean
		local isSame = last.address == `http://localhost:{to.port}` or last.address == `http://127.0.0.1:{to.port}`
		return asking ~= nil and isSame and mayAccept(asking, to)
	end

	function door.OnInvoke(to: any): any
		if to and app then
			if last.status == "NotConnected" or last.status == "Disconnected" then
				start(to)
			end
			local ends = os.clock() + to.withinSeconds
			repeat
				if isAnswered(to) then
					app.confirmationBindable:Fire("Accept")
				end
				task.wait()
			until last.status ~= "Connecting" or (asking and not isAnswered(to)) or os.clock() > ends
		end
		return look()
	end

	local ok, err = pcall(take)
	if not ok then
		failure = tostring(err)
	end
	door.Parent = game:GetService("CoreGui")
end

