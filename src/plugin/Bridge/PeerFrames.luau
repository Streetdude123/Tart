--!strict

-- What this window's connection carries for the playtest DataModels it relays for, each frame as `peer <number> <body>`.
-- server/src/bridge/peer-frames.ts is the server's copy and says what each body means. test-studio-sim.mjs holds the two together.
-- The window's own words to a DataModel go over the same link, so they are here too, though the server never sees them.

local PREFIX = "peer "
local UP = "up "

local PeerFrames = {
	OPENED = "+",
	GONE = "-",
	MOVED = "moved",
	STAY = "stay",
	-- These two come with something after them.
	READY = "ready ",
	SOCKET = "socket ",
	-- Goes over a DataModel's own socket, as its first frame.
	CARRY = "carry",
	-- The server can't be heard any more.
	DOWN = "down",
}

-- The server can be heard. What the DataModel answers starts with this, so that an answer to an earlier one is known.
function PeerFrames.Up(greeting: string): string
	return UP .. greeting
end

function PeerFrames.IsUp(body: string): boolean
	return string.sub(body, 1, #UP) == UP
end

-- `test` is the playtest it is part of. A client adds the number it has and the one Studio gave its player, each 0 when there is none.
function PeerFrames.Answer(up: string, test: string, own: number?, studio: number?): string
	return if own then `{up} {test} {own} {studio or 0}` else `{up} {test}`
end

-- The `up` it answers, then what Answer was given. Nothing for anything else.
function PeerFrames.ReadAnswer(body: string): (string?, string?, number?, number?)
	local up: string?, test: string?, own: string?, studio: string? = string.match(body, `^({UP}%S+) (%S+) ?(%d*) ?(%d*)$`)
	return up, test, tonumber(own), tonumber(studio)
end

function PeerFrames.Ready(test: string, player: number?): string
	return PeerFrames.READY .. if player then `{test} {player}` else test
end

function PeerFrames.Address(body: string): string?
	return if string.sub(body, 1, #PeerFrames.SOCKET) == PeerFrames.SOCKET then string.sub(body, #PeerFrames.SOCKET + 1) else nil
end

function PeerFrames.Write(number: number, body: string): string
	return `{PREFIX}{number} {body}`
end

-- Nothing for a frame of the window's own.
function PeerFrames.Read(frame: string): (number?, string)
	if string.sub(frame, 1, #PREFIX) ~= PREFIX then return nil, "" end
	-- Not a pattern for all of it, because a frame can be megabytes.
	local space: number = string.find(frame, " ", #PREFIX + 1, true) or #frame
	return tonumber(string.sub(frame, #PREFIX + 1, space - 1)) or 0, string.sub(frame, space + 1)
end

return PeerFrames
