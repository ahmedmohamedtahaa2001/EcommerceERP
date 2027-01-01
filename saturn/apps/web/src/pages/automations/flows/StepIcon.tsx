import type { FlowNode } from "@saturn/contracts";

const PATHS: Record<FlowNode["kind"], string> = {
  trigger: "M13 2 4 14h7l-1 8 9-12h-7l1-8z",
  message: "M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z",
  ask: "M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12zM10.5 9.5a2 2 0 1 1 2.6 2c-.7.2-1.1.7-1.1 1.4M12 15.6v.1",
  upsell: "M20 12v8H4v-8M2 7h20v5H2zM12 20V7M12 7S11 3 8.5 3a2 2 0 0 0 0 4M12 7s1-4 3.5-4a2 2 0 0 1 0 4",
  notify_team: "M22 3 2 11l6 2.5L18 7l-7.5 8 .5 6 3.5-4.5L19 20z",
  set_status: "M4 12a8 8 0 0 1 14-5.3L20 9M20 4v5h-5M20 12a8 8 0 0 1-14 5.3L4 15M4 20v-5h5",
  assign: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 4 1.5M19 14v7M15.5 17.5h7",
  tag: "M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9zM7.5 7.5v.1",
  note: "M5 3h10l4 4v14H5zM15 3v4h4M8.5 12h7M8.5 16h5",
  issue: "M12 3 2 20h20zM12 10v4M12 17v.1",
  ship: "M1 5h13v11H1zM14 9h4l4 4v3h-8zM5.5 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17.5 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  open_call: "M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 5a2 2 0 0 1 2-2",
  open_ticket: "M12 21a9 9 0 1 0-8-5l-1 5 5-1a9 9 0 0 0 4 1zM12 8v5M12 16v.1",
  hand_over: "M21 11a8 8 0 0 1-11.6 7.1L4 19l1-4.6A8 8 0 1 1 21 11zM8.5 11h6M12 8.5l2.5 2.5-2.5 2.5",
  request_refund: "M3 9h13a5 5 0 0 1 0 10h-4M3 9l4-4M3 9l4 4",
  check: "M12 2 22 12 12 22 2 12zM8.5 12l2.5 2.5L15.5 10",
  check_address: "M12 22s7-6.5 7-12a7 7 0 1 0-14 0c0 5.5 7 12 7 12zM9 10l2 2 4-4",
  wait: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
};

export function StepIcon({ kind, size = 18 }: { kind: FlowNode["kind"]; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[kind]} />
    </svg>
  );
}
