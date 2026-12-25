// Whether `profile_scripts` with nothing asked names what makes a game laggy, in games broken one way each, and finds a healthy one well.

import { withScripts } from "./studio.mjs";

const NAME = "TartLiveLaggy";
const MOST_CHARACTERS = 500;

const PART = `local function newPart(parent, name, size, position)
	local part = Instance.new("Part")
	part.Name = name
	part.Size = size
	part.Position = position
	part.Anchored = true
	part.Parent = parent
	return part
end
`;

const SEARCHES = `local zombies, survivors = {}, {}
for index = 1, 700 do
	zombies[index] = { position = Vector3.new(math.random(-500, 500), 0, math.random(-500, 500)) }
	survivors[index] = { position = Vector3.new(math.random(-500, 500), 0, math.random(-500, 500)) }
end
local function pickTargets()
	for _, zombie in zombies do
		local nearest = math.huge
		for _, survivor in survivors do
			local distance = (survivor.position - zombie.position).Magnitude
			if distance < nearest then
				nearest = distance
				zombie.target = survivor
			end
		end
	end
end
game:GetService("RunService").Heartbeat:Connect(pickTargets)`;

const WAVES = `local SIZE = 420
local heights = table.create(SIZE * SIZE, 0)
local function animateWaves()
	local now = os.clock()
	for x = 1, SIZE do
		for z = 1, SIZE do
			heights[(x - 1) * SIZE + z] = math.sin(x * 0.3 + now) * 2 + math.sin(z * 0.2 + now * 1.7) + math.noise(x / 20, z / 20, now)
		end
	end
end
game:GetService("RunService").PreRender:Connect(animateWaves)`;

const SCANS = `${PART}
local scenery = Instance.new("Folder")
scenery.Name = "Scenery"
for index = 1, 3000 do
	newPart(scenery, "Rock", Vector3.new(2, 2, 2), Vector3.new(index % 60 * 4 - 120, 1, 60 + index // 60 * 3))
end
scenery.Parent = workspace
local guards = table.create(40, Vector3.zero)
local function lookForIntruders()
	for _, position in guards do
		for _, found in workspace:GetDescendants() do
			if found:IsA("Humanoid") and (found.RootPart.Position - position).Magnitude < 40 then found:SetAttribute("Spotted", true) end
		end
	end
end
game:GetService("RunService").Heartbeat:Connect(lookForIntruders)`;

// By the clock, so that it's as long a freeze on any machine.
const SAVES = `local HttpService = game:GetService("HttpService")
local inventory = {}
for index = 1, 500 do
	inventory[index] = { id = index, item = "Sword", level = index % 50, tags = { "rare", "traded" } }
end
local function autosaveProfiles()
	local startedAt = os.clock()
	repeat HttpService:JSONEncode(inventory) until os.clock() - startedAt >= 0.15
end
while task.wait(1) do
	autosaveProfiles()
end`;

const SNAPSHOTS = {
	server: `local remote = Instance.new("RemoteEvent")
remote.Name = "EnemySnapshot"
remote.Parent = game:GetService("ReplicatedStorage")
game:GetService("RunService").Heartbeat:Connect(function()
	local enemies = {}
	for index = 1, 80 do
		enemies[index] = { id = index, kind = "Skeleton", position = Vector3.new(math.random() * 100, 0, math.random() * 100), health = math.random(100), state = "Chasing" }
	end
	remote:FireAllClients(enemies)
end)`,
	client: `local latest
game:GetService("ReplicatedStorage"):WaitForChild("EnemySnapshot").OnClientEvent:Connect(function(enemies)
	latest = enemies
end)`,
};

const BULLETS = {
	server: `local remote = Instance.new("RemoteEvent")
remote.Name = "BulletMoved"
remote.Parent = game:GetService("ReplicatedStorage")
local latest = {}
remote.OnServerEvent:Connect(function(player, bullet)
	latest[bullet.id] = bullet
end)`,
	client: `local remote = game:GetService("ReplicatedStorage"):WaitForChild("BulletMoved")
game:GetService("RunService").PreRender:Connect(function()
	for index = 1, 20 do
		local at = Vector3.new(math.random() * 200, 5, math.random() * 200)
		remote:FireServer({ id = index, frame = CFrame.new(at), velocity = at.Unit * 300, hit = at * 2, weapon = "AssaultRifle", firedAt = os.clock() })
	end
end)`,
};

// The dots keep Luau from putting that small function's code into its caller's, where the profiler has no name for it.
const LEADERBOARD = {
	server: `local remote = Instance.new("RemoteFunction")
remote.Name = "GetLeaderboard"
remote.Parent = game:GetService("ReplicatedStorage")
local rows = {}
for index = 1, 200 do
	rows[index] = { rank = index, name = "Player" .. index, coins = index * 1000, wins = index % 90 }
end
remote.OnServerInvoke = function()
	return rows
end`,
	client: `local remote = game:GetService("ReplicatedStorage"):WaitForChild("GetLeaderboard")
local shown
local function pollLeaderboard(...)
	shown = remote:InvokeServer()
end
while true do
	pollLeaderboard()
	task.wait()
end`,
};

const COINS = `${PART}
local folder = Instance.new("Folder")
folder.Name = "SpinningCoins"
folder.Parent = workspace
local coins = {}
for index = 1, 400 do
	local coin = newPart(folder, "Coin", Vector3.new(0.4, 3, 3), Vector3.new(index % 20 * 8 - 80, 4, index // 20 * 8 - 80))
	coin.Shape = Enum.PartType.Cylinder
	coin.CanCollide = false
	table.insert(coins, coin)
end
game:GetService("RunService").Heartbeat:Connect(function(delta)
	for _, coin in coins do
		coin.CFrame *= CFrame.Angles(0, delta * 3, 0)
	end
end)`;

// Behind the player, so that nothing but physics has more to do. The arm keeps the crates from falling asleep.
const CRATES = `${PART}
local pit = Instance.new("Model")
pit.Name = "CratePit"
local center = Vector3.new(0, 0, 120)
for _, side in { Vector3.xAxis, -Vector3.xAxis, Vector3.zAxis, -Vector3.zAxis } do
	local isAlongX = side.X ~= 0
	newPart(pit, "Wall", if isAlongX then Vector3.new(2, 40, 36) else Vector3.new(36, 40, 2), center + side * 17 + Vector3.yAxis * 20)
end
local hub = newPart(pit, "Hub", Vector3.new(2, 2, 2), center + Vector3.yAxis * 3)
local arm = newPart(pit, "Arm", Vector3.new(28, 2, 2), hub.Position)
arm.CustomPhysicalProperties = PhysicalProperties.new(20, 0.3, 0)
arm.Anchored = false
local motor = Instance.new("HingeConstraint")
motor.Attachment0 = Instance.new("Attachment", hub)
motor.Attachment1 = Instance.new("Attachment", arm)
motor.Attachment0.Axis = Vector3.yAxis
motor.Attachment1.Axis = Vector3.yAxis
motor.ActuatorType = Enum.ActuatorType.Motor
motor.AngularVelocity = 3
motor.MotorMaxTorque = 1e9
motor.Parent = arm
local noCollision = Instance.new("NoCollisionConstraint")
noCollision.Part0 = hub
noCollision.Part1 = arm
noCollision.Parent = arm
for index = 0, 1199 do
	local position = center + Vector3.new(index % 12 * 2.4 - 13.2, 6 + index // 144 * 2.6, index // 12 % 12 * 2.4 - 13.2)
	newPart(pit, "Crate", Vector3.new(2, 2, 2), position).Anchored = false
end
pit.Parent = workspace`;

const FLOWERS = `${PART}
local function newModel(name)
	local model = Instance.new("Model")
	model.Name = name
	return model
end
local field = newModel("FlowerField")
for index = 0, 5999 do
	local row = index // 100
	newPart(field, "Blossom", Vector3.one, Vector3.new(index % 100 * 0.8 - 40, 1 + row * 0.4, -8 - row * 0.5)).Shape = Enum.PartType.Ball
end
field.Parent = workspace
local fence, barn = newModel("Fence"), newModel("Barn")
for index = 1, 40 do
	newPart(fence, "Post", Vector3.new(0.5, 4, 0.5), Vector3.new(index * 2 - 40, 2, -5))
end
for index = 1, 6 do
	newPart(barn, "Wall", Vector3.new(12, 10, 1), Vector3.new(-30, 5, -45 - index * 3))
end
fence.Parent = workspace
barn.Parent = workspace`;

const KEPT_BULLETS = `local activeBullets = {}
game:GetService("RunService").Heartbeat:Connect(function()
	for _ = 1, 3 do
		local bullet = Instance.new("Part")
		bullet.Anchored = true
		bullet.Position = Vector3.new(0, 50, 100)
		bullet.Parent = workspace
		table.insert(activeBullets, bullet)
		task.delay(0.1, function()
			bullet.Parent = nil
		end)
	end
end)`;

const HISTORY = `local history = {}
game:GetService("RunService").Heartbeat:Connect(function()
	for id = 1, 40 do
		table.insert(history, { id = id, time = os.clock(), position = Vector3.new(id, 0, math.random()), state = "Walking" })
	end
end)`;

const HOUSES = `${PART}
local template = Instance.new("Model")
template.Name = "House"
for index = 1, 6000 do
	newPart(template, "Plank", Vector3.new(2, 1, 1), Vector3.new(index % 40 * 2 - 40, 1 + index // 400, 60 + index // 40 % 10))
end
local function rebuildHouse()
	local house = template:Clone()
	house.Parent = workspace
	task.wait(0.5)
	house:Destroy()
end
while true do
	rebuildHouse()
	task.wait(0.3)
end`;

const LIFTS = `${PART}
local lifts = Instance.new("Folder")
lifts.Name = "Lifts"
lifts.Parent = workspace
local platforms = {}
for index = 1, 6 do
	platforms[index] = newPart(lifts, "Platform", Vector3.new(6, 1, 6), Vector3.new(index * 8 - 24, 2, -20))
end
while task.wait(0.1) do
	for _, platform in platforms do
		platform.CFrame = CFrame.new(platform.Position.X, 6 + math.sin(os.clock()) * 4, -20)
	end
end`;

const SHOP = `local gui = Instance.new("ScreenGui")
gui.Name = "ShopMenu"
local list = Instance.new("Frame")
list.Size = UDim2.fromScale(1, 1)
list.Parent = gui
local grid = Instance.new("UIGridLayout")
grid.CellSize = UDim2.fromOffset(40, 24)
grid.CellPadding = UDim2.fromOffset(2, 2)
grid.Parent = list
for index = 1, 400 do
	local item = Instance.new("CanvasGroup")
	item.Name = "Item"
	local price = Instance.new("TextLabel")
	price.Size = UDim2.fromScale(1, 1)
	price.Text = index .. "$"
	price.Parent = item
	Instance.new("UICorner").Parent = item
	Instance.new("UIStroke").Parent = item
	item.Parent = list
end
gui.Parent = game:GetService("Players").LocalPlayer:WaitForChild("PlayerGui")`;

const HEALTHY = {
	server: `${PART}
local remote = Instance.new("RemoteEvent")
remote.Name = "RoundTimer"
remote.Parent = game:GetService("ReplicatedStorage")
local village = Instance.new("Model")
village.Name = "Village"
for index = 1, 200 do
	newPart(village, "Brick", Vector3.new(4, 2, 2), Vector3.new(index % 20 * 4 - 40, 1 + index // 20 * 2, -60))
end
for index = 1, 30 do
	newPart(village, "Lantern", Vector3.one, Vector3.new(index * 3 - 45, 6, -30)).Shape = Enum.PartType.Ball
end
for index = 1, 10 do
	newPart(village, "Barrel", Vector3.new(2, 2, 2), Vector3.new(index * 4 - 20, 3, 20)).Anchored = false
end
local gate = newPart(village, "Gate", Vector3.new(6, 8, 1), Vector3.new(0, 4, -25))
village.Parent = workspace
local guards = {}
for index = 1, 20 do
	guards[index] = Vector3.new(index * 5, 0, 0)
end
local closest
game:GetService("RunService").Heartbeat:Connect(function(delta)
	gate.CFrame *= CFrame.Angles(0, delta, 0)
	closest = math.huge
	for _, player in game:GetService("Players"):GetPlayers() do
		for _, guard in guards do
			closest = math.min(closest, player:DistanceFromCharacter(guard))
		end
	end
end)
local left = 300
while task.wait(1) do
	left -= 1
	remote:FireAllClients(left)
	local spark = newPart(workspace, "Spark", Vector3.one, Vector3.new(0, 10, -30))
	game:GetService("Debris"):AddItem(spark, 0.5)
end`,
	client: `local left = 0
game:GetService("ReplicatedStorage"):WaitForChild("RoundTimer").OnClientEvent:Connect(function(seconds)
	left = seconds
end)
local gui = Instance.new("ScreenGui")
local label = Instance.new("TextLabel")
label.Size = UDim2.fromOffset(120, 30)
label.Parent = gui
gui.Parent = game:GetService("Players").LocalPlayer:WaitForChild("PlayerGui")
game:GetService("RunService").PreRender:Connect(function()
	label.Text = string.format("%d:%02d", left // 60, left % 60)
	label.Position = UDim2.fromOffset(300, 20 + math.sin(os.clock()) * 4)
end)`,
};

/** `expects` is what the first cause, or the line with `says`, has to say before it goes on to a second culprit. `isDrawn`: it needs Studio to draw. */
function lagCase({ name, broken, game, expects, says, ...rest }) {
	return {
		name,
		seconds: 11,
		proves: `asked why ${broken} lags, profile_scripts says in under ${MOST_CHARACTERS} characters: ${expects.join(", ")}`,
		game,
		expects,
		...rest,
		async run({ studio }) {
			if (studio.mayBeRunning) await studio.stop();
			return withScripts(studio, NAME, game, async () => {
				studio.mayBeRunning = true;
				const { text } = await studio.tool("profile_scripts");
				const lines = text.split("\n");
				const cause = lines.find((line) => (says ? line.includes(says) : line.startsWith("1. "))) ?? lines[0];
				const [blamed] = cause.split(";");
				const missing = expects.filter((expected) => !blamed.includes(expected));
				const isShort = text.length < MOST_CHARACTERS;
				const ok = missing.length === 0 && isShort;
				const problem = missing.length > 0 ? `the first cause lacks ${missing.join(" and ")}, ` : "";
				return { ok, value: `${problem}${text.length} characters: ${ok ? cause : text}` };
			});
		},
	};
}

/** Every case, each a check of its own. */
export const lagCases = [
	{ name: "lag-server-script", isEveryday: true, broken: "a game whose server compares every zombie with every survivor each frame", game: { server: SEARCHES }, expects: ["server scripts", "pickTargets"] },
	{ name: "lag-client-script", isDrawn: true, broken: "a game that works out a whole sea before each frame is drawn", game: { client: WAVES }, expects: ["client scripts", "animateWaves"] },
	{ name: "lag-engine-call", broken: "a game whose server goes through all of workspace for every guard each frame", game: { server: SCANS }, expects: ["server scripts", "lookForIntruders"] },
	{ name: "lag-freeze", broken: "a game whose server saves for 150 ms once a second", game: { server: SAVES }, expects: ["freezes", "autosaveProfiles"] },
	{ name: "lag-remote-out", isEveryday: true, broken: "a game that sends every enemy to every player each frame", game: SNAPSHOTS, expects: ["network to each player", "EnemySnapshot"] },
	{ name: "lag-remote-in", isDrawn: true, broken: "a game whose clients report every bullet each frame", game: BULLETS, expects: ["network from each player", "BulletMoved"] },
	{ name: "lag-remote-function", broken: "a game whose clients ask for the whole leaderboard each frame", game: LEADERBOARD, expects: ["network to each player", "RemoteFunction", "Leaderboard"] },
	{ name: "lag-moved-parts", broken: "a game whose server turns 400 anchored coins each frame", game: { server: COINS }, expects: ["network to each player", "SpinningCoins"] },
	{ name: "lag-physics", broken: "a game with 1200 loose crates in a pit that is stirred", game: { server: CRATES }, expects: ["physics", "CratePit"] },
	{ name: "lag-triangles", isEveryday: true, isDrawn: true, broken: "a game with 6000 balls in view", game: { server: FLOWERS }, expects: ["drawing", "FlowerField"] },
	{ name: "lag-rebuilt-model", broken: "a game whose server builds and removes a 6000 part house over and over", game: { server: HOUSES }, expects: ["House"] },
	{ name: "lag-interface", isDrawn: true, broken: "a game with a shop of 400 see-through cards on screen", game: { client: SHOP }, expects: ["interface", "ShopMenu"] },
	{ name: "lag-jerky", broken: "a game whose server moves its lifts ten times a second", game: { server: LIFTS }, says: "jerky", expects: ["may look jerky", "Workspace.Lifts"] },
	{ name: "lag-kept-instances", broken: "a game whose server keeps every bullet it removed", game: { server: KEPT_BULLETS }, expects: ["memory keeps growing", `ServerScriptService.${NAME}`] },
	{ name: "lag-growing-table", broken: "a game whose server writes down every step and never forgets one", game: { server: HISTORY }, expects: ["memory keeps growing", `ServerScriptService.${NAME}`] },
	{ name: "lag-healthy", isEveryday: true, broken: "a small healthy game", game: HEALTHY, expects: ["no cause of lag found"] },
].map(lagCase);

/** For checks.mjs: one for each way of measuring. */
export const lagChecks = lagCases.filter(({ isEveryday }) => isEveryday);
export const otherLagChecks = lagCases.filter(({ isEveryday }) => !isEveryday);
