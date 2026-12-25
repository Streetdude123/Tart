// How much of a saved picture has the fixture's two marker colours, so a HUD or an aimed camera can be checked without eyes.

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

const LABEL_HEIGHT = 22;
const GAP = 8;

const TILES = `
Add-Type -AssemblyName System.Drawing
$bitmap = New-Object System.Drawing.Bitmap $env:LIVE_PICTURE
$count = [int]$env:LIVE_TILES
$columns = [int][Math]::Ceiling([Math]::Sqrt($count))
$width = ($bitmap.Width + ${GAP}) / $columns
$height = $bitmap.Height / [Math]::Ceiling($count / $columns)
for ($index = 0; $index -lt $count; $index++) {
	$x = ($index % $columns + 0.5) * $width - ${GAP / 2}
	$y = ([Math]::Floor($index / $columns) + 0.5) * $height + ${LABEL_HEIGHT / 2}
	$c = $bitmap.GetPixel([int]$x, [int]$y)
	[Console]::Write("$($c.R),$($c.G),$($c.B) ")
}
`;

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

const inPowerShell = (script, env) =>
	run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { env: { ...process.env, ...env }, encoding: "utf8", windowsHide: true }).catch(() => undefined);

/** The colour in the middle of each picture on a timed sheet, or undefined where Windows PowerShell isn't available. */
export async function sampleTiles(path, count) {
	const done = await inPowerShell(TILES, { LIVE_PICTURE: path, LIVE_TILES: String(count) });
	return done?.stdout.trim().split(" ").map((color) => color.split(",").map(Number));
}

/** Undefined where Windows PowerShell isn't available. */
export async function measurePicture(path) {
	const done = await inPowerShell(SCRIPT, { LIVE_PICTURE: path });
	if (!done) return undefined;
	const [width, height, hud, red] = done.stdout.trim().split(" ").map(Number);
	return Number.isFinite(red) ? { width, height, hud, red } : undefined;
}
