export function looksLikeImage(bytes: Uint8Array): boolean;
export function stagedImages(cwd?: string): { dir: string; images: { label: string; file: string }[] };
export function givenImages(paths: string[]): { dir: string; images: { label: string; file: string }[] };
