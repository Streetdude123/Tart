local startedAt = os.clock()
for _ = 1, 60 do
	task.wait()
end
return (os.clock() - startedAt) / 60 * 1000
