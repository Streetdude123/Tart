/** The windows this connection's chat asked for, one for each file, so its calls find them without being told and never land in the user's. */
export class OwnWindows {
	private readonly byFile = new Map<string, string>();

	/** `isThere` says which windows still are: one that is gone was given up for this one. */
	opened(file: string, handle: string, isThere: (handle: string) => boolean): void {
		for (const [other, window] of this.byFile) {
			if (window === handle || !isThere(window)) this.byFile.delete(other);
		}
		this.byFile.set(file, handle);
	}

	closed(handle: string): void {
		for (const [file, window] of this.byFile) if (window === handle) this.byFile.delete(file);
	}

	get handles(): string[] {
		return [...this.byFile.values()];
	}
}
