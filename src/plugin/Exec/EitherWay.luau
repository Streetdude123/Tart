--!strict

-- Methods that a dot and a colon both call, since nothing tells a caller which one they take.

-- Puts `methods` in `into` as methods of `owner`. What one raises names the line that called it.
return function(owner: any, methods: { [string]: (...any) -> ...any }, into: { [string]: any })
	for name, method in methods do
		into[name] = function(first: any, ...: any): ...any
			local results: any = if first == owner then table.pack(pcall(method, ...)) else table.pack(pcall(method, first, ...))
			if not results[1] then error(results[2], 2) end
			return table.unpack(results, 2, results.n)
		end
	end
end
