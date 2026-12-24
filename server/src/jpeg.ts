/** Baseline JPEG with 2x2 chroma subsampling, so a sheet needs no image library or platform tool. */

const ZIGZAG = [
	0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
	35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

// The example quantization tables from the JPEG standard, Annex K.1.
const LUMA_QUANT = [
	16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
	18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const CHROMA_QUANT = [
	17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
	99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
];

interface HuffmanTable {
	counts: Buffer;
	values: Buffer;
	/** Code and length by symbol. */
	codes: Uint16Array;
	lengths: Uint8Array;
}

// The typical Huffman tables from the same standard, Annex K.3: codes per length, then symbols.
function huffman(countsHex: string, valuesHex: string): HuffmanTable {
	const counts = Buffer.from(countsHex, "hex");
	const values = Buffer.from(valuesHex, "hex");
	const codes = new Uint16Array(256);
	const lengths = new Uint8Array(256);
	let code = 0;
	let at = 0;
	for (let length = 1; length <= 16; length++) {
		for (let n = counts[length - 1]!; n > 0; n--) {
			const symbol = values[at++]!;
			codes[symbol] = code++;
			lengths[symbol] = length;
		}
		code <<= 1;
	}
	return { counts, values, codes, lengths };
}

const LUMA_DC = huffman("00010501010101010100000000000000", "000102030405060708090a0b");
const CHROMA_DC = huffman("00030101010101010101010000000000", "000102030405060708090a0b");
const LUMA_AC = huffman(
	"0002010303020403050504040000017d",
	"01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a" +
		"434445464748494a535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aa" +
		"b2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9fa",
);
const CHROMA_AC = huffman(
	"00020102040403040705040400010277",
	"000102031104052131061241510761711322328108144291a1b1c109233352f0156272d10a162434e125f11718191a262728292a35363738393a" +
		"434445464748494a535455565758595a636465666768696a737475767778797a82838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aa" +
		"b2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9fa",
);

function scaleQuant(base: number[], quality: number): number[] {
	const scale = quality < 50 ? 5000 / quality : 200 - quality * 2;
	return base.map((value) => Math.min(Math.max(Math.floor((value * scale + 50) / 100), 1), 255));
}

// The fast DCT below leaves each coefficient scaled by these, so dividing by the table undoes it.
function divisors(quant: number[]): Float32Array {
	const factor = [1, 1.387039845, 1.306562965, 1.175875602, 1, 0.785694958, 0.5411961, 0.275899379];
	return Float32Array.from(quant, (value, i) => 1 / (value * factor[i >> 3]! * factor[i & 7]! * 8));
}

/** One pass of the Arai-Agui-Nakajima DCT over eight values `step` apart. */
function dct8(d: Float32Array, at: number, step: number): void {
	const a = d[at]!, b = d[at + step]!, c = d[at + 2 * step]!, e = d[at + 3 * step]!;
	const f = d[at + 4 * step]!, g = d[at + 5 * step]!, h = d[at + 6 * step]!, i = d[at + 7 * step]!;
	const s0 = a + i, d0 = a - i, s1 = b + h, d1 = b - h, s2 = c + g, d2 = c - g, s3 = e + f, d3 = e - f;

	const even0 = s0 + s3, even3 = s0 - s3, even1 = s1 + s2, even2 = s1 - s2;
	d[at] = even0 + even1;
	d[at + 4 * step] = even0 - even1;
	const z1 = (even2 + even3) * 0.707106781;
	d[at + 2 * step] = even3 + z1;
	d[at + 6 * step] = even3 - z1;

	const odd0 = d3 + d2, odd1 = d2 + d1, odd2 = d1 + d0;
	const z5 = (odd0 - odd2) * 0.382683433;
	const z2 = 0.5411961 * odd0 + z5, z4 = 1.306562965 * odd2 + z5, z3 = odd1 * 0.707106781;
	const z11 = d0 + z3, z13 = d0 - z3;
	d[at + 5 * step] = z13 + z2;
	d[at + 3 * step] = z13 - z2;
	d[at + step] = z11 + z4;
	d[at + 7 * step] = z11 - z4;
}

class BitWriter {
	private out = Buffer.allocUnsafe(1 << 18);
	private length = 0;
	private bits = 0;
	private count = 0;

	bytes(data: Uint8Array | number[]): void {
		this.reserve(data.length);
		this.out.set(data, this.length);
		this.length += data.length;
	}

	/** Called once per block: a block never needs more than this. */
	reserve(size: number): void {
		if (this.length + size <= this.out.length) return;
		const bigger = Buffer.allocUnsafe(Math.max(this.out.length * 2, this.length + size));
		this.out.copy(bigger, 0, 0, this.length);
		this.out = bigger;
	}

	put(value: number, size: number): void {
		this.bits = (this.bits << size) | value;
		this.count += size;
		while (this.count >= 8) {
			this.count -= 8;
			const byte = (this.bits >>> this.count) & 0xff;
			this.out[this.length++] = byte;
			if (byte === 0xff) this.out[this.length++] = 0;
		}
	}

	finish(): Buffer {
		if (this.count > 0) this.put((1 << (8 - this.count)) - 1, 8 - this.count);
		this.bytes([0xff, 0xd9]);
		return this.out.subarray(0, this.length);
	}
}

const quantized = new Int32Array(64);

/** Transforms, quantizes and writes one 8x8 block. Returns its DC value for the next block's delta. */
function writeBlock(writer: BitWriter, block: Float32Array, divide: Float32Array, lastDc: number, dc: HuffmanTable, ac: HuffmanTable): number {
	for (let row = 0; row < 64; row += 8) dct8(block, row, 1);
	for (let column = 0; column < 8; column++) dct8(block, column, 8);
	let last = 0;
	for (let i = 0; i < 64; i++) {
		const at = ZIGZAG[i]!;
		const value = Math.round(block[at]! * divide[at]!);
		quantized[i] = value;
		if (value !== 0) last = i;
	}

	writer.reserve(512);
	const first = quantized[0]!;
	const delta = first - lastDc;
	const dcSize = 32 - Math.clz32(Math.abs(delta));
	writer.put(dc.codes[dcSize]!, dc.lengths[dcSize]!);
	if (dcSize > 0) writer.put(delta < 0 ? delta + (1 << dcSize) - 1 : delta, dcSize);

	let zeros = 0;
	for (let i = 1; i <= last; i++) {
		const value = quantized[i]!;
		if (value === 0) {
			zeros++;
			continue;
		}
		for (; zeros > 15; zeros -= 16) writer.put(ac.codes[0xf0]!, ac.lengths[0xf0]!);
		const size = 32 - Math.clz32(Math.abs(value));
		const symbol = (zeros << 4) | size;
		writer.put(ac.codes[symbol]!, ac.lengths[symbol]!);
		writer.put(value < 0 ? value + (1 << size) - 1 : value, size);
		zeros = 0;
	}
	if (last < 63) writer.put(ac.codes[0]!, ac.lengths[0]!);
	return first;
}

function segment(marker: number, body: Uint8Array | number[]): Buffer {
	const head = Buffer.from([0xff, marker, 0, 0]);
	head.writeUInt16BE(body.length + 2, 2);
	return Buffer.concat([head, Buffer.from(body)]);
}

function writeHeader(writer: BitWriter, width: number, height: number, luma: number[], chroma: number[]): void {
	writer.bytes([0xff, 0xd8]);
	writer.bytes(segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]));
	writer.bytes(segment(0xdb, [0, ...ZIGZAG.map((at) => luma[at]!), 1, ...ZIGZAG.map((at) => chroma[at]!)]));
	writer.bytes(segment(0xc0, [8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]));
	const tables: [number, HuffmanTable][] = [[0x00, LUMA_DC], [0x10, LUMA_AC], [0x01, CHROMA_DC], [0x11, CHROMA_AC]];
	for (const [id, table] of tables) writer.bytes(segment(0xc4, [id, ...table.counts, ...table.values]));
	writer.bytes(segment(0xda, [3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]));
}

/** Encodes RGBA pixels, ignoring alpha. */
export function encodeJpeg(image: { width: number; height: number; pixels: Uint8Array | Uint8ClampedArray }, quality = 90): Buffer {
	const { width, height, pixels } = image;
	const luma = scaleQuant(LUMA_QUANT, quality);
	const chroma = scaleQuant(CHROMA_QUANT, quality);
	const lumaDivide = divisors(luma);
	const chromaDivide = divisors(chroma);
	const writer = new BitWriter();
	writeHeader(writer, width, height, luma, chroma);

	const yBlocks = [0, 1, 2, 3].map(() => new Float32Array(64));
	const cb = new Float32Array(64);
	const cr = new Float32Array(64);
	let yDc = 0;
	let cbDc = 0;
	let crDc = 0;
	for (let top = 0; top < height; top += 16) {
		for (let left = 0; left < width; left += 16) {
			cb.fill(0);
			cr.fill(0);
			for (let row = 0; row < 16; row++) {
				// Past the edge the last row and column repeat, which costs the fewest bits.
				const line = Math.min(top + row, height - 1) * width;
				for (let column = 0; column < 16; column++) {
					const from = (line + Math.min(left + column, width - 1)) * 4;
					const r = pixels[from]!;
					const g = pixels[from + 1]!;
					const b = pixels[from + 2]!;
					yBlocks[((row >> 3) << 1) | (column >> 3)]![((row & 7) << 3) | (column & 7)] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
					const to = ((row >> 1) << 3) | (column >> 1);
					cb[to] = cb[to]! + (-0.168736 * r - 0.331264 * g + 0.5 * b) * 0.25;
					cr[to] = cr[to]! + (0.5 * r - 0.418688 * g - 0.081312 * b) * 0.25;
				}
			}
			for (const block of yBlocks) yDc = writeBlock(writer, block, lumaDivide, yDc, LUMA_DC, LUMA_AC);
			cbDc = writeBlock(writer, cb, chromaDivide, cbDc, CHROMA_DC, CHROMA_AC);
			crDc = writeBlock(writer, cr, chromaDivide, crDc, CHROMA_DC, CHROMA_AC);
		}
	}
	return writer.finish();
}
