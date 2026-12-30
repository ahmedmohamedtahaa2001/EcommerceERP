import { useEffect, useRef, useState } from "react";

import { useT } from "../lib/i18n";
import { Button, Modal } from "./ui";

interface DetectedBarcode {
  rawValue: string;
}
interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<DetectedBarcode[]>;
}
type DetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

/** True when this browser can read barcodes from the camera. */
export function cameraScanSupported(): boolean {
  return typeof window !== "undefined" && "BarcodeDetector" in window && !!navigator.mediaDevices?.getUserMedia;
}

/**
 * Scans barcodes with the device camera (back camera on phones). Each new
 * code is handed to `onScan` once, with a short beep-free flash so packers
 * see it was read; a code that stays in view counts once, until it was away for 1.5 s.
 */
export function BarcodeScanner({ open, onClose, onScan }: { open: boolean; onClose: () => void; onScan: (code: string) => void }) {
  const t = useT();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<string | null>(null);
  // Kept aside: a new function on each render must not restart the camera and forget what was just read.
  const latest = useRef({ onScan, t });
  latest.current = { onScan, t };

  useEffect(() => {
    if (!open) return;
    let stream: MediaStream | null = null;
    let stopped = false;
    let timer: number | undefined;
    const recent = new Map<string, number>();
    const Detector = (window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
    if (!Detector) {
      setError(latest.current.t("scan.unsupported"));
      return;
    }
    const detector = new Detector({ formats: ["code_128", "ean_13", "ean_8", "upc_a", "upc_e", "code_39", "qr_code"] });
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (stopped || !videoRef.current) return;
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        const tick = async () => {
          if (stopped || !videoRef.current) return;
          try {
            for (const code of await detector.detect(videoRef.current)) {
              const now = Date.now();
              const seen = recent.get(code.rawValue) ?? 0;
              recent.set(code.rawValue, now);
              if (now - seen > 1500) {
                setLast(code.rawValue);
                latest.current.onScan(code.rawValue);
              }
            }
          } catch {
            // a frame that can't be read is skipped
          }
          timer = window.setTimeout(() => void tick(), 250);
        };
        void tick();
      } catch {
        setError(latest.current.t("scan.noCamera"));
      }
    })();
    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [open]);

  return (
    <Modal open={open} onClose={onClose} title={t("scan.title")} footer={<Button onClick={onClose}>{t("scan.done")}</Button>}>
      {error ? (
        <p role="alert" className="text-body2 text-alert">{error}</p>
      ) : (
        <div className="flex flex-col gap-2">
          <video ref={videoRef} muted playsInline className="aspect-video w-full rounded-lg bg-shell object-cover" />
          <p className="text-body2 text-ink-700" aria-live="polite">
            {last ? <>{t("scan.read")}: <span dir="ltr" className="font-mono font-semibold">{last}</span></> : t("scan.aim")}
          </p>
        </div>
      )}
    </Modal>
  );
}
