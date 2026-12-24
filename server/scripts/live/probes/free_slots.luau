for _, client in tart.state.liveStreams or {} do
	pcall(client.Close, client)
end
tart.state.liveStreams = nil
return true
