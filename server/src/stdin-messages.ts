import { Transform, type TransformCallback } from "node:stream";

const EDGE_BYTES = 1024;
const ID = String.raw`"id"\s*:\s*(\d+|"(?:[^"\\]|\\.)*")`;
const FIELD = String.raw`"(?:jsonrpc|method)"\s*:\s*"[^"\\]*"`;
/** Only fields known to be the message's own may stand between its id and its edge: an argument can be called id too. */
const ID_AT_START = new RegExp(String.raw`^\s*\{\s*(?:${FIELD}\s*,\s*)*${ID}`);
const ID_AT_END = new RegExp(String.raw`${ID}\s*(?:,\s*${FIELD}\s*)*\}\s*$`);

/** Passes on whole lines, one message each. One that is too large is dropped, and `refuse` hears its id when that can be told. */
export class StdinMessages extends Transform {
	private chunks: Buffer[] = [];
	private bytes = 0;
	private head = "";
	private tail = Buffer.alloc(0);

	constructor(
		private readonly maxBytes: number,
		private readonly refuse: (id: string | number | undefined, bytes: number) => void,
	) {
		super();
	}

	override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
		for (let from = 0; from < chunk.length; ) {
			const newline = chunk.indexOf(10, from);
			const to = newline < 0 ? chunk.length : newline + 1;
			this.keep(chunk.subarray(from, to));
			if (newline >= 0) this.finish();
			from = to;
		}
		done();
	}

	private keep(piece: Buffer): void {
		this.bytes += piece.length;
		if (this.head.length < EDGE_BYTES) this.head += piece.toString("latin1", 0, EDGE_BYTES - this.head.length);
		this.tail = Buffer.concat([this.tail, piece.subarray(-EDGE_BYTES)]).subarray(-EDGE_BYTES);
		if (this.bytes <= this.maxBytes) this.chunks.push(piece);
		else this.chunks = [];
	}

	private finish(): void {
		if (this.bytes <= this.maxBytes) this.push(Buffer.concat(this.chunks));
		else {
			const [, id] = ID_AT_END.exec(this.tail.toString("latin1")) ?? ID_AT_START.exec(this.head) ?? [];
			this.refuse(id === undefined ? undefined : (JSON.parse(id) as string | number), this.bytes);
		}
		this.chunks = [];
		this.bytes = 0;
		this.head = "";
	}
}
