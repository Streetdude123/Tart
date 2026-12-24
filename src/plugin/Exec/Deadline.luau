--!strict

-- The one clock of a call. It is made where the call enters the plugin and handed to everything done for
-- it, so no layer can give up, or go on, on its own.

local Deadline = {}

export type Deadline = {
	-- The seconds the caller asked for, to say so when they run out.
	limit: number,
	-- os.clock() time.
	endsAt: number,
}

-- What crosses to the other VM.
export type Sent = { limit: number, left: number }

-- Nil seconds never run out.
function Deadline.In(seconds: number?): Deadline
	local limit: number = seconds or math.huge
	return { limit = limit, endsAt = os.clock() + limit }
end

function Deadline.Passed(deadline: Deadline): boolean
	return os.clock() >= deadline.endsAt
end

function Deadline.Send(deadline: Deadline): Sent?
	-- JSON has no infinity.
	if deadline.limit == math.huge then return nil end
	return { limit = deadline.limit, left = deadline.endsAt - os.clock() }
end

function Deadline.Receive(sent: Sent?): Deadline
	if not sent then return Deadline.In(nil) end
	return { limit = sent.limit, endsAt = os.clock() + sent.left }
end

return Deadline
