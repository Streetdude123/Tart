if not gizmo.Remotes or not gizmo.Remotes.Shapes then
	return {}
end
local remote = game:GetService("ReplicatedStorage"):WaitForChild("Remotes"):WaitForChild("Odd")
local path = remote:GetFullName()
gizmo.Remotes.Watch(remote)
local deadline = os.clock() + 3
repeat
	task.wait(0.1)
	for _, shape in gizmo.Remotes.Shapes() do
		if shape.remote == path then
			local isTicket = type(shape.sample) == "table" and shape.sample.handover ~= nil
			return { ticket = if isTicket then game:GetService("HttpService"):JSONEncode(shape.sample) else nil, signature = shape.signature }
		end
	end
until os.clock() > deadline
error("Remotes.Watch heard nothing on Odd in 3 seconds")
