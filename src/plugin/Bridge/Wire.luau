--!strict

-- How a message crosses each transport. What a transport can take is known here and nowhere else: callers send
-- whatever they have, and hear why when it can't be sent.

local Serialize = require(script.Parent.Parent.Exec.Serialize)

local MB = 1024 * 1024
-- The most one frame carries. HttpService refuses a body over 1024 KB, and a little is kept for the part's header.
-- A link's frames go on over the window's socket as they are, so they are cut to fit that.
local FRAME_BYTES: { [string]: number } = { websocket = 4 * MB, link = 4 * MB, http = 1000 * 1024 }
local OLD_SERVER_BYTES = 8 * MB

local Wire = {}

-- What the server said in its hello: `parts` when it can put a cut message back together, `relay` when it
-- takes a window's playtests through the window's own connection.
export type Server = { maxMessageBytes: number?, parts: boolean?, relay: boolean?, cancelInvoke: boolean? }

local nextName: number = 0

local function megabytes(bytes: number): string
	return `{math.ceil(bytes / MB * 10) / 10} MB`
end

-- A message as the frames that carry it, in order, or why it can't go.
function Wire.Frames(message: string, transport: string, server: Server): ({ string }?, string?)
	local limit: number = server.maxMessageBytes or OLD_SERVER_BYTES
	if #message > limit then
		return nil, `it is {megabytes(#message)} and this server takes {megabytes(limit)}; ask for less or raise GIZMO_MAX_MESSAGE_MB`
	end
	local frameBytes: number = FRAME_BYTES[transport]
	if #message <= frameBytes then return { message }, nil end
	if not server.parts then
		if transport == "websocket" then return { message }, nil end
		return nil, `it is {megabytes(#message)}, which only a newer Gizmo server can take from a playtest; update it`
	end

	local pieces: { string } = {}
	local from: number = 1
	while from <= #message do
		-- Every transport carries text, so no frame may end inside a character.
		local piece: string = Serialize.Clip(message, frameBytes, from)
		table.insert(pieces, piece)
		from += #piece
	end
	nextName += 1
	for index: number, piece: string in pieces do
		pieces[index] = `part {nextName} {index} {#pieces} {piece}`
	end
	return pieces, nil
end

return Wire
