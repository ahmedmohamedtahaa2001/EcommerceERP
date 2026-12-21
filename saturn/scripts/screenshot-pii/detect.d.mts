export function findPhoneLikeText(text: string): { match: string; national: string }[];
export function maskPhone(national: string): string;
export function parseOcrOutput(out: string): Map<string, { ok: boolean; text: string }>;
export function verdict(
  images: { label: string; file: string }[],
  results: Map<string, { ok: boolean; text: string }>,
): {
  flagged: { label: string; count: number; masked: string[] }[];
  unreadable: { label: string; reason: string }[];
  pass: boolean;
};
