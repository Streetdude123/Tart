for _, client in gizmo.state.liveStreams or {} do
	pcall(client.Close, client)
end
gizmo.state.liveStreams = nil
return true
