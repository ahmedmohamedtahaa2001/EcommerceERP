/** A date as a `datetime-local` input wants it, in the viewer's own time. Pure. */
export function localInput(date: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`;
}
/** `days` from now at a full hour, in the viewer's own time. Pure. */
export function atHour(days: number, hour: number, now = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour);
}
