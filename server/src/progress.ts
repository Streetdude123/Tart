import type { ProgressUpdate } from "./bridge/session.js";

/** Well within what any caller waits without a sign of life. */
const STILL_AT_IT_MS = 5_000;

/** Says what a wait is for, again and again: whoever hears it knows the call is alive, so its timeout starts over. */
export async function whileTelling<T>(onProgress: ((update: ProgressUpdate) => void) | undefined, first: string, work: (say: (what: string) => void) => Promise<T>): Promise<T> {
	let told = 0;
	let what = first;
	const tell = () => onProgress?.({ progress: ++told, message: what });
	const timer = setInterval(tell, STILL_AT_IT_MS);
	tell();
	try {
		return await work((next) => {
			if (next !== what) {
				what = next;
				tell();
			}
		});
	} finally {
		clearInterval(timer);
	}
}
