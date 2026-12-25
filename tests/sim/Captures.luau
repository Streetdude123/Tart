--!strict

-- CaptureService and the render steps it depends on, as measured in Studio 0.752:
-- - a picture shows the next frame drawn after it was asked for, never the one being drawn
-- - Studio takes one every three frames; one asked for sooner waits, and after six frames is dropped without a word
-- - it's on disk, and the callback runs, some frames after that

local FRAMES_APART = 3
local FRAMES_KEPT = 6
local FRAMES_UNTIL_READY = 5

export type Taken = { shown: any, askedShowing: any, ui: string, late: number }

-- `look` says what the view shows, and `failure` how a picture goes wrong, if it does.
return function(look: () -> any, failure: ((index: number) -> string?)?): any
	local bound: { [string]: { priority: number, run: (number) -> () } } = {}
	local asked: { any } = {}
	local coming: { any } = {}
	local frame, free = 0, 0
	local world: any = { taken = {} :: { Taken }, dropped = 0 }

	world.service = {
		TakeScreenshotCaptureAsync = function(_: any, done: any, how: any)
			table.insert(asked, { frame = frame, showing = look(), done = done, ui = how.UICaptureMode })
		end,
	}
	function world.Bind(_: any, name: string, priority: number, run: (number) -> ())
		assert(not bound[name], `{name} is bound already`)
		bound[name] = { priority = priority, run = run }
	end
	function world.Unbind(_: any, name: string)
		bound[name] = nil
	end
	function world.Bound(): number
		local count = 0
		for _ in bound do
			count += 1
		end
		return count
	end

	-- Draws one frame. `steps` are the game's own, by priority.
	function world.Frame(steps: { any }?)
		frame += 1
		local order: { any } = table.clone(steps or {})
		for _, binding in bound do
			table.insert(order, binding)
		end
		table.sort(order, function(a: any, b: any): boolean
			return a.priority < b.priority
		end)
		for _, step in order do
			step.run(1 / 60)
		end

		while asked[1] and frame - asked[1].frame > FRAMES_KEPT do
			table.remove(asked, 1)
			world.dropped += 1
		end
		local request = asked[1]
		if request and request.frame < frame and frame >= free then
			table.remove(asked, 1)
			free = frame + FRAMES_APART
			table.insert(world.taken, { shown = look(), askedShowing = request.showing, ui = request.ui, late = frame - request.frame - 1 })
			table.insert(coming, { at = frame + FRAMES_UNTIL_READY, done = request.done, result = failure and failure(#world.taken) or "Success" })
		end
		while coming[1] and coming[1].at <= frame do
			local picture = table.remove(coming, 1)
			picture.done(if picture.result == "Success" then "Success" else { Name = picture.result })
		end
	end
	return world
end
