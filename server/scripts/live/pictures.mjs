// How much of a saved picture has the fixture's two marker colours, so a HUD or an aimed camera can be checked without eyes.

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

const SCRIPT = `
Add-Type -AssemblyName System.Drawing
$bitmap = New-Object System.Drawing.Bitmap $env:LIVE_PICTURE
$small = New-Object System.Drawing.Bitmap 320, ([int][Math]::Max(1, 320 * $bitmap.Height / $bitmap.Width))
$graphics = [System.Drawing.Graphics]::FromImage($small)
$graphics.DrawImage($bitmap, 0, 0, $small.Width, $small.Height)
$hud = 0; $red = 0
for ($y = 0; $y -lt $small.Height; $y++) {
	for ($x = 0; $x -lt $small.Width; $x++) {
		$c = $small.GetPixel($x, $y)
		if ($c.R -gt 170 -and $c.B -gt 170 -and $c.G -lt 90) { $hud++ }
		elseif ($c.R -gt 120 -and $c.G * 2 -lt $c.R -and $c.B * 2 -lt $c.R) { $red++ }
	}
}
$all = $small.Width * $small.Height
[Console]::Write([string]::Format([Globalization.CultureInfo]::InvariantCulture, '{0} {1} {2} {3}', $bitmap.Width, $bitmap.Height, $hud / $all, $red / $all))
`;

/** Undefined where Windows PowerShell isn't available. */
export async function measurePicture(path) {
	const done = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", SCRIPT], {
		env: { ...process.env, LIVE_PICTURE: path },
		encoding: "utf8",
		windowsHide: true,
	}).catch(() => undefined);
	if (!done) return undefined;
	const [width, height, hud, red] = done.stdout.trim().split(" ").map(Number);
	return Number.isFinite(red) ? { width, height, hud, red } : undefined;
}
