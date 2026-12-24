-- Whether a RemoteFunction logpoint ran in this VM: the first that does leaves its hub here.
return rawget(_G :: any, ARGS.hub) ~= nil
