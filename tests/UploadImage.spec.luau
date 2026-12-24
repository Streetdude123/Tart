--!strict

local loadPlugin = require("./loadPlugin")

local Spec: { [string]: () -> () } = {}

-- `userId` is nil when nobody is logged into Studio.
local function upload(arguments: any, userId: number?): (any, any)
	local image = { Size = { X = 64, Y = 64 }, IsA = function(_: any, class: string): boolean
		return class == "EditableImage"
	end, GetFullName = function(): string return "Icon" end, Name = "Icon" }
	return loadPlugin("Tools/UploadImage", {
		modules = {
			Path = { Resolve = function(): any return image end },
			Canvas = { Base64Pixels = function(): string return "AAAA" end },
		},
		globals = { game = { GetService = function(): any
			return { GetUserId = function(): number return assert(userId) end }
		end } },
	}).Run(arguments)
end

Spec["a file is named with or without its extension, and a path is refused here"] = function()
	assert(select(2, upload({ file = "coin.png" }, 7)).file == "coin")
	assert(upload({ file = "icons/coin" }, 7).isError)
end

Spec["an image in the place is too small, so its pixels aren't sent unless that is allowed"] = function()
	local refused, job = upload({ root = "Icon" }, 7)
	assert(refused.isError and string.find(refused.content[1].text, "allowSmall", 1, true) and not job)
	assert(select(2, upload({ root = "Icon", allowSmall = true }, 7)).pixels == "AAAA")
end

return Spec
