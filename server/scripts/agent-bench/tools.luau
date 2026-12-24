--!strict

-- `lune run <here>/tools`, from a repo's root: prints the tool list its plugin would send.

print(require("../snapshot-tools").Build())
