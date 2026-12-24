// tsc leaves the output of deleted sources in dist, and `node --test` would keep running their tests.
import { existsSync, globSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const server = fileURLToPath(new URL("..", import.meta.url));
for (const file of globSync("**/*.js", { cwd: join(server, "dist") })) {
	if (!existsSync(join(server, "src", file.replace(/\.js$/, ".ts")))) rmSync(join(server, "dist", file));
}
