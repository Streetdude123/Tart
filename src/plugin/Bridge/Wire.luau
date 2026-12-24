--!strict

-- How a message crosses to the server. What one frame can take is known here and nowhere else: callers send
-- whatever they have, and hear why when it can't be sent.

local Serialize = require(script.Parent.Parent.Exec.Serialize)

local MB = 1024 * 1024
-- The most one frame carries. The server takes no more in one, whichever way it came.
local FRAME_BYTES = 4 * MB
local OLD_SERVER_BYTES = 8 * MB

local Wire = {}

-- What the server said in its hello: `parts` when it can put a cut message back together, `relay` when it
-- takes a window's playtests through the window's own connection.
export type Server = { maxMessageBytes: number?, parts: boolean?, relay: boolean?, cancelInvoke: boolean?, player: number? }

local nextName: number = 0

local function megabytes(bytes: number): string
	return `{math.ceil(bytes / MB * 10) / 10} MB`
end

-- A message as the frames that carry it, in order, or why it can't go.
function Wire.Frames(message: string, server: Server): ({ string }?, string?)
	local limit: number = server.maxMessageBytes or OLD_SERVER_BYTES
	if #message > limit then
		return nil, `it is {megabytes(#message)} and this server takes {megabytes(limit)}; ask for less or raise GIZMO_MAX_MESSAGE_MB`
	end
	if #message <= FRAME_BYTES or not server.parts then return { message }, nil end

	local pieces: { string } = {}
	local from: number = 1
	while from <= #message do
		-- A frame is text, so no frame may end inside a character.
		local piece: string = Serialize.Clip(message, FRAME_BYTES, from)
		table.insert(pieces, piece)
		from += #piece
	end
	nextName += 1
	for index: number, piece: string in pieces do
		pieces[index] = `part {nextName} {index} {#pieces} {piece}`
	end
	return pieces, nil
end

-- Puts the messages of one connection back together. Gives nil while more of one is on the way.
function Wire.Joiner(): (frame: string) -> string?
	local open: { [string]: { string } } = {}
	return function(frame: string): string?
		if string.sub(frame, 1, 5) ~= "part " then return frame end
		local name, index, count, from = string.match(frame, "^part (%w+) (%d+) (%d+) ()")
		if not name then return frame end
		if index == "1" then open[name] = {} end
		local pieces: { string }? = open[name]
		if not pieces or #pieces ~= (tonumber(index) :: number) - 1 then
			open[name] = nil
			return nil
		end
		table.insert(pieces, string.sub(frame, from :: any))
		if index ~= count then return nil end
		open[name] = nil
		return table.concat(pieces)
	end
end

return Wire
