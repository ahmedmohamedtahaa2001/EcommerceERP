import type { MfgDepartment, MfgDowntimeReason, MfgSkillLevel } from "@saturn/domain";

export interface Line {
  id: string;
  code: string;
  name: string;
  department: MfgDepartment;
  workCenterId: string | null;
  active: boolean;
  workerCount: number;
}

export interface Worker {
  id: string;
  code: string;
  name: string;
  department: MfgDepartment | null;
  lineId: string | null;
  lineName: string | null;
  userId: string | null;
  active: boolean;
  skills: { operationId: string; level: MfgSkillLevel }[];
}

export interface Shift {
  id: string;
  code: string;
  name: string;
  /** "HH:MM", Cairo time. A shift that ends before it starts runs over midnight. */
  startsAt: string;
  endsAt: string;
  active: boolean;
}

export interface Downtime {
  id: string;
  lineId: string | null;
  lineName: string | null;
  workCenterId: string | null;
  jobId: string | null;
  reason: MfgDowntimeReason;
  notes: string | null;
  startedAt: string;
  endedAt: string | null;
  /** Inside the day asked for (for the board), else the whole stoppage so far. */
  minutes: number;
  createdByName: string | null;
}

export interface Handover {
  id: string;
  day: string;
  shiftId: string | null;
  shiftName: string | null;
  lineId: string | null;
  lineName: string | null;
  notes: string;
  openIssues: string | null;
  createdByName: string | null;
  createdAt: string;
}

/** One line's day on the board. */
export interface LineDay {
  line: Line;
  target: number | null;
  good: number;
  rework: number;
  scrap: number;
  runs: number;
  downtimeMinutes: number;
  openDowntime: Downtime | null;
  /** Workers who recorded work on this line that day. */
  activeWorkers: number;
}

export interface LineBoard {
  day: string;
  currentShift: Shift | null;
  lines: LineDay[];
  downtime: Downtime[];
  handovers: Handover[];
}

export interface WorkerOutput {
  workerId: string;
  code: string;
  name: string;
  lineName: string | null;
  runs: number;
  /** Their share of good pieces (a team's pieces are shared). */
  good: number;
  /** Good pieces from runs they did alone. */
  alone: number;
}
