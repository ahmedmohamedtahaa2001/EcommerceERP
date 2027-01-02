/** Does `work` for every item, a few at a time. `work` deals with its own errors. */
export async function eachOf<T>(items: readonly T[], atOnce: number, work: (item: T) => Promise<void>): Promise<void> {
  const left = [...items];
  await Promise.all(Array.from({ length: Math.min(atOnce, left.length) }, async () => {
    for (let item = left.shift(); item !== undefined; item = left.shift()) await work(item);
  }));
}

/** Waits no longer than this. What was begun goes on by itself, so it must be safe to begin again. */
export async function inTime<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`No end after ${Math.round(ms / 1000)} seconds.`)), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}
