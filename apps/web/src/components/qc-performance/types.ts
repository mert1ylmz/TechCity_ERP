export type QcThresholdSource = 'CATEGORY_TARGET' | 'CATEGORY_AVG_1_5X' | 'DEFAULT';
export type QcAlertLevel = 'OVERDUE' | 'WARNING' | 'NORMAL';
export type SampleLevel = 'INSUFFICIENT' | 'PRELIMINARY' | 'RELIABLE';

export interface DurationStats {
  count: number;
  avgSeconds: number | null;
  medianSeconds: number | null;
  p75Seconds: number | null;
  minSeconds: number | null;
  maxSeconds: number | null;
  sampleLevel: SampleLevel;
}

export interface QualityStats {
  available: boolean;
  completedCount: number;
  reworkCount: number | null;
  reworkRate: number | null;
  firstPassRate: number | null;
  staffErrorCount: number | null;
  staffErrorRate: number | null;
  pendingVerificationCount: number | null;
}

export interface IdleStats {
  daysWorked: number;
  scheduledWorkSeconds: number;
  activeWorkSeconds: number;
  idleSeconds: number;
  idleRate: number | null;
  idleDayStartSeconds: number;
  idleBetweenSeconds: number;
  idleDayEndSeconds: number;
  workedInBreakSeconds: number;
  overtimeSeconds: number;
  avgFirstActivityDelaySeconds: number | null;
}

export interface CategoryRow extends DurationStats {
  categoryId: string;
  categoryName: string;
  categoryPath: string[];
  avgCycleSeconds: number | null;
  targetMinutes: number | null;
  effectiveTargetMinutes: number | null;
  targetEvaluatedCount: number;
  withinTargetPct: number | null;
  inProgressCount: number;
  overdueCount: number;
  quality: QualityStats;
  staff: Array<DurationStats & { inspectorId: string; inspectorName: string; deltaPct: number | null }>;
}

export interface StaffCategoryRow extends DurationStats {
  categoryId: string;
  categoryPath: string[];
  categoryAvgSeconds: number | null;
  categoryCount: number;
  categorySampleLevel: SampleLevel;
  deltaPct: number | null;
  quality: QualityStats;
}

export interface StaffRow extends DurationStats {
  inspectorId: string;
  inspectorName: string;
  categoryCount: number;
  weightedDeltaPct: number | null;
  quality: QualityStats;
  workload: {
    completed: number;
    inProgress: number;
    assignedNotStarted: number;
    partWaiting: number;
    overdue: number;
    overnightOpen: number;
    overnightViolations: number;
  };
  idle: IdleStats;
  byCategory: StaffCategoryRow[];
}

export interface ActiveUnitRow {
  unitId: string;
  erpSerial: string;
  productName: string;
  categoryId: string | null;
  categoryPath: string[];
  inspectorId: string | null;
  inspectorName: string;
  startedAt: string;
  transferAcceptedAt: string | null;
  elapsedSeconds: number;
  activeSeconds: number;
  waitingSeconds: number;
  thresholdSeconds: number;
  thresholdSource: QcThresholdSource;
  alertLevel: QcAlertLevel;
  overnight: boolean;
  partWaiting: boolean;
  delayReasons: string[];
  transferNo: string | null;
}

export interface InspectionRow {
  inspectionId: string;
  unitId: string;
  erpSerial: string;
  productName: string;
  categoryId: string;
  categoryPath: string[];
  inspectorId: string;
  inspectorName: string;
  startedAt: string;
  completedAt: string;
  date: string;
  activeSeconds: number;
  inShiftSeconds: number;
  inBreakSeconds: number;
  offShiftSeconds: number;
  excludedSeconds: number;
  wallSeconds: number;
  cycleSeconds: number | null;
  targetMinutes: number | null;
  overTarget: boolean | null;
  overnight: boolean;
  tooShort: boolean;
  grade: string | null;
  reworkCount: number;
  staffError: boolean;
}

export interface StaffDayRow {
  inspectorId: string;
  inspectorName: string;
  date: string;
  shiftStart: string | null;
  shiftEnd: string | null;
  scheduledWorkSeconds: number;
  activeWorkSeconds: number;
  idleSeconds: number;
  idleDayStartSeconds: number;
  idleBetweenSeconds: number;
  idleDayEndSeconds: number;
  workedInBreakSeconds: number;
  overtimeSeconds: number;
  firstActivityAt: string | null;
  lastActivityAt: string | null;
}

export interface IdleGapRow {
  inspectorId: string;
  inspectorName: string;
  date: string;
  kind: 'DAY_START' | 'BETWEEN' | 'DAY_END';
  start: string;
  end: string;
  idleSeconds: number;
}

export interface QcBreakDef {
  start: string;
  end: string;
  label?: string;
}
export interface QcDayDef {
  start: string;
  end: string;
  breaks: QcBreakDef[];
}
export type QcWeekDef = Record<string, QcDayDef | null>;

export interface PerformanceResponse {
  generatedAt: string;
  scope: {
    days: number;
    since: string | null;
    previousSince: string | null;
    categoryId: string | null;
    inspectorId: string | null;
    minSample: number;
    reliableSample: number;
    tooShortSeconds: number;
  };
  summary: {
    completedCount: number;
    previousCompletedCount: number | null;
    active: DurationStats;
    previousAvgActiveSeconds: number | null;
    avgCycleSeconds: number | null;
    inProgressCount: number;
    overdueCount: number;
    warningCount: number;
    overnightOpenCount: number;
    defaultThresholdMinutes: number;
    quality: QualityStats;
    idle: IdleStats;
  };
  categories: CategoryRow[];
  staff: StaffRow[];
  activeUnits: ActiveUnitRow[];
  idleAnalysis: {
    hourly: Array<{ hour: number; active: number; idle: number; breakTime: number }>;
    hourlyByStaff: Record<string, Array<{ hour: number; active: number; idle: number; breakTime: number }>>;
    byStaffDay: StaffDayRow[];
    longestGaps: IdleGapRow[];
  };
  quality: {
    available: boolean;
    reasons: Array<{ reason: string; label: string; count: number }>;
    responsibility: Array<{ responsibilityType: string; verification: string; count: number }>;
  };
  dailyTrend: Array<{ date: string; completedCount: number; avgActiveSeconds: number | null; medianActiveSeconds: number | null }>;
  weeklyTrend: Array<{ weekStart: string; completedCount: number; avgActiveSeconds: number | null; medianActiveSeconds: number | null }>;
  inspections: InspectionRow[];
  dataQuality: {
    overnightCount: number;
    tooShortCount: number;
    invalidCount: number;
    issues: Array<{
      type: 'OVERNIGHT' | 'TOO_SHORT' | 'INVALID_TIMESTAMPS' | 'ORPHAN_OPEN';
      inspectionId: string;
      erpSerial: string;
      inspectorId: string | null;
      inspectorName: string;
      detail: string;
      at: string;
    }>;
  };
  targetHistory: Array<{
    id: string;
    categoryId: string;
    categoryPath: string[];
    targetMinutes: number | null;
    durationType: string;
    effectiveFrom: string;
    effectiveTo: string | null;
    updatedByName: string | null;
  }>;
  shift: { week: QcWeekDef; isDefault: boolean };
  filterOptions: {
    categories: Array<{ id: string; name: string; path: string[]; qcTargetMinutes: number | null }>;
    inspectors: Array<{ id: string; fullName: string }>;
  };
}

export interface ReworkRow {
  id: string;
  unitId: string;
  erpSerial: string;
  productName: string;
  currentGrade: string | null;
  source: 'MARKETPLACE_RETURN' | 'CORRECTION' | 'MANUAL';
  reason: string;
  reasonLabel: string;
  responsibilityType: 'STAFF' | 'CUSTOMER' | 'PRODUCT' | 'PART_WAREHOUSE' | 'UNDETERMINED';
  verification: 'PENDING' | 'VERIFIED' | 'REJECTED';
  originalInspectorName: string | null;
  originalGrade: string | null;
  originalCompletedAt: string | null;
  reworkInspectorName: string | null;
  reworkGrade: string | null;
  responsibleUserName: string | null;
  verifiedByName: string | null;
  verifiedAt: string | null;
  createdByName: string | null;
  outcome: string | null;
  note: string | null;
  reworkAt: string;
}

/** Grafik / tablo tıklamasıyla açılan ayrıntı listesi. */
export interface DrillDown {
  title: string;
  filter: (row: InspectionRow) => boolean;
}
