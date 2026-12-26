--!strict

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")

local Analytics = require(script.Parent.Analytics)
local Footwork = require(script.Parent.Footwork)

local GATES = { "A", "B", "C", "D" }
local REACH = 10

local terminal = workspace:WaitForChild("Terminal")
local machine = terminal:WaitForChild("Machine") :: BasePart
local remotes = ReplicatedStorage:WaitForChild("Remotes")
local ticket = remotes:WaitForChild("Ticket") :: RemoteEvent

local random = Random.new()
type Trip = { gate: string, at: number, isAboard: boolean, wrong: string? }
local trips: { [Player]: Trip } = {}

local function rootOf(player: Player): BasePart?
	return player.Character and player.Character:FindFirstChild("HumanoidRootPart") :: BasePart?
end

ticket.OnServerEvent:Connect(function(player: Player)
	local root = rootOf(player)
	if trips[player] or not root or (root.Position - machine.Position).Magnitude > REACH then return end
	local gate = GATES[random:NextInteger(1, #GATES)]
	trips[player] = { gate = gate, at = os.clock(), isAboard = false }
	ticket:FireClient(player, `Ticket printed. Walk through gate {gate} to board.`)
end)

local function gateAt(at: Vector3): string?
	for _, name in GATES do
		local arch = terminal:FindFirstChild(`Gate {name}`)
		local mat = arch and arch:FindFirstChild("Mat") :: BasePart?
		if not mat then continue end
		local off = mat.CFrame:PointToObjectSpace(at)
		if math.abs(off.X) < mat.Size.X / 2 and math.abs(off.Z) < mat.Size.Z / 2 then return name end
	end
	return nil
end

RunService.Heartbeat:Connect(function()
	for _, player in Players:GetPlayers() do
		local trip, root = trips[player], rootOf(player)
		if not trip or not root or trip.isAboard then continue end
		local gate = gateAt(root.Position)
		if gate ~= trip.gate then
			if gate and gate ~= trip.wrong then ticket:FireClient(player, `This is gate {gate}. Your ticket is for gate {trip.gate}.`) end
			trip.wrong = gate
			continue
		end
		trip.isAboard = true
		local seat = random:NextInteger(100, 999)
		ticket:FireClient(player, `Welcome aboard! You have seat {seat}.`)
		local isReal = Footwork.pressed(player, "F", trip.at) and Footwork.strolled(player, 60)
		Analytics.send("boarding", { gate = gate, seat = seat, real = isReal })
	end
end)

Footwork.start()
