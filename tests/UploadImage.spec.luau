--!strict

local loadPlugin = require("./loadPlugin")

local Spec: { [string]: () -> () } = {}

local function upload(arguments: any, userId: number, unreadable: string?): (any, any)
	local image = { Size = { X = 64, Y = 64 }, IsA = function(_: any, class: string): boolean
		return class == "EditableImage"
	end, GetFullName = function(): string return "Icon" end, Name = "Icon" }
	return loadPlugin("Tools/UploadImage", {
		modules = {
			Path = { Resolve = function(): any return image end },
			Canvas = { Base64Pixels = function(): (string?, string?) return if unreadable then nil else "AAAA", unreadable end },
		},
		globals = { game = { GetService = function(): any
			return { GetUserId = function(): number return userId end }
		end } },
	}).Run(arguments)
end

Spec["a file is named with or without its extension, and a path is refused here"] = function()
	local _, job = upload({ file = "coin.png" }, 7)
	assert(job.file == "coin")
	assert(upload({ file = "icons/coin" }, 7).isError)
end

Spec["an image in the place is too small, so its pixels aren't sent unless that is allowed"] = function()
	local refused, none = upload({ root = "Icon" }, 7)
	assert(refused.isError and string.find(refused.content[1].text, "allowSmall", 1, true) and none == nil)
	local _, job = upload({ root = "Icon", allowSmall = true }, 7)
	assert(job.pixels == "AAAA")
end

Spec["an image whose pixels can't be had says why"] = function()
	local refused = upload({ root = "Icon", allowSmall = true }, 7, "it can't be read: Mesh / Image APIs are off")
	assert(refused.isError and string.find(refused.content[1].text, "Mesh / Image APIs are off", 1, true), refused.content[1].text)
	assert(not string.find(refused.content[1].text, "too big", 1, true))
end

return Spec
