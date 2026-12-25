--!strict

-- For test-studio-sim.mjs: prints the frames the plugin writes, and what it reads in those it's given.

local process = require("@lune/process")
local serde = require("@lune/serde")
local PeerFrames = require("../../src/plugin/Bridge/PeerFrames")

local given: any = serde.decode("json", process.args[1])
local write = PeerFrames.Write

local read: { any } = {}
for index, frame in given.frames do
	local number: number?, body: string = PeerFrames.Read(frame)
	read[index] = { number = number, body = body, url = PeerFrames.Address(body) }
end
print(serde.encode("json", {
	written = {
		opened = write(1, PeerFrames.OPENED),
		gone = write(1, PeerFrames.GONE),
		moved = write(1, PeerFrames.MOVED),
		stay = write(1, PeerFrames.STAY),
		server = write(1, PeerFrames.Ready(given.test)),
		client = write(12, PeerFrames.Ready(given.test, 3)),
		payload = write(1, given.payload),
		carry = PeerFrames.CARRY,
	},
	read = read,
}))
