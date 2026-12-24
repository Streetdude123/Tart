import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { encodeJpeg } from "./jpeg.js";

const DECODERS: [string, string[]][] = [
	["python", ["-c", "import sys,io;from PIL import Image;sys.stdout.buffer.write(Image.open(io.BytesIO(sys.stdin.buffer.read())).convert('RGB').tobytes())"]],
	["ffmpeg", ["-v", "error", "-i", "-", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]],
];

function decode(jpeg: Buffer): Buffer | undefined {
	for (const [command, args] of DECODERS) {
		const run = spawnSync(command, args, { input: jpeg, maxBuffer: 1 << 28 });
		if (run.error || (run.status !== 0 && /No module named|not found/i.test(String(run.stderr)))) continue;
		assert.equal(run.status, 0, `${command}: ${run.stderr}`);
		assert.equal(String(run.stderr), "", `${command} complained about the file`);
		return run.stdout;
	}
	return undefined;
}

// Smooth color, hard white lines and noise: easy blocks, long zero runs and full blocks.
function picture(width: number, height: number) {
	const pixels = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const line = y % 32 === 5;
			const noise = x > width / 2 && y > height / 2 ? ((x * 7919 + y * 104729) % 97) - 48 : 0;
			const color = [(x / width) * 255, (y / height) * 255, 128].map((c) => (line ? 255 : Math.min(Math.max(c + noise, 0), 255)));
			pixels.set([...color, 255], (y * width + x) * 4);
		}
	}
	return { width, height, pixels };
}

test("another decoder reads the JPEG back close to the original", (t) => {
	if (!decode(encodeJpeg(picture(16, 16)))) return t.skip("no ffmpeg or Pillow here to decode with");
	for (const [width, height] of [[640, 360], [333, 211], [1, 1], [17, 8]] as const) {
		const image = picture(width, height);
		const decoded = decode(encodeJpeg(image))!;
		assert.equal(decoded.length, width * height * 3, `${width}x${height}`);
		let squares = 0;
		for (let i = 0; i < width * height; i++) {
			for (let c = 0; c < 3; c++) squares += (decoded[i * 3 + c]! - image.pixels[i * 4 + c]!) ** 2;
		}
		const psnr = 10 * Math.log10((255 * 255) / Math.max(squares / decoded.length, 1e-9));
		assert.ok(psnr > 26, `${width}x${height} came back at ${psnr.toFixed(1)} dB`);
	}
});
