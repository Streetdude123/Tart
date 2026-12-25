import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { config, log } from "./config.js";
import type { ToolResult, ToolResultContent } from "./protocol.js";
import { decodePng, encodePng, pngSize, rasterize, type Recording, type Surface } from "./image.js";
import { encodeJpeg } from "./jpeg.js";
import { receiveNotes, receivePicture, stitchContactSheet, type Taker } from "./capture.js";
import { renderUiScene, type UiScene } from "./ui.js";
import { rememberAsset, uploadImage } from "./upload.js";

/**
 * What this side does for the plugin, which has no filesystem: pictures, captures, data files, uploads.
 *
 * Results are only data. A tool's work for us comes beside its result, and which work that is depends on the tool
 * we called, not on anything the message says. Luau asks for the rest with a request of its own, `post/process`.
 */

export type Directive = Record<string, unknown>;

const SAFE_NAME = /^[A-Za-z0-9_-]{1,64}$/;

// The name is chosen by whatever wrote the snippet, so it never gets to be a path: no directories,
// no traversal, no extension of its own.
function outputPath(directive: Directive, folder: string, fallback: string, extension: string): string {
	const dir = resolve(config.stateDir, folder);
	mkdirSync(dir, { recursive: true });
	const asked = typeof directive.name === "string" ? directive.name : "";
	const name = SAFE_NAME.test(asked) ? asked : `${fallback}-${Date.now()}`;
	return join(dir, `${name}.${extension}`);
}

// What a `file` job may write. Data formats only, so a snippet can't drop something runnable on disk.
const FILE_EXTENSIONS = new Set(["bin", "json", "txt", "csv", "obj", "glb", "gltf", "rbxm"]);

/** Bytes a snippet built (base64 over the socket because JSON has no bytes), written under the state dir. */
function writeBytes(directive: Directive, folder: string, fallback: string, extension: string, what: string): Outcome {
	if (typeof directive.data !== "string" || directive.data.length === 0) {
		return { text: `[writing the ${what} needs base64 in \`data\`]` };
	}
	try {
		const path = outputPath(directive, folder, fallback, extension);
		const bytes = Buffer.from(directive.data, "base64");
		writeFileSync(path, bytes);
		log(`wrote ${path}`);
		return { text: `[wrote the ${what} to ${path} (${Math.round(bytes.length / 1024)} KB)]` };
	} catch (err) {
		return { text: `[couldn't write the ${what}: ${(err as Error).message}]` };
	}
}

// A LibMP capture: Lute opens it with OpenFromFile.
const writeCapture = (directive: Directive) => writeBytes(directive, "profiles", "capture", "gprx", "capture");

// Anything else a snippet wants on disk (mesh dumps for a GLB bake, exported tables) -> ~/.tart/files/<name>.<ext>
function writeFile(directive: Directive): Outcome {
	const extension = typeof directive.ext === "string" ? directive.ext.toLowerCase() : "bin";
	if (!FILE_EXTENSIONS.has(extension)) {
		return { text: `[a file job can't write .${extension}; allowed: ${[...FILE_EXTENSIONS].join(", ")}]` };
	}
	return writeBytes(directive, "files", "file", extension, "file");
}

// Every asset is exported at 4K and Roblox does the downsampling, so a small upload is a mistake
// (it would be upscaled on most screens) unless the caller says otherwise.
const MIN_ASSET_SIDE = 4096;

function tooSmall(png: Buffer): string | undefined {
	const size = pngSize(png);
	if (!size) return "not a PNG";
	if (Math.max(size.width, size.height) < MIN_ASSET_SIDE) {
		return `${size.width}x${size.height} is under ${MIN_ASSET_SIDE}px on its long side -- export at 4K and let Roblox downsample, or pass allowSmall = true`;
	}
	return undefined;
}

// One picture past a limit makes the API refuse the whole conversation from then on. The smallest documented ones are 5 MB
// of base64, and 3000 px a side once a request holds over 20: https://platform.claude.com/docs/en/build-with-claude/vision
const INLINE_BYTES = (5_000_000 / 4) * 3;
const INLINE_SIDE = 3000;

interface Outcome {
	text: string;
	png?: Buffer;
	mimeType?: string;
	/** What `png` shows, when it isn't a PNG that can be read back. */
	surface?: Surface;
	/** The job was the whole call, and it wasn't done. */
	failed?: boolean;
}

async function publish(png: Buffer, file: string, name: string, owner: Directive, description?: unknown): Promise<number> {
	const id = await uploadImage(png, {
		name,
		description: typeof description === "string" ? description : undefined,
		userId: typeof owner.userId === "number" ? owner.userId : undefined,
		groupId: typeof owner.groupId === "number" ? owner.groupId : undefined,
	});
	rememberAsset(id, file);
	return id;
}

/** Publishes a PNG as a Roblox Image asset: one Render wrote earlier, or pixels sent along. */
async function uploadDirective(directive: Directive): Promise<Outcome> {
	if (typeof directive.name !== "string") return { text: "[nothing to upload]", failed: true };

	let png: Buffer;
	let file: string;
	if (typeof directive.file === "string") {
		const path = outputPath({ name: directive.file }, "images", "canvas", "png");
		if (!existsSync(path)) return { text: `[no image at ${path} -- render it first]`, failed: true };
		png = readFileSync(path);
		file = path;
	} else if (typeof directive.pixels === "string") {
		png = encodePng(rasterize(directive as unknown as Recording));
		file = outputPath(directive, "images", "canvas", "png");
		writeFileSync(file, png);
	} else {
		return { text: `[upload needs a file name or pixels]`, failed: true };
	}
	const small = directive.allowSmall === true ? undefined : tooSmall(png);
	if (small) return { text: `[not uploaded: ${small}]`, failed: true };

	try {
		return { text: `[uploaded as rbxassetid://${await publish(png, file, directive.name, directive, directive.description)}]` };
	} catch (err) {
		return { text: `[upload failed: ${(err as Error).message}]`, failed: true };
	}
}

type Finish = (directive: Directive) => Outcome | Promise<Outcome>;

const drawUi: Finish = (directive) => draw(directive, "ui");

const TOOL_JOBS = new Map<string, Finish>([
	["export_rbxm", writeFile],
	["mount_story", drawUi],
	["screenshot_ui", drawUi],
	["upload_image", uploadDirective],
]);

const REQUESTS = new Map<unknown, (directive: Directive, taker: Taker) => Outcome | Promise<Outcome>>([
	["file", writeFile],
	["gprx", writeCapture],
	["picture", async (directive, taker) => ({ text: await receivePicture(directive, taker) })],
	["picture_notes", (directive, taker) => ({ text: receiveNotes(directive, taker) })],
	["png", (directive) => draw(directive, "png")],
]);

/** Why a `post/process` request can't be done, if it can't. A playtest runs the game's scripts, so it doesn't publish. */
export function refusal(directive: Directive, fromEdit: boolean): string | undefined {
	if (!REQUESTS.has(directive.kind)) return `there is no "${String(directive.kind)}" request`;
	if (directive.upload === true && !fromEdit) return "only the edit session can upload; render it here, then call upload_image with its name";
	return undefined;
}

async function draw(directive: Directive, kind: "ui" | "png"): Promise<Outcome> {
	try {
		let png: Buffer;
		let note = "";
		if (kind === "ui") {
			const rendered = renderUiScene(directive as unknown as UiScene);
			png = encodePng(rendered.surface);
			note = rendered.note;
		} else {
			png = encodePng(rasterize(directive as unknown as Recording));
		}
		const path = outputPath(directive, "images", "canvas", "png");
		writeFileSync(path, png);
		log(`wrote ${path}`);
		let asset = typeof directive.assetId === "number" ? ` (uploaded as rbxassetid://${directive.assetId})` : "";
		// The plugin asks this side to upload when Studio's own CreateAssetAsync isn't available.
		if (directive.upload === true && !asset) {
			const name = typeof directive.name === "string" ? directive.name : "tart-canvas";
			try {
				asset = ` (uploaded as rbxassetid://${await publish(png, path, name, directive)})`;
			} catch (err) {
				asset = ` (upload failed: ${(err as Error).message})`;
			}
		}
		const coverage = note ? ` [${note}]` : "";
		return { text: `[wrote the image to ${path}${asset}]${coverage}`, png };
	} catch (err) {
		return { text: `[couldn't write the image: ${(err as Error).message}]`, failed: kind === "ui" };
	}
}

/** Does what a `post/process` request that `refusal` let through asks for, and says how it went. */
export async function runPostProcess(directive: Directive, taker: Taker): Promise<string> {
	return (await REQUESTS.get(directive.kind)!(directive, taker)).text;
}

/** The picture as it can go in a reply: itself, or a smaller copy of it when the API would refuse it. */
export function inlinePicture(bytes: Buffer, { mimeType, surface }: Outcome): { bytes?: Buffer; note?: string } {
	const size = surface ?? pngSize(bytes);
	if (bytes.length <= INLINE_BYTES && (!size || Math.max(size.width, size.height) <= INLINE_SIDE)) return { bytes };
	const full = surface ?? decodePng(bytes);
	if (!full) return { note: " [too large to show here; open the file]" };

	const encode = mimeType === "image/jpeg" ? encodeJpeg : encodePng;
	let scale = Math.min(1, INLINE_SIDE / Math.max(full.width, full.height));
	for (let known = bytes.length; ; ) {
		// A little under what the last try's size asks for, since a smaller picture compresses worse.
		if (known > INLINE_BYTES) scale *= Math.sqrt(INLINE_BYTES / known) * 0.95;
		const [width, height] = [full.width, full.height].map((side) => Math.max(1, Math.floor(side * scale))) as [number, number];
		const small = encode(full.shrunk(width, height));
		if (small.length <= INLINE_BYTES) return { bytes: small, note: ` [shown here at ${width}x${height}; the file has all ${full.width}x${full.height}]` };
		known = small.length;
	}
}

/** The tool whose job says how the sheet of its call is laid out. */
const LAYS_OUT = "capture_view";

/**
 * Finishes the work `tool` left, whichever side called it, and draws what was taken during `call`. A picture comes back inline, so the model sees it in the
 * same reply as the numbers it goes with instead of spending a turn on opening the file.
 */
export async function settle(tool: string, result: ToolResult, call: string): Promise<ToolResult> {
	const { job, ...rest } = result;
	const done = job && (await TOOL_JOBS.get(tool)?.(job));
	const sheet = await stitchContactSheet(call, tool === LAYS_OUT ? job : undefined);
	return [done, sheet].reduce<ToolResult>((reply, outcome) => (outcome ? withOutcome(reply, outcome) : reply), rest);
}

function withOutcome(rest: ToolResult, outcome: Outcome): ToolResult {
	const picture = outcome.png && inlinePicture(outcome.png, outcome);
	const text = outcome.text + (picture?.note ?? "");
	const content: ToolResultContent[] = [...rest.content, { type: "text", text }];
	if (picture?.bytes) content.push({ type: "image", data: picture.bytes.toString("base64"), mimeType: outcome.mimeType ?? "image/png" });
	// Whoever reads the data doesn't read the text.
	const data = rest.structuredContent && { structuredContent: { ...rest.structuredContent, note: [rest.structuredContent.note, text].filter(Boolean).join(" ") } };
	return { ...rest, ...data, content, ...(outcome.failed ? { isError: true } : {}) };
}
