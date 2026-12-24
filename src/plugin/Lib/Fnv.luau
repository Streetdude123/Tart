--!strict
--!optimize 2

-- FNV-1a, 32 bit. Engine-free, spec'd in tests/. server/src/rojo.ts hashes files the same way, so the two must agree.
return function(text: string): number
	local hash = 2166136261
	for index = 1, #text do
		hash = bit32.bxor(hash, string.byte(text, index))
		-- times the FNV prime 16777619, split up because the product overflows a double
		hash = (hash * 403 + bit32.lshift(hash, 24)) % 0x100000000
	end
	return hash
end
