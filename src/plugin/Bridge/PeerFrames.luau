--!strict

-- What this window's connection carries for the playtest DataModels it relays for, each frame as `peer <number> <body>`.
-- server/src/bridge/peer-frames.ts is the server's copy and says what each body means. test-studio-sim.mjs holds the two together.

local PREFIX = "peer "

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
}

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
