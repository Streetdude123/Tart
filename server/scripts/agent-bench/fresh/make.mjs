// Four small Rojo games, each in a folder of its own, for fresh agents to work in.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const REPO = join(import.meta.dirname, "..", "..", "..", "..");
const { projectFor, OPENS } = await import(pathToFileURL(join(REPO, "server/scripts/live/build.mjs")));
const root = process.argv[2];

// Rojo leaves out a part's Position: only its CFrame is saved.
const at = (position) => [...position, 1, 0, 0, 0, 1, 0, 0, 0, 1];
const BASE = (extra = {}) => ({
	Baseplate: { $className: "Part", $properties: { Anchored: true, Size: [200, 2, 200], CFrame: at([0, -1, 0]), Color: [0.35, 0.55, 0.35] } },
	Spawn: { $className: "SpawnLocation", $properties: { Anchored: true, Size: [8, 1, 8], CFrame: at([0, 0.5, 0]), Neutral: true } },
	...extra,
});
const part = (Size, Position, Color) => ({ $className: "Part", $properties: { Anchored: true, Size, CFrame: at(Position), Color } });

const games = {
	CoinRush: {
		workspace: BASE({ Coins: { $className: "Folder" } }),
		files: {
			"src/server/Coins.server.luau": `local Players = game:GetService("Players")
local TweenService = game:GetService("TweenService")

local folder = workspace:WaitForChild("Coins")

local function onTouched(coin: BasePart, hit: BasePart)
	local player = Players:GetPlayerFromCharacter(hit.Parent :: Model)
	if not player then return end
	player:SetAttribute("Coins", (player:GetAttribute("Coins") or 0) + 1)
	local fade = TweenService:Create(coin, TweenInfo.new(0.4), { Transparency = 1, Position = coin.Position + Vector3.new(0, 4, 0) })
	fade:Play()
	fade.Completed:Wait()
	coin:Destroy()
end

for index = 1, 6 do
	local coin = Instance.new("Part")
	coin.Name = "Coin" .. index
	coin.Shape = Enum.PartType.Cylinder
	coin.Size = Vector3.new(0.4, 3, 3)
	coin.Color = Color3.fromRGB(255, 200, 40)
	coin.Anchored = true
	coin.CanCollide = false
	coin.Position = Vector3.new(0, 3, -10 - index * 8)
	coin.Parent = folder
	coin.Touched:Connect(function(hit)
		onTouched(coin, hit)
	end)
end
`,
			"src/client/Hud.client.luau": `local player = game:GetService("Players").LocalPlayer

local gui = Instance.new("ScreenGui")
gui.Name = "Hud"
gui.ResetOnSpawn = false
gui.Parent = player:WaitForChild("PlayerGui")

local label = Instance.new("TextLabel")
label.Name = "Coins"
label.Size = UDim2.fromOffset(220, 60)
label.Position = UDim2.fromOffset(20, 20)
label.TextScaled = true
label.BackgroundColor3 = Color3.fromRGB(30, 30, 30)
label.TextColor3 = Color3.fromRGB(255, 220, 90)
label.Parent = gui

local function show()
	label.Text = "Coins: " .. tostring(player:GetAttribute("Coins") or 0)
end
player:GetAttributeChangedSignal("Coins"):Connect(show)
show()
`,
		},
	},
	SlideDoor: {
		workspace: BASE({
			WallLeft: part([20, 14, 1], [-16, 7, -30], [0.6, 0.6, 0.62]),
			WallRight: part([20, 14, 1], [16, 7, -30], [0.6, 0.6, 0.62]),
			Door: part([12, 14, 0.8], [0, 7, -30], [0.8, 0.3, 0.2]),
		}),
		files: {
			"src/client/Door.client.luau": `local RunService = game:GetService("RunService")
local TweenService = game:GetService("TweenService")

local player = game:GetService("Players").LocalPlayer
local door = workspace:WaitForChild("Door") :: BasePart
local closed = door.CFrame
local open = closed * CFrame.new(11, 0, 0)
local isOpen = false

local function slide(goal: CFrame)
	TweenService:Create(door, TweenInfo.new(0.9, Enum.EasingStyle.Quad), { CFrame = goal }):Play()
end

local function settle()
	-- Keeps the door where it belongs if something bumped it.
	local rest = if isOpen then open else closed
	if (door.CFrame.Position - rest.Position).Magnitude > 0.5 then door.CFrame = closed end
end

RunService.Heartbeat:Connect(function()
	local character = player.Character
	local root = character and character:FindFirstChild("HumanoidRootPart")
	if not root then return end
	local isNear = (root.Position - closed.Position).Magnitude < 16
	if isNear == isOpen then return end
	isOpen = isNear
	slide(if isOpen then open else closed)
	task.delay(0.45, settle)
end)
`,
		},
	},
	StartMenu: {
		workspace: BASE(),
		files: {
			"src/server/Join.server.luau": `local ReplicatedStorage = game:GetService("ReplicatedStorage")

-- Stands for loading the player's save.
task.wait(6)
local join = Instance.new("RemoteEvent")
join.Name = "Join"
join.Parent = ReplicatedStorage
join.OnServerEvent:Connect(function(player)
	player:SetAttribute("IsPlaying", true)
end)
`,
			"src/client/Menu.client.luau": `local ReplicatedStorage = game:GetService("ReplicatedStorage")
local player = game:GetService("Players").LocalPlayer

local gui = Instance.new("ScreenGui")
gui.Name = "Menu"
gui.IgnoreGuiInset = true
gui.ResetOnSpawn = false
gui.Parent = player:WaitForChild("PlayerGui")

local back = Instance.new("Frame")
back.Name = "Back"
back.Size = UDim2.fromScale(1, 1)
back.BackgroundColor3 = Color3.fromRGB(20, 24, 40)
back.Parent = gui

local loading = Instance.new("TextLabel")
loading.Name = "Loading"
loading.Size = UDim2.fromOffset(400, 60)
loading.AnchorPoint = Vector2.new(0.5, 0.5)
loading.Position = UDim2.fromScale(0.5, 0.5)
loading.BackgroundTransparency = 1
loading.TextColor3 = Color3.new(1, 1, 1)
loading.TextScaled = true
loading.Text = "Loading..."
loading.Parent = back

task.wait(3)
loading:Destroy()

local play = Instance.new("TextButton")
play.Name = "Play"
play.Size = UDim2.fromOffset(260, 80)
play.AnchorPoint = Vector2.new(0.5, 0.5)
play.Position = UDim2.fromScale(0.5, 0.5)
play.Text = "Play"
play.TextScaled = true
play.BackgroundColor3 = Color3.fromRGB(80, 200, 120)
play.Parent = back

play.Activated:Connect(function()
	local join = ReplicatedStorage:FindFirstChild("Join")
	if not join then return end
	join:FireServer()
	gui.Enabled = false
end)
`,
		},
	},
	JumpPad: {
		workspace: BASE({
			Pad: part([8, 1, 8], [0, 0.5, -20], [0.9, 0.4, 0.9]),
			Ledge: part([24, 2, 16], [0, 29, -40], [0.5, 0.5, 0.7]),
		}),
		files: {
			"src/server/Pad.server.luau": `local UP = 90
local FORWARD = 20

local pad = workspace:WaitForChild("Pad") :: BasePart
local last: { [Model]: number } = {}

pad.Touched:Connect(function(hit)
	local character = hit.Parent :: Model
	local root = character:FindFirstChild("HumanoidRootPart") :: BasePart?
	if not root or os.clock() - (last[character] or 0) < 1 then return end
	last[character] = os.clock()
	local player = game:GetService("Players"):GetPlayerFromCharacter(character)
	if not player then return end
	local launch = game:GetService("ReplicatedStorage"):FindFirstChild("Launch") :: RemoteEvent
	launch:FireClient(player, Vector3.new(0, UP, -FORWARD))
end)
`,
			"src/client/Launch.client.luau": `local launch = game:GetService("ReplicatedStorage"):WaitForChild("Launch") :: RemoteEvent
local player = game:GetService("Players").LocalPlayer

launch.OnClientEvent:Connect(function(velocity: Vector3)
	local character = player.Character
	local root = character and character:FindFirstChild("HumanoidRootPart") :: BasePart?
	if root then root.AssemblyLinearVelocity = velocity end
end)
`,
		},
		storage: { Launch: { $className: "RemoteEvent" } },
	},
};

for (const [name, { workspace, files, storage = {} }] of Object.entries(games)) {
	const folder = join(root, name);
	rmSync(folder, { recursive: true, force: true });
	const project = projectFor(name, OPENS, "one");
	Object.assign(project.tree.Workspace, workspace);
	if (files["src/server/" + Object.keys(files).find((f) => f.includes("/server/"))?.split("/").at(-1)]) project.tree.ServerScriptService = { Game: { $path: "src/server" } };
	project.tree.StarterPlayer = { StarterPlayerScripts: { Game: { $path: "src/client" } } };
	project.tree.ReplicatedStorage = storage;
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, "rokit.toml"), `[tools]\nrojo = "rojo-rbx/rojo@7.7.0"\n`);
	writeFileSync(join(folder, "default.project.json"), JSON.stringify(project, null, 2));
	for (const [path, source] of Object.entries(files)) {
		mkdirSync(dirname(join(folder, path)), { recursive: true });
		writeFileSync(join(folder, path), source);
	}
}
