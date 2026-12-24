/**
 * Puts back together a message its transport couldn't carry whole. Each frame is
 * `part <name> <index> <count> <text>`, sent in order; anything else is a message already.
 */
export class PartJoiner {
	private readonly open = new Map<string, { frames: Buffer[]; bytes: number }>();
	private heldBytes = 0;

	constructor(private readonly maxBytes: number) {}

	/** The message `frame` completes, or undefined while more of it is on the way. */
	take(frame: Buffer): Buffer | undefined {
		if (frame.toString("latin1", 0, PREFIX.length) !== PREFIX) return frame;
		const header = HEADER.exec(frame.toString("latin1", 0, MAX_HEADER));
		if (!header) return frame;
		const [whole, name, index, count] = header as unknown as [string, string, string, string];
		const text = frame.subarray(whole.length);

		if (Number(index) === 1) {
			this.drop(name);
			this.open.set(name, { frames: [], bytes: 0 });
		}
		const message = this.open.get(name);
		// The sender already told its caller that a message missing a part is lost.
		if (!message || message.frames.length !== Number(index) - 1 || this.heldBytes + text.length > this.maxBytes) {
			this.drop(name);
			return undefined;
		}
		message.frames.push(text);
		message.bytes += text.length;
		this.heldBytes += text.length;
		if (message.frames.length < Number(count)) return undefined;
		this.drop(name);
		return Buffer.concat(message.frames);
	}

	private drop(name: string): void {
		this.heldBytes -= this.open.get(name)?.bytes ?? 0;
		this.open.delete(name);
	}
}

const PREFIX = "part ";
const HEADER = /^part (\w{1,32}) (\d{1,6}) (\d{1,6}) /;
const MAX_HEADER = 64;
