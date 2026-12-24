--!strict

-- What the Bridge needs of a way to reach the Gizmo server. Each module in here is one.

export type Address = { port: string, token: string }

export type Connection = {
	-- Sends frames in order, or says why it can't. `lost` hears of a frame that fails after this returned.
	send: (frames: { string }, lost: ((reason: string) -> ...any)?) -> (boolean, string?),
	-- Ends it for good; none of its handlers run again.
	close: () -> (),
	-- The server takes several frames at once, one per line. Only HTTP uses it.
	batch: boolean?,
}

export type Handlers = {
	opened: (connection: Connection) -> (),
	received: (raw: string) -> (),
	-- `reached` is whether the server was ever on the other end.
	closed: (reached: boolean) -> (),
}

export type Transport = {
	kind: string,
	-- It opens again by itself after closing, so nobody has to dial again.
	returns: boolean,
	Dial: (address: Address, handlers: Handlers) -> (Connection?, string?),
}

return {}
