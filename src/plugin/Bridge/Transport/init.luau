--!strict

-- What the Bridge needs of a way to reach the Gizmo server. Each module in here is one.

export type Connection = {
	-- Sends frames in order, or says why it can't.
	send: (frames: { string }) -> (boolean, string?),
	-- Ends it for good; none of its handlers run again.
	close: () -> (),
}

export type Handlers = {
	opened: (connection: Connection) -> (),
	received: (raw: string) -> (),
	closed: () -> (),
}

export type Transport = {
	-- It opens again by itself after closing, so nobody has to dial again.
	returns: boolean,
	Dial: (url: string, handlers: Handlers) -> (Connection?, string?),
}

return {}
