local State = (require :: any)(game:GetService("ServerScriptService"):WaitForChild("Fixture"):WaitForChild("State"))
local before = State.ticks
task.wait(0.35)
return { token = State.token, advanced = State.ticks - before }
