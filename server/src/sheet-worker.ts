import { workerData } from "node:worker_threads";
import { drawAll, type Drawing } from "./capture-sheet.js";
import { Surface } from "./image.js";

/** What one thread draws of a sheet that several draw on. */
export interface Share {
	width: number;
	height: number;
	memory: SharedArrayBuffer;
	drawings: Drawing[];
}

const { width, height, memory, drawings } = workerData as Share;
drawAll(new Surface(width, height, memory), drawings);
