export type ScanSound = "ok" | "again" | "wrong";

/** High once: right. Two short: already done. Low and long: stop and look. */
const TONES: Record<ScanSound, { hz: number; at: number; for: number }[]> = {
  ok: [{ hz: 1200, at: 0, for: 0.09 }],
  again: [{ hz: 700, at: 0, for: 0.07 }, { hz: 700, at: 0.12, for: 0.07 }],
  wrong: [{ hz: 220, at: 0, for: 0.45 }],
};
let context: AudioContext | null = null;

/** The person scanning looks at the parcels, not the screen. No sound is never an error. */
export function playScanSound(kind: ScanSound): void {
  try {
    context ??= new AudioContext();
    void context.resume();
    for (const tone of TONES[kind]) {
      const osc = context.createOscillator();
      const gain = context.createGain();
      osc.frequency.value = tone.hz;
      gain.gain.value = 0.2;
      osc.connect(gain).connect(context.destination);
      osc.start(context.currentTime + tone.at);
      osc.stop(context.currentTime + tone.at + tone.for);
    }
  } catch {
    // No audio on this device.
  }
}
