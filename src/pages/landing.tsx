import { normalizeStudentNumberKey, isPlaceholderStudentNumber, placeholderStudentNumberMessage, formatStudentIdInput, isValidStudentIdInput, studentIdInputError } from "../lib/student-number";
import { useMasterlistStatus } from "../lib/use-masterlist-status";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SyntheticEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { isAuthenticated } from "../api/auth";
import { toast } from "sonner";

import {
  createAttendanceRequest,
  getStudentAttendanceRequestStatus,
  getPublicStudentRecords,
} from "../api/attendanceRequests";
import type { AttendanceEvidenceType, CreateAttendanceRequestInput, StudentAttendanceRequestStatus, PublicStudentLookup } from "../api/attendanceRequests";
import {
  getStudentAttendanceRecords,
  listAllAttendanceRecords,
  listAttendanceEvents,
  listAttendanceFinalResults,
  listManualAttendanceRecords,
} from "../api/attendance";
import type {
  AttendanceEvent,
  AttendanceFinalResultRecord,
  AttendanceRecord,
  ManualAttendanceRecord,
} from "../api/attendance";
import {
  getStudentFines,
  matchPenalty,
  penaltyResultToFineRecord,
  registerZeroAttendanceFine,
} from "../api/fines";
import type {
  FineRecord,
  PenaltyRecord,
  ZeroAttendanceFinePayload,
} from "../api/fines";
import {
  ALL_SCHOOL_YEARS_VALUE,
  getActiveSchoolYearId,
  getSchoolYearLabel,
  getSelectableSchoolYears,
  listSchoolYears,
} from "../api/schoolYears";
import type { SchoolYearRecord } from "../api/schoolYears";
import { BACKGROUNDS } from "../lib/backgrounds";
import {
  QR_CODE_COLLEGE_OPTIONS,
  getStudentProgramOptions,
  normalizeCollegeKey,
} from "../lib/colleges";
import {
  QR_CODE_YEAR_LEVEL_OPTIONS,
  isStudentExemptFromEvent,
  normalizeYearLevelKey,
} from "../lib/year-levels";
import { LogoMark } from "../components/layout";
import PageBackground from "../components/page-background";
import ThemeToggle from "../components/theme-toggle";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import { Progress } from "../components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";

type LookupState = {
  masterlist?: { active: boolean; schoolYearId: string | null; onMasterlist: boolean };
  resolvedCollege?: string;
  profile?: PublicStudentLookup | null;
  attendance: AttendanceRecord[];
  finalResults: AttendanceFinalResultRecord[];
  attendanceEvents: AttendanceEvent[];
  attendanceRecords: AttendanceRecord[];
  schoolYears: SchoolYearRecord[];
  fines: FineRecord[];
  fallbackFine: FineRecord | null;
  attendanceRequests: StudentAttendanceRequestStatus[];
};

type DisplayFineRecord = FineRecord & {
  merged_fine_ids?: string[];
  merged_record_count?: number;
};

type ProgressiveLoadProgress = {
  percent: number;
  message: string;
  detail: string;
};

function attendanceRequestStatusBadgeClass(
  status: StudentAttendanceRequestStatus["status"],
) {
  if (status === "approved") {
    return "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300";
  }

  if (status === "rejected") {
    return "border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300";
  }

  return "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200";
}

type LandingAttendanceRecordsPageProgress = {
  loadedRows: number;
  pageCount: number;
  isComplete: boolean;
};

const INITIAL_PROGRESSIVE_LOAD_PROGRESS: ProgressiveLoadProgress = {
  percent: 0,
  message: "",
  detail: "",
};

function useProgressivePercent(isActive: boolean, targetPercent: number) {
  const [displayPercent, setDisplayPercent] = useState(0);

  useEffect(() => {
    if (!isActive) {
      setDisplayPercent(targetPercent >= 100 ? 100 : 0);
      return;
    }

    setDisplayPercent((currentPercent) => {
      const nextTarget = Math.max(1, Math.min(100, Math.round(targetPercent)));

      if (currentPercent <= 0) return Math.min(nextTarget, 2);
      return Math.min(currentPercent, nextTarget);
    });
  }, [isActive, targetPercent]);

  useEffect(() => {
    if (!isActive || typeof window === "undefined") return;

    const intervalId = window.setInterval(() => {
      setDisplayPercent((currentPercent) => {
        const nextTarget = Math.max(
          1,
          Math.min(100, Math.round(targetPercent)),
        );

        if (currentPercent >= nextTarget) return currentPercent;

        const remainingPercent = nextTarget - currentPercent;
        const step = Math.max(1, Math.min(5, Math.ceil(remainingPercent / 7)));

        return Math.min(nextTarget, currentPercent + step);
      });
    }, 180);

    return () => window.clearInterval(intervalId);
  }, [isActive, targetPercent]);

  return Math.max(0, Math.min(100, Math.round(displayPercent)));
}

type CollegeLinkedAttendanceScope = {
  hasScope: boolean;
  eventKeys: Set<string>;
  recordIds: Set<string>;
};

type StudentAttendedEventSummary = {
  key: string;
  eventName: string;
  latestScannedAt: string | null;
  eventOrder?: number | null;
  eventDate?: string | null;
  records: AttendanceRecord[];
  totalAbsences: number;
};

type StudentAbsentEventSummary = {
  key: string;
  eventName: string;
  latestScannedAt: string | null;
  eventOrder?: number | null;
  eventDate?: string | null;
  records: AttendanceRecord[];
  remarks: string[];
  totalAbsences: number;
};

type RequiredAttendanceEventSummary = {
  key: string;
  eventName: string;
  eventDate: string | null;
  eventOrder: number | null;
  attended: boolean;
};

type ZeroAttendanceFormState = {
  studentId: string;
  schoolYearId: string;
  name: string;
  yearLevel: string;
  college: string;
  program: string;
  institution: string;
};

type AttendanceRequestFormState = {
  studentId: string;
  schoolYearId: string;
  name: string;
  yearLevel: string;
  college: string;
  program: string;
  institution: string;
  note: string;
  selectedEventIds: string[];
  evidenceByEvent: Record<string, string>;
  evidenceTypeByEvent: Record<string, AttendanceEvidenceType | "">;
  evidencePhotoByEvent: Record<string, string>;
  evidenceDateTimeConfirmedByEvent: Record<string, boolean>;
  hasNoAttendanceRecord: boolean;
  noEventsAttended: boolean;
};

type DetailsCorrectionFormState = {
  studentId: string;
  schoolYearId: string;
  currentName: string;
  currentYearLevel: string;
  currentCollege: string;
  currentProgram: string;
  name: string;
  yearLevel: string;
  college: string;
  program: string;
  note: string;
};

const AUTH_STORAGE_KEYS = [
  "penalyze.auth.session",
  "penalyze.auth.token",
  "penalyze.session",
  "penalyze.token",
  "auth.session",
  "auth.token",
  "session",
  "token",
  "accessToken",
];

const LANDING_RESOURCE_LINKS = [
  {
    audience: "SSG Officers",
    title: "Download QR Scanner",
    description:
      "Download the scanner for checking student QR codes during attendance and monitoring. If this link is expired, inquire with the SSG officers for guidance, especially if you are an SSG officer who needs the scanner for attendance.",
    href: "https://expo.dev/accounts/lem07/projects/ssg-qrcode-scanner/builds/8f0780f1-3eaa-4b2b-b8f1-9db21a789915",
    cta: "Download Scanner",
    download: true,
  },
  {
    audience: "Students",
    title: "Generate Student QR Code",
    description:
      "Create your QR code using your student details before presenting it for scanning.",
    href: "https://ssg-qrcode-generator.vercel.app/",
    cta: "Generate QR Code",
    download: false,
  },
  {
    audience: "Researchers",
    title: "Survey and Statistics Support",
    description:
      "Access external services for thesis Chapter IV survey and statistics needs.",
    href: "https://surveystat.jrmsu-tc.online/",
    cta: "Visit SurveyStat",
    download: false,
  },
] as const;

const ZERO_ATTENDANCE_REMARK =
  "Zero attendance registration from landing page.";
const FINAL_ATTENDANCE_RESULT_NAME = "Final attendance result";
const ALL_YEARS_VALUE = ALL_SCHOOL_YEARS_VALUE;
const DEFAULT_STUDENT_INSTITUTION =
  "Jose Rizal Memorial State University - Tampilisan Campus";

const QR_CODE_INSTITUTION_OPTIONS = [DEFAULT_STUDENT_INSTITUTION] as const;

const emptyZeroAttendanceForm: ZeroAttendanceFormState = {
  studentId: "",
  schoolYearId: "",
  name: "",
  yearLevel: "",
  college: "",
  program: "",
  institution: DEFAULT_STUDENT_INSTITUTION,
};

const emptyAttendanceRequestForm: AttendanceRequestFormState = {
  studentId: "",
  schoolYearId: "",
  name: "",
  yearLevel: "",
  college: "",
  program: "",
  institution: DEFAULT_STUDENT_INSTITUTION,
  note: "",
  selectedEventIds: [],
  evidenceByEvent: {},
  evidenceTypeByEvent: {},
  evidencePhotoByEvent: {},
  evidenceDateTimeConfirmedByEvent: {},
  hasNoAttendanceRecord: false,
  noEventsAttended: false,
};

const emptyDetailsCorrectionForm: DetailsCorrectionFormState = {
  studentId: "",
  schoolYearId: "",
  currentName: "",
  currentYearLevel: "",
  currentCollege: "",
  currentProgram: "",
  name: "",
  yearLevel: "",
  college: "",
  program: "",
  note: "",
};

const textInputClassName =
  "min-h-12 w-full rounded-2xl border bg-background px-4 text-base outline-none transition focus:border-primary focus:ring-4 focus:ring-ring/20";

const selectTriggerClassName =
  "min-h-12 w-full min-w-0 max-w-full rounded-2xl border bg-background px-4 py-2 text-left text-base font-semibold outline-none transition focus:border-primary focus:ring-4 focus:ring-ring/20 [&>span]:min-w-0 [&>span]:wrap-anywhere lg:[&>span]:truncate";

const customSelectInputClassName =
  "mt-2 min-h-10 w-full rounded-xl border bg-background px-3 text-sm outline-none transition focus:border-primary focus:ring-4 focus:ring-ring/20";

const landingDialogContentClassName =
  "left-2 right-2 top-2 bottom-2 h-auto max-h-none w-auto max-w-none min-w-0 grid-cols-1 translate-x-0 translate-y-0 overflow-y-auto overscroll-contain wrap-break-word sm:left-1/2 sm:right-auto sm:top-1/2 sm:bottom-auto sm:max-h-[calc(100dvh-2rem)] sm:w-[calc(100%-2rem)] sm:-translate-x-1/2 sm:-translate-y-1/2 [&>*]:min-w-0";

const landingDialogHeaderClassName =
  "min-w-0 max-sm:-mx-4 max-sm:-mt-4 max-sm:border-b max-sm:px-4 max-sm:pt-4 max-sm:pb-3";

const landingDialogFooterClassName =
  "min-w-0 max-sm:-mx-4 max-sm:-mb-4 max-sm:border-t max-sm:px-4 max-sm:py-3 sm:pt-2";


function hasStudentSelectOption(
  options: readonly string[],
  value?: string | null,
) {
  const cleanValue = String(value ?? "").trim();

  return Boolean(cleanValue) && options.includes(cleanValue);
}

function renderCurrentStudentSelectOption(
  options: readonly string[],
  value?: string | null,
) {
  const cleanValue = String(value ?? "").trim();

  if (!cleanValue || hasStudentSelectOption(options, cleanValue)) return null;

  return (
    <SelectItem value={cleanValue} className="max-w-full whitespace-normal wrap-anywhere">
      {cleanValue}
    </SelectItem>
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getExpiryTime(value: unknown) {
  if (typeof value === "number") {
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }

  if (typeof value === "string" && value.trim()) {
    const parsedNumericValue = Number(value);
    if (!Number.isNaN(parsedNumericValue)) {
      return parsedNumericValue < 1_000_000_000_000
        ? parsedNumericValue * 1000
        : parsedNumericValue;
    }

    const parsedDateValue = new Date(value).getTime();
    if (!Number.isNaN(parsedDateValue)) return parsedDateValue;
  }

  return null;
}

function hasUsableSessionPayload(payload: Record<string, unknown>) {
  const expiresAt = payload.expiresAt ?? payload.expires_at ?? payload.exp;
  const expiryTime = getExpiryTime(expiresAt);

  if (expiryTime !== null && expiryTime <= Date.now()) return false;

  return Boolean(
    payload.token ||
    payload.accessToken ||
    payload.access_token ||
    payload.jwt ||
    payload.user ||
    payload.email ||
    payload.id,
  );
}

function hasStoredSessionValue(value: string | null) {
  if (!value) return false;

  const cleanValue = value.trim();
  if (!cleanValue || cleanValue === "null" || cleanValue === "undefined")
    return false;

  try {
    const parsedValue: unknown = JSON.parse(cleanValue);

    if (typeof parsedValue === "string") return parsedValue.trim().length > 0;
    if (!isRecord(parsedValue)) return Boolean(parsedValue);

    return hasUsableSessionPayload(parsedValue);
  } catch {
    return true;
  }
}

function hasCurrentSession() {
  if (typeof window === "undefined") return false;

  const storageAreas: Storage[] = [window.localStorage, window.sessionStorage];

  return storageAreas.some((storageArea) => {
    try {
      return AUTH_STORAGE_KEYS.some((key) =>
        hasStoredSessionValue(storageArea.getItem(key)),
      );
    } catch {
      return false;
    }
  });
}

function formatDate(value?: string | null) {
  if (!value) return "—";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";

  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
  }).format(date);
}

function formatAbsenceCount(value: number, forceTenPlus = false) {
  const numericValue = Number(value || 0);

  if (forceTenPlus || numericValue >= 10) return "10+";

  return String(numericValue);
}

function getTotalAbsences(
  attendance: AttendanceRecord[],
  fines: FineRecord[] = [],
) {
  const attendanceAbsences = attendance.map(getRecordAbsenceCount);
  const fineAbsences = fines.map(getFineAbsenceCount);

  return Math.max(0, ...attendanceAbsences, ...fineAbsences);
}

function getRecordTimestamp(record: AttendanceRecord) {
  const value = record.scanned_at ?? record.created_at;
  const time = value ? new Date(value).getTime() : 0;

  return Number.isNaN(time) ? 0 : time;
}

function getAttendanceRecordBackendEventTime(record: AttendanceRecord) {
  const recordData = record as Record<string, unknown>;
  const value =
    (recordData.event_start_at as string | null | undefined) ??
    (recordData.event_end_at as string | null | undefined) ??
    record.scanned_at ??
    record.created_at;
  const time = value ? new Date(value).getTime() : 0;

  return Number.isNaN(time) ? 0 : time;
}

function compareAttendanceRecordsByBackendEventOrder(
  leftRecord: AttendanceRecord,
  rightRecord: AttendanceRecord,
) {
  const leftOrder =
    getAttendanceRecordEventOrderValue(leftRecord) ?? Number.MAX_SAFE_INTEGER;
  const rightOrder =
    getAttendanceRecordEventOrderValue(rightRecord) ?? Number.MAX_SAFE_INTEGER;
  const orderDifference = leftOrder - rightOrder;

  if (orderDifference !== 0) return orderDifference;

  const timeDifference =
    getAttendanceRecordBackendEventTime(leftRecord) -
    getAttendanceRecordBackendEventTime(rightRecord);
  if (timeDifference !== 0) return timeDifference;

  return eventNameCollator.compare(
    getRecordEventName(leftRecord),
    getRecordEventName(rightRecord),
  );
}

function getDateYear(value?: string | null) {
  if (!value) return "";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  return String(date.getFullYear());
}

function getAttendanceRecordYear(
  record: AttendanceRecord,
  eventById?: Map<string, AttendanceEvent>,
) {
  const linkedEvent = record.event_id
    ? (eventById?.get(String(record.event_id)) ?? null)
    : null;

  return (
    record.school_year_id ||
    getAttendanceEventYear(linkedEvent) ||
    getDateYear(record.scanned_at ?? record.created_at ?? null)
  );
}

function getAttendanceEventById(attendanceEvents: AttendanceEvent[]) {
  return new Map(attendanceEvents.map((event) => [String(event.id), event]));
}

function getPositiveEventOrder(value: unknown) {
  const numericValue = Number(value ?? 0);

  return Number.isFinite(numericValue) && numericValue > 0
    ? numericValue
    : null;
}

function getAttendanceEventOrderValue(event?: AttendanceEvent | null) {
  return getPositiveEventOrder(
    event ? (event as Record<string, unknown>).event_order : null,
  );
}

function getAttendanceRecordEventOrderValue(
  record: AttendanceRecord,
  eventById?: Map<string, AttendanceEvent>,
) {
  const directOrder = getPositiveEventOrder(
    (record as Record<string, unknown>).event_order,
  );
  if (directOrder !== null) return directOrder;

  const eventId = String(record.event_id ?? "").trim();
  const linkedEvent = eventId ? (eventById?.get(eventId) ?? null) : null;

  return getAttendanceEventOrderValue(linkedEvent);
}

function getFineEventOrderValue(
  fine: FineRecord,
  eventById?: Map<string, AttendanceEvent>,
) {
  const directOrder = getPositiveEventOrder(
    (fine as Record<string, unknown>).attendance_event_order ??
      (fine as Record<string, unknown>).event_order,
  );
  if (directOrder !== null) return directOrder;

  const eventId = getFineAttendanceEventId(fine);
  const linkedEvent = eventId ? (eventById?.get(eventId) ?? null) : null;

  return getAttendanceEventOrderValue(linkedEvent);
}

function getBackendEventSortTime(value?: string | null) {
  const time = value ? new Date(value).getTime() : 0;

  return Number.isNaN(time) ? 0 : time;
}

function getAttendanceEventDateValue(event?: AttendanceEvent | null) {
  return event?.event_start_at ?? event?.event_end_at ?? null;
}

function getAttendanceEventYear(event?: AttendanceEvent | null) {
  return (
    event?.school_year_id || getDateYear(getAttendanceEventDateValue(event))
  );
}

function getFineAttendanceRecordDateValue(
  fine: FineRecord,
  attendanceRecordById?: Map<string, AttendanceRecord>,
) {
  const linkedRecord =
    attendanceRecordById?.get(getFineAttendanceRecordId(fine)) ?? null;

  return linkedRecord?.scanned_at ?? linkedRecord?.created_at ?? null;
}

function getFineAttendanceEventDateValue(
  fine: FineRecord,
  eventById?: Map<string, AttendanceEvent>,
) {
  const linkedEvent = eventById?.get(getFineAttendanceEventId(fine)) ?? null;

  return getAttendanceEventDateValue(linkedEvent);
}

function getFineRecordYear(
  fine: FineRecord,
  eventById?: Map<string, AttendanceEvent>,
  attendanceRecordById?: Map<string, AttendanceRecord>,
) {
  const linkedEvent = eventById?.get(getFineAttendanceEventId(fine)) ?? null;

  return (
    fine.school_year_id ||
    getAttendanceEventYear(linkedEvent) ||
    getDateYear(getFineAttendanceEventDateValue(fine, eventById)) ||
    getDateYear(getFineAttendanceRecordDateValue(fine, attendanceRecordById)) ||
    getDateYear(fine.created_at ?? null)
  );
}

function getLookupYearOptions(
  attendance: AttendanceRecord[],
  finalResults: AttendanceFinalResultRecord[],
  fines: FineRecord[],
  schoolYears: SchoolYearRecord[],
  eventById?: Map<string, AttendanceEvent>,
  attendanceRecordById?: Map<string, AttendanceRecord>,
) {
  return Array.from(
    new Set(
      [
        ...schoolYears.map((schoolYear) => schoolYear.id),
        ...attendance.map((record) =>
          getAttendanceRecordYear(record, eventById),
        ),
        ...finalResults.map((result) => result.school_year_id || ""),
        ...fines.map((fine) =>
          getFineRecordYear(fine, eventById, attendanceRecordById),
        ),
      ].filter(Boolean),
    ),
  );
}

function matchesSelectedYear(recordYear: string, selectedYear: string) {
  return selectedYear === ALL_YEARS_VALUE || recordYear === selectedYear;
}

function getLandingActiveSchoolYearId(schoolYears: SchoolYearRecord[]) {
  return (
    getActiveSchoolYearId(getSelectableSchoolYears(schoolYears)) ||
    getActiveSchoolYearId(schoolYears) ||
    schoolYears.find((schoolYear) => schoolYear.id)?.id ||
    ""
  );
}

function getRecordEventName(
  record: AttendanceRecord,
  eventById?: Map<string, AttendanceEvent>,
) {
  const eventId = String(record.event_id ?? "").trim();
  const linkedEvent = eventId ? (eventById?.get(eventId) ?? null) : null;

  if (linkedEvent?.name) return linkedEvent.name;
  if (record.event_name) return record.event_name;
  if (eventId) return `Event ${eventId}`;

  return record.import_id ? "File import" : "Manual attendance";
}

function normalizeEventKey(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const eventNameCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

function parseEventSequence(value?: string | null) {
  const cleanValue = String(value ?? "").trim();
  if (!cleanValue) return null;

  const sequencePatterns = [
    /^#?0*(\d+)\s*(?:[.)-]|$)/,
    /\b(?:event|activity|program|attendance|attended|day|no\.?)[\s_-]*#?0*(\d+)\b/i,
    /\b0*(\d+)\s*(?:st|nd|rd|th)?\s*(?:event|activity|program|attendance|day)\b/i,
  ];

  for (const pattern of sequencePatterns) {
    const match = cleanValue.match(pattern);
    const parsedValue = match ? Number(match[1]) : Number.NaN;

    if (Number.isFinite(parsedValue)) return parsedValue;
  }

  return null;
}

function getAttendanceEventSequence(
  record: AttendanceRecord,
  eventById?: Map<string, AttendanceEvent>,
) {
  const backendEventOrder = getAttendanceRecordEventOrderValue(
    record,
    eventById,
  );
  if (backendEventOrder !== null) return backendEventOrder;

  const candidates = [
    record.event_name,
    record.event_id,
    record.import_id,
    record.remarks,
  ];

  for (const candidate of candidates) {
    const sequence = parseEventSequence(candidate);
    if (sequence !== null) return sequence;
  }

  return null;
}

function getSummaryEventSequence(summary: StudentAttendedEventSummary) {
  if (summary.eventOrder && summary.eventOrder > 0) return summary.eventOrder;

  const directSequence =
    parseEventSequence(summary.eventName) ?? parseEventSequence(summary.key);
  if (directSequence !== null) return directSequence;

  for (const record of summary.records) {
    const recordSequence = getAttendanceEventSequence(record);
    if (recordSequence !== null) return recordSequence;
  }

  return null;
}

function getSummaryEarliestTime(summary: StudentAttendedEventSummary) {
  const eventTime = getBackendEventSortTime(summary.eventDate);
  if (eventTime > 0) return eventTime;

  const validTimes = summary.records
    .map(getRecordTimestamp)
    .filter((time) => time > 0);

  if (!validTimes.length) return 0;

  return Math.min(...validTimes);
}

function compareStudentAttendedEventSummaries(
  leftSummary: StudentAttendedEventSummary,
  rightSummary: StudentAttendedEventSummary,
) {
  const leftSequence = getSummaryEventSequence(leftSummary);
  const rightSequence = getSummaryEventSequence(rightSummary);

  if (leftSequence !== null || rightSequence !== null) {
    if (leftSequence === null) return 1;
    if (rightSequence === null) return -1;
    if (leftSequence !== rightSequence) return leftSequence - rightSequence;
  }

  const timeDifference =
    getSummaryEarliestTime(leftSummary) - getSummaryEarliestTime(rightSummary);
  if (timeDifference !== 0) return timeDifference;

  return eventNameCollator.compare(
    leftSummary.eventName,
    rightSummary.eventName,
  );
}

function hasZeroAttendanceMarker(...values: unknown[]) {
  return values.some((value) =>
    String(value ?? "")
      .toLowerCase()
      .includes("zero attendance"),
  );
}

function isZeroAttendanceRecord(record: AttendanceRecord) {
  const recordData = record as Record<string, unknown>;

  return hasZeroAttendanceMarker(
    record.remarks,
    recordData.attendance_remarks,
    recordData.classification,
    recordData.status,
    recordData.result,
  );
}

function isZeroAttendanceFine(fine: FineRecord) {
  const fineData = fine as Record<string, unknown>;

  return hasZeroAttendanceMarker(
    fine.attendance_remarks,
    fineData.remarks,
    fineData.classification,
    fineData.result,
  );
}

function hasZeroAttendanceResult(
  attendance: AttendanceRecord[],
  fines: FineRecord[],
) {
  return (
    attendance.some(isZeroAttendanceRecord) || fines.some(isZeroAttendanceFine)
  );
}

function getStudentDisplayName(
  attendance: AttendanceRecord[],
  fines: FineRecord[],
  fallbackId: string,
) {
  return (
    attendance.find((record) => record.name)?.name ||
    fines.find((fine) => fine.name)?.name ||
    fallbackId
  );
}

function normalizeDisplayValue(value: unknown) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function getAttendanceEventForMissedResult(
  missedEvent: NonNullable<AttendanceFinalResultRecord["missed_events"]>[number],
  attendanceEvents: AttendanceEvent[],
) {
  const eventId = String(missedEvent.id ?? "").trim();
  if (eventId) {
    const idMatch = attendanceEvents.find(
      (event) => String(event.id ?? "").trim() === eventId,
    );
    if (idMatch) return idMatch;
  }

  const eventName = normalizeEventKey(missedEvent.name ?? "");
  if (!eventName) return null;

  return (
    attendanceEvents.find(
      (event) => normalizeEventKey(event.name) === eventName,
    ) ?? null
  );
}

function hasFinalAttendanceResultMarker(...values: unknown[]) {
  const finalAttendanceResultNames = new Set([
    normalizeDisplayValue(FINAL_ATTENDANCE_RESULT_NAME),
    "attendance final result",
    "final_attendance_result",
  ]);

  return values.some((value) => {
    const normalizedValue = normalizeDisplayValue(value);

    return (
      Boolean(normalizedValue) && finalAttendanceResultNames.has(normalizedValue)
    );
  });
}

function isFinalAttendanceResultRecord(record: AttendanceRecord) {
  const recordData = record as Record<string, unknown>;

  return Boolean(
    recordData.is_final_attendance_result ||
      recordData.isFinalAttendanceResult ||
      hasFinalAttendanceResultMarker(
        record.event_name,
        recordData.attendance_result_type,
        recordData.source_type,
        recordData.record_type,
        recordData.type,
        recordData.kind,
      ),
  );
}

function getAttendanceDisplayKey(record: AttendanceRecord) {
  return [
    normalizeDisplayValue(record.student_id),
    normalizeDisplayValue(record.event_id || getRecordEventName(record)),
    normalizeDisplayValue(record.import_id),
    normalizeDisplayValue(formatDate(record.scanned_at ?? record.created_at)),
    Number(record.no_of_absences || 0),
    normalizeDisplayValue(record.remarks),
  ].join("::");
}

function getUniqueDisplayAttendance(attendance: AttendanceRecord[]) {
  const uniqueAttendance = new Map<string, AttendanceRecord>();

  attendance.forEach((record) => {
    const key = getAttendanceDisplayKey(record);
    const savedRecord = uniqueAttendance.get(key);

    if (
      !savedRecord ||
      getRecordTimestamp(record) > getRecordTimestamp(savedRecord)
    ) {
      uniqueAttendance.set(key, record);
    }
  });

  return Array.from(uniqueAttendance.values()).sort(
    compareAttendanceRecordsByBackendEventOrder,
  );
}

function getAttendanceRecordId(record: AttendanceRecord) {
  return String(record.id ?? "").trim();
}

function getAttendanceRecordById(attendanceRecords: AttendanceRecord[]) {
  const recordsById = new Map<string, AttendanceRecord>();

  attendanceRecords.forEach((record) => {
    const recordId = getAttendanceRecordId(record);
    if (recordId) recordsById.set(recordId, record);
  });

  return recordsById;
}

function getAttendanceRecordCollegeKey(record: AttendanceRecord) {
  return normalizeCollegeKey(record.college);
}

function getStudentCollegeKey(attendance: AttendanceRecord[]) {
  const latestRecordWithCollege = getUniqueDisplayAttendance(attendance).find(
    (record) => getAttendanceRecordCollegeKey(record),
  );

  return latestRecordWithCollege
    ? getAttendanceRecordCollegeKey(latestRecordWithCollege)
    : null;
}

function getResolvedStudentCollegeKey(
  attendance: AttendanceRecord[],
  finalResult: AttendanceFinalResultRecord | null | undefined,
  preferredCollegeKey?: string | null,
) {
  return normalizeCollegeKey(preferredCollegeKey) || normalizeCollegeKey(finalResult?.college) || getStudentCollegeKey(attendance);
}

function getStudentYearLevel(attendance: AttendanceRecord[]) {
  const latestRecord = getUniqueDisplayAttendance(attendance).find((record) =>
    normalizeYearLevelKey(record.year_level),
  );
  return latestRecord?.year_level ?? null;
}

function getResolvedStudentYearLevel(
  attendance: AttendanceRecord[],
  finalResult: AttendanceFinalResultRecord | null | undefined,
) {
  return finalResult?.year_level || getStudentYearLevel(attendance);
}

function getAttendanceEventSummaryKey(
  record: AttendanceRecord,
  eventById?: Map<string, AttendanceEvent>,
) {
  if (isZeroAttendanceRecord(record) || isFinalAttendanceResultRecord(record))
    return "";

  const eventId = String(record.event_id ?? "").trim();
  if (eventId) return `event-id:${eventId}`;

  const eventName = getRecordEventName(record, eventById);
  const normalizedEventName = normalizeEventKey(eventName);
  if (normalizedEventName) return `event-name:${normalizedEventName}`;

  const importId = String(record.import_id ?? "").trim();
  if (importId)
    return `import-event:${normalizeEventKey(importId) || importId}`;

  return "";
}

function hasAttendanceEventIdentity(
  record: AttendanceRecord,
  eventById?: Map<string, AttendanceEvent>,
) {
  return Boolean(getAttendanceEventSummaryKey(record, eventById));
}

function getAttendanceEventSummaryDateValue(
  record: AttendanceRecord,
  eventById?: Map<string, AttendanceEvent>,
) {
  const eventId = String(record.event_id ?? "").trim();
  const linkedEvent = eventId ? (eventById?.get(eventId) ?? null) : null;

  return (
    getAttendanceEventDateValue(linkedEvent) ??
    record.scanned_at ??
    record.created_at ??
    null
  );
}

function getCollegeLinkedEventSummaryMap(
  attendance: AttendanceRecord[],
  allAttendanceRecords: AttendanceRecord[] = [],
  attendanceEvents: AttendanceEvent[] = [],
  preferredCollegeKey?: string | null,
  preferredYearLevel?: string | null,
) {
  const studentCollegeKey = normalizeCollegeKey(preferredCollegeKey) || getStudentCollegeKey(attendance);
  const studentYearLevel = preferredYearLevel || getStudentYearLevel(attendance);

  if (!studentCollegeKey || !allAttendanceRecords.length) return null;

  const eventById = getAttendanceEventById(attendanceEvents);
  const summaries = new Map<string, StudentAbsentEventSummary>();

  getUniqueDisplayAttendance(allAttendanceRecords)
    .filter(
      (record) =>
        !isZeroAttendanceRecord(record) &&
        !isFinalAttendanceResultRecord(record) &&
        getAttendanceRecordCollegeKey(record) === studentCollegeKey &&
        hasAttendanceEventIdentity(record, eventById) &&
        !isStudentExemptFromEvent(
          eventById.get(String(record.event_id ?? "").trim()),
          studentCollegeKey,
          studentYearLevel,
        ),
    )
    .forEach((record) => {
      const eventName = getRecordEventName(record, eventById);
      const key = getAttendanceEventSummaryKey(record, eventById);

      if (!key) return;

      const eventDate = getAttendanceEventSummaryDateValue(record, eventById);

      addAbsentEventSummary(summaries, {
        key,
        eventName,
        latestScannedAt: eventDate,
        eventOrder: getAttendanceRecordEventOrderValue(record, eventById),
        eventDate,
        remarks: ["No attendance record found for this college-linked event."],
        totalAbsences: 1,
      });
    });

  return summaries.size ? summaries : null;
}

function getCollegeLinkedAbsentEventSummaries(
  attendance: AttendanceRecord[],
  allAttendanceRecords: AttendanceRecord[] = [],
  attendanceEvents: AttendanceEvent[] = [],
  preferredCollegeKey?: string | null,
  preferredYearLevel?: string | null,
) {
  const collegeLinkedEvents = getCollegeLinkedEventSummaryMap(
    attendance,
    allAttendanceRecords,
    attendanceEvents,
    preferredCollegeKey,
    preferredYearLevel,
  );

  if (!collegeLinkedEvents) return null;

  const attendedEventKeys = new Set(
    getStudentAttendedEventSummaries(attendance, attendanceEvents).map(
      (eventSummary) => eventSummary.key,
    ),
  );

  return Array.from(collegeLinkedEvents.values())
    .filter((eventSummary) => !attendedEventKeys.has(eventSummary.key))
    .map((summary) => ({
      ...summary,
      remarks: Array.from(new Set(summary.remarks)),
      records: [...summary.records].sort(
        compareAttendanceRecordsByBackendEventOrder,
      ),
    }))
    .sort(compareStudentAbsentEventSummaries);
}

function getCollegeLinkedAttendanceScope(
  attendance: AttendanceRecord[],
  allAttendanceRecords: AttendanceRecord[] = [],
  attendanceEvents: AttendanceEvent[] = [],
  preferredCollegeKey?: string | null,
  preferredYearLevel?: string | null,
): CollegeLinkedAttendanceScope {
  const collegeLinkedEvents = getCollegeLinkedEventSummaryMap(
    attendance,
    allAttendanceRecords,
    attendanceEvents,
    preferredCollegeKey,
    preferredYearLevel,
  );
  const eventKeys = new Set<string>();
  const recordIds = new Set<string>();

  if (!collegeLinkedEvents) {
    return { hasScope: false, eventKeys, recordIds };
  }

  collegeLinkedEvents.forEach((_summary, key) => eventKeys.add(key));

  const studentCollegeKey = normalizeCollegeKey(preferredCollegeKey) || getStudentCollegeKey(attendance);
  const eventById = getAttendanceEventById(attendanceEvents);

  getUniqueDisplayAttendance(allAttendanceRecords).forEach((record) => {
    const recordId = getAttendanceRecordId(record);
    const recordEventKey = getAttendanceEventSummaryKey(record, eventById);

    if (
      recordId &&
      recordEventKey &&
      eventKeys.has(recordEventKey) &&
      getAttendanceRecordCollegeKey(record) === studentCollegeKey
    ) {
      recordIds.add(recordId);
    }
  });

  return { hasScope: true, eventKeys, recordIds };
}

function getStudentAttendedEventSummaries(
  attendance: AttendanceRecord[],
  attendanceEvents: AttendanceEvent[] = [],
) {
  const summaries = new Map<string, StudentAttendedEventSummary>();
  const eventById = getAttendanceEventById(attendanceEvents);
  const studentCollegeKey = getStudentCollegeKey(attendance);
  const studentYearLevel = getStudentYearLevel(attendance);

  getUniqueDisplayAttendance(attendance)
    .filter((record) => {
      if (
        isZeroAttendanceRecord(record) ||
        isFinalAttendanceResultRecord(record) ||
        isExplicitAbsentAttendanceRecord(record) ||
        !(record.event_id || record.event_name || record.import_id)
      ) {
        return false;
      }

      if (!studentCollegeKey) return true;

      const recordCollegeKey = getAttendanceRecordCollegeKey(record);
      if (recordCollegeKey !== studentCollegeKey) return false;

      const eventId = String(record.event_id ?? "").trim();
      const linkedEvent = eventId ? (eventById.get(eventId) ?? null) : null;

      return !isStudentExemptFromEvent(
        linkedEvent,
        studentCollegeKey,
        studentYearLevel,
      );
    })
    .forEach((record) => {
      const eventName = getRecordEventName(record, eventById);
      const key =
        getAttendanceEventSummaryKey(record, eventById) ||
        `attendance-event-${record.id}`;
      const currentSummary = summaries.get(key);
      const recordTime = getRecordTimestamp(record);

      if (!currentSummary) {
        const eventDate = getAttendanceEventSummaryDateValue(record, eventById);

        summaries.set(key, {
          key,
          eventName,
          latestScannedAt: record.scanned_at ?? record.created_at ?? null,
          eventOrder: getAttendanceRecordEventOrderValue(record, eventById),
          eventDate,
          records: [record],
          totalAbsences: 0,
        });
        return;
      }

      const latestTime = currentSummary.latestScannedAt
        ? new Date(currentSummary.latestScannedAt).getTime()
        : 0;

      currentSummary.records.push(record);
      currentSummary.eventOrder =
        currentSummary.eventOrder ??
        getAttendanceRecordEventOrderValue(record, eventById);
      currentSummary.eventDate =
        currentSummary.eventDate ??
        getAttendanceEventSummaryDateValue(record, eventById);

      if (recordTime > (Number.isNaN(latestTime) ? 0 : latestTime)) {
        currentSummary.latestScannedAt =
          record.scanned_at ??
          record.created_at ??
          currentSummary.latestScannedAt;
      }
    });

  return Array.from(summaries.values())
    .map((summary) => ({
      ...summary,
      records: [...summary.records].sort(
        compareAttendanceRecordsByBackendEventOrder,
      ),
    }))
    .sort(compareStudentAttendedEventSummaries);
}

function getFinalResultAttendedEventSummaries(
  finalResult: AttendanceFinalResultRecord,
  attendance: AttendanceRecord[],
): StudentAttendedEventSummary[] {
  if (!Array.isArray(finalResult.event_details)) return [];

  const attendanceById = new Map(
    getUniqueDisplayAttendance(attendance).map((record) => [
      String(record.id ?? "").trim(),
      record,
    ]),
  );

  return finalResult.event_details
    .filter((event) => event.attended)
    .map((event, index) => {
      const eventId = String(event.id ?? "").trim();
      const recordId = String(event.record_id ?? "").trim();
      const matchedRecord = recordId ? attendanceById.get(recordId) : null;
      const eventDate = event.event_start_at ?? event.event_end_at ?? null;
      const eventName = String(event.name ?? "").trim();
      const fallbackTimestamp =
        event.scanned_at ??
        eventDate ??
        finalResult.source_updated_at ??
        finalResult.updated_at ??
        finalResult.created_at;
      const syntheticRecord: AttendanceRecord = {
        id:
          recordId ||
          `final-result-event-detail:${eventId || normalizeEventKey(eventName) || index + 1}`,
        school_year_id: finalResult.school_year_id,
        import_id: null,
        event_id: eventId || null,
        event_name: eventName || null,
        event_order: event.event_order ?? null,
        event_start_at: event.event_start_at ?? null,
        event_end_at: event.event_end_at ?? null,
        student_id: finalResult.student_id,
        name: finalResult.name,
        year_level: finalResult.year_level,
        college: finalResult.college,
        program: finalResult.program,
        institution: finalResult.institution,
        no_of_absences: 0,
        remarks: event.remarks,
        scanned_at: event.scanned_at,
        deleted_at: null,
        deleted_by: null,
        delete_reason: null,
        created_at: fallbackTimestamp,
        updated_at: fallbackTimestamp,
      };

      return {
        key: eventId
          ? `event-id:${eventId}`
          : `final-result-attended-event:${normalizeEventKey(eventName) || index + 1}`,
        eventName:
          eventName ||
          (event.event_order !== null
            ? `Event ${event.event_order}`
            : "Attended event"),
        latestScannedAt: event.scanned_at,
        eventOrder: event.event_order,
        eventDate,
        records: [matchedRecord ?? syntheticRecord],
        totalAbsences: 0,
      };
    });
}

function getRecordAbsenceCount(record: AttendanceRecord) {
  const numericValue = Number(record.no_of_absences ?? 0);

  if (!Number.isFinite(numericValue)) return 0;

  return Math.max(0, numericValue);
}

function getFineAbsenceCount(fine: FineRecord) {
  const numericValue = Number(fine.no_of_absences ?? 0);

  if (!Number.isFinite(numericValue)) return 0;

  return Math.max(0, numericValue);
}

function getFineAttendanceRecordId(fine: FineRecord) {
  return String(fine.attendance_record_id ?? "").trim();
}

function getFineAttendanceEventId(fine: FineRecord) {
  return String(fine.attendance_event_id ?? "").trim();
}

function isFineLinkedToAttendanceRecord(
  fine: FineRecord,
  record: AttendanceRecord,
) {
  const fineAttendanceRecordId = getFineAttendanceRecordId(fine);
  const fineAttendanceEventId = getFineAttendanceEventId(fine);

  return Boolean(
    (fineAttendanceRecordId &&
      fineAttendanceRecordId === String(record.id ?? "")) ||
    (fineAttendanceEventId &&
      fineAttendanceEventId === String(record.event_id ?? "")),
  );
}

function isExplicitAbsentAttendanceRecord(record: AttendanceRecord) {
  const recordData = record as Record<string, unknown>;
  const statusValues = [
    recordData.status,
    recordData.attendance_status,
    recordData.classification,
    recordData.result,
    record.remarks,
  ]
    .map(normalizeDisplayValue)
    .filter(Boolean);

  return statusValues.some((value) =>
    /(^|\s)(absent|absence|missed|not attended|unattended|no show)(\s|$)/.test(
      value,
    ),
  );
}

function getFineAbsentEventName(
  fine: FineRecord,
  eventById?: Map<string, AttendanceEvent>,
) {
  const fineData = fine as Record<string, unknown>;
  const backendEventName = String(
    fineData.attendance_event_name ?? fineData.event_name ?? "",
  ).trim();
  const eventId = getFineAttendanceEventId(fine);
  const linkedEvent = eventId ? (eventById?.get(eventId) ?? null) : null;

  if (backendEventName) return backendEventName;
  if (linkedEvent?.name) return linkedEvent.name;
  if (eventId) return `Event ${eventId}`;

  return "Absence record";
}

function getFineAbsentEventDateValue(
  fine: FineRecord,
  eventById?: Map<string, AttendanceEvent>,
) {
  const fineData = fine as Record<string, unknown>;
  const linkedEvent = eventById?.get(getFineAttendanceEventId(fine)) ?? null;

  return (
    (fineData.attendance_event_start_at as string | null | undefined) ??
    (fineData.attendance_event_end_at as string | null | undefined) ??
    getAttendanceEventDateValue(linkedEvent) ??
    fine.created_at ??
    fine.updated_at ??
    null
  );
}

function hasFineLinkedAttendanceEvent(fine: FineRecord) {
  return Boolean(getFineAttendanceEventId(fine));
}

function getPositiveAttendanceEventSequence(record: AttendanceRecord) {
  const sequence = getAttendanceEventSequence(record);

  return sequence !== null && sequence > 0 ? sequence : null;
}

function getAttendanceEventSequenceSet(attendance: AttendanceRecord[]) {
  const sequenceSet = new Set<number>();

  attendance.forEach((record) => {
    if (isZeroAttendanceRecord(record) || isFinalAttendanceResultRecord(record))
      return;

    const sequence = getPositiveAttendanceEventSequence(record);
    if (sequence !== null) sequenceSet.add(sequence);
  });

  return sequenceSet;
}

function getInferredMissingAttendanceSequences(
  attendance: AttendanceRecord[],
  totalAbsences: number,
) {
  const sequenceSet = getAttendanceEventSequenceSet(attendance);
  const sequences = Array.from(sequenceSet).sort(
    (leftSequence, rightSequence) => leftSequence - rightSequence,
  );

  if (!sequences.length || totalAbsences <= 0) return [];

  const latestSequence = Math.max(...sequences);
  const missingSequences: number[] = [];

  for (let sequence = 1; sequence <= latestSequence; sequence += 1) {
    if (!sequenceSet.has(sequence)) missingSequences.push(sequence);
  }

  return missingSequences.length <= totalAbsences
    ? missingSequences
    : missingSequences.slice(-totalAbsences);
}

function getAbsentSummaryAbsenceCount(summary: StudentAbsentEventSummary) {
  return summary.records.length > 0 ? 1 : Math.max(1, summary.totalAbsences);
}

function getAbsentSummariesAbsenceCount(
  summaries: Map<string, StudentAbsentEventSummary>,
) {
  return Array.from(summaries.values()).reduce(
    (total, summary) => total + getAbsentSummaryAbsenceCount(summary),
    0,
  );
}

function hasAbsentSummarySequence(
  summaries: Map<string, StudentAbsentEventSummary>,
  sequence: number,
) {
  return Array.from(summaries.values()).some(
    (summary) => getAbsentEventSequence(summary) === sequence,
  );
}

function getFineAbsentEventRemarks(fine: FineRecord) {
  return String(fine.attendance_remarks ?? "").trim();
}

function getAbsentEventSequence(summary: StudentAbsentEventSummary) {
  if (summary.eventOrder && summary.eventOrder > 0) return summary.eventOrder;

  const directSequence =
    parseEventSequence(summary.eventName) ?? parseEventSequence(summary.key);
  if (directSequence !== null) return directSequence;

  for (const record of summary.records) {
    const recordSequence = getAttendanceEventSequence(record);
    if (recordSequence !== null) return recordSequence;
  }

  return null;
}

function getAbsentSummaryEarliestTime(summary: StudentAbsentEventSummary) {
  const eventTime = getBackendEventSortTime(summary.eventDate);
  if (eventTime > 0) return eventTime;

  const recordTimes = summary.records
    .map(getRecordTimestamp)
    .filter((time) => time > 0);

  if (recordTimes.length) return Math.min(...recordTimes);

  const latestTime = summary.latestScannedAt
    ? new Date(summary.latestScannedAt).getTime()
    : 0;

  return Number.isNaN(latestTime) ? 0 : latestTime;
}

function compareStudentAbsentEventSummaries(
  leftSummary: StudentAbsentEventSummary,
  rightSummary: StudentAbsentEventSummary,
) {
  const leftSequence = getAbsentEventSequence(leftSummary);
  const rightSequence = getAbsentEventSequence(rightSummary);

  if (leftSequence !== null || rightSequence !== null) {
    if (leftSequence === null) return 1;
    if (rightSequence === null) return -1;
    if (leftSequence !== rightSequence) return leftSequence - rightSequence;
  }

  const timeDifference =
    getAbsentSummaryEarliestTime(leftSummary) -
    getAbsentSummaryEarliestTime(rightSummary);
  if (timeDifference !== 0) return timeDifference;

  return eventNameCollator.compare(
    leftSummary.eventName,
    rightSummary.eventName,
  );
}

function addAbsentEventSummary(
  summaries: Map<string, StudentAbsentEventSummary>,
  props: {
    key: string;
    eventName: string;
    latestScannedAt: string | null;
    eventOrder?: number | null;
    eventDate?: string | null;
    records?: AttendanceRecord[];
    remarks?: string[];
    totalAbsences?: number;
  },
) {
  const currentSummary = summaries.get(props.key);
  const nextRecords = props.records ?? [];
  const nextRemarks = props.remarks ?? [];
  const nextTotalAbsences = Math.max(
    1,
    Number(props.totalAbsences ?? nextRecords.length ?? 1),
  );
  const nextTime = props.latestScannedAt
    ? new Date(props.latestScannedAt).getTime()
    : 0;

  if (!currentSummary) {
    summaries.set(props.key, {
      key: props.key,
      eventName: props.eventName,
      latestScannedAt: props.latestScannedAt,
      eventOrder: props.eventOrder ?? null,
      eventDate: props.eventDate ?? props.latestScannedAt,
      records: nextRecords,
      remarks: nextRemarks,
      totalAbsences: nextTotalAbsences,
    });
    return;
  }

  const currentTime = currentSummary.latestScannedAt
    ? new Date(currentSummary.latestScannedAt).getTime()
    : 0;

  currentSummary.records.push(...nextRecords);
  currentSummary.remarks.push(...nextRemarks);
  currentSummary.eventOrder =
    currentSummary.eventOrder ?? props.eventOrder ?? null;
  currentSummary.eventDate =
    currentSummary.eventDate ?? props.eventDate ?? props.latestScannedAt;
  currentSummary.totalAbsences = Math.max(
    currentSummary.totalAbsences,
    nextTotalAbsences,
  );

  if (nextTime > (Number.isNaN(currentTime) ? 0 : currentTime)) {
    currentSummary.latestScannedAt =
      props.latestScannedAt ?? currentSummary.latestScannedAt;
  }
}

function getRequestableMissedEventIds(
  finalResult: AttendanceFinalResultRecord | null | undefined,
): Set<string> | null {
  if (!finalResult) return null;

  if (Array.isArray(finalResult.event_details)) {
    return new Set(
      finalResult.event_details
        .filter((event) => event.attended === false)
        .map((event) => String(event.id ?? "").trim())
        .filter(Boolean),
    );
  }

  if (Array.isArray(finalResult.missed_events)) {
    return new Set(
      finalResult.missed_events
        .map((event) => String(event.id ?? "").trim())
        .filter(Boolean),
    );
  }

  return null;
}

function getFinalResultAbsentEventSummaries(
  finalResult: AttendanceFinalResultRecord | null | undefined,
  attendance: AttendanceRecord[] = [],
  attendanceEvents: AttendanceEvent[] = [],
) {
  if (!finalResult) return null;

  const totalAbsences = Array.isArray(finalResult.event_details)
    ? finalResult.event_details.filter((event) => !event.attended).length
    : Math.max(0, Number(finalResult.total_absences || 0));
  const missedEvents = Array.isArray(finalResult.event_details)
    ? finalResult.event_details.filter((event) => !event.attended)
    : finalResult.missed_events;

  // Missing detail data is not proof that the student has no missed events.
  if (!missedEvents) return totalAbsences === 0 ? [] : null;
  if (!missedEvents.length) return [];

  const studentCollegeKey = getResolvedStudentCollegeKey(
    attendance,
    finalResult,
  );
  const studentYearLevel = getResolvedStudentYearLevel(attendance, finalResult);
  const visibleMissedEvents = missedEvents.filter(
    (event) =>
      !isStudentExemptFromEvent(
        getAttendanceEventForMissedResult(event, attendanceEvents),
        studentCollegeKey,
        studentYearLevel,
      ),
  );

  return visibleMissedEvents
    .map((event, index): StudentAbsentEventSummary => {
      const eventName = String(event.name ?? "").trim();
      const eventOrder = event.event_order ?? null;
      const eventDate = event.event_start_at ?? event.event_end_at ?? null;
      const eventId = String(event.id ?? "").trim();
      const fallbackKey =
        normalizeEventKey(eventName) || String(eventOrder ?? index + 1);

      return {
        key: eventId
          ? `final-result-missed-event:${eventId}`
          : `final-result-missed-event:${fallbackKey}`,
        eventName:
          eventName ||
          (eventOrder !== null ? `Event ${eventOrder}` : "Absent event"),
        latestScannedAt: eventDate,
        eventOrder,
        eventDate,
        records: [],
        remarks: [],
        totalAbsences: 1,
      };
    })
    .sort(compareStudentAbsentEventSummaries);
}

function getStudentAbsentEventSummaries(
  attendance: AttendanceRecord[],
  fines: FineRecord[] = [],
  attendanceEvents: AttendanceEvent[] = [],
  allAttendanceRecords: AttendanceRecord[] = [],
  authoritativeAbsenceCount: number | null = null,
  preferredCollegeKey?: string | null,
  preferredYearLevel?: string | null,
) {
  const authoritativeAbsenceTotal =
    authoritativeAbsenceCount === null
      ? null
      : Math.max(0, Number(authoritativeAbsenceCount) || 0);
  const collegeLinkedAbsentEvents = getCollegeLinkedAbsentEventSummaries(
    attendance,
    allAttendanceRecords,
    attendanceEvents,
    preferredCollegeKey,
    preferredYearLevel,
  );

  if (collegeLinkedAbsentEvents !== null) {
    const verifiedAbsenceCount =
      authoritativeAbsenceTotal ?? getTotalAbsences(attendance, fines);
    const linkedAbsenceCount = getAbsentEventsAbsenceCount(
      collegeLinkedAbsentEvents,
    );

    if (verifiedAbsenceCount <= linkedAbsenceCount) {
      return collegeLinkedAbsentEvents;
    }

    return [
      ...collegeLinkedAbsentEvents,
      {
        key: "unresolved-saved-absence-total",
        eventName: "Unresolved absence record",
        latestScannedAt: null,
        eventOrder: null,
        eventDate: null,
        records: [],
        remarks: [
          "The saved absence total includes absence(s) that are not linked to a specific event record.",
        ],
        totalAbsences: verifiedAbsenceCount - linkedAbsenceCount,
      },
    ];
  }

  const summaries = new Map<string, StudentAbsentEventSummary>();
  const eventById = getAttendanceEventById(attendanceEvents);
  const uniqueAttendance = getUniqueDisplayAttendance(attendance).filter(
    (record) =>
      !isZeroAttendanceRecord(record) && !isFinalAttendanceResultRecord(record),
  );
  const explicitAbsentRecords = uniqueAttendance.filter(
    isExplicitAbsentAttendanceRecord,
  );
  const absenceFines = fines.filter(
    (fine) =>
      !isFallbackFine(fine) &&
      !isZeroAttendanceFine(fine) &&
      getFineAbsenceCount(fine) > 0,
  );
  const usedAbsentRecordIds = new Set<string>();
  const hasLinkedFineEvent = absenceFines.some(hasFineLinkedAttendanceEvent);
  const verifiedAbsenceCount =
    authoritativeAbsenceTotal ??
    getTotalAbsences(uniqueAttendance, absenceFines);

  absenceFines.forEach((fine) => {
    const matchingRecords = explicitAbsentRecords.filter((record) =>
      isFineLinkedToAttendanceRecord(fine, record),
    );
    const remarks = getFineAbsentEventRemarks(fine);
    const fineEventId = getFineAttendanceEventId(fine);

    matchingRecords.forEach((record) => {
      usedAbsentRecordIds.add(record.id);

      const eventName = getRecordEventName(record, eventById);
      const key =
        getAttendanceEventSummaryKey(record, eventById) ||
        `absent-event-${record.id}`;

      const eventDate =
        getAttendanceEventSummaryDateValue(record, eventById) ??
        getFineAbsentEventDateValue(fine, eventById);

      addAbsentEventSummary(summaries, {
        key,
        eventName,
        latestScannedAt:
          record.scanned_at ??
          record.created_at ??
          getFineAbsentEventDateValue(fine, eventById),
        eventOrder:
          getAttendanceRecordEventOrderValue(record, eventById) ??
          getFineEventOrderValue(fine, eventById),
        eventDate,
        records: [record],
        remarks: remarks ? [remarks] : [],
        totalAbsences: 1,
      });
    });

    if (!matchingRecords.length && fineEventId) {
      const eventDate = getFineAbsentEventDateValue(fine, eventById);

      addAbsentEventSummary(summaries, {
        key: `fine-absent-event-${fineEventId}`,
        eventName: getFineAbsentEventName(fine, eventById),
        latestScannedAt: eventDate,
        eventOrder: getFineEventOrderValue(fine, eventById),
        eventDate,
        remarks: remarks ? [remarks] : [],
        totalAbsences: 1,
      });
    }
  });

  explicitAbsentRecords
    .filter((record) => !usedAbsentRecordIds.has(record.id))
    .forEach((record) => {
      const eventName = getRecordEventName(record, eventById);
      const key =
        getAttendanceEventSummaryKey(record, eventById) ||
        `absent-event-${record.id}`;

      const eventDate = getAttendanceEventSummaryDateValue(record, eventById);

      addAbsentEventSummary(summaries, {
        key,
        eventName,
        latestScannedAt: record.scanned_at ?? record.created_at ?? null,
        eventOrder: getAttendanceRecordEventOrderValue(record, eventById),
        eventDate,
        records: [record],
        totalAbsences: 1,
      });
    });

  if (!hasLinkedFineEvent) {
    getInferredMissingAttendanceSequences(
      uniqueAttendance,
      verifiedAbsenceCount,
    ).forEach((sequence) => {
      if (getAbsentSummariesAbsenceCount(summaries) >= verifiedAbsenceCount)
        return;
      if (hasAbsentSummarySequence(summaries, sequence)) return;

      addAbsentEventSummary(summaries, {
        key: `inferred-absent-event-${sequence}`,
        eventName: `Event ${sequence}`,
        latestScannedAt: null,
        eventOrder: sequence,
        remarks: ["No attendance record found for this event sequence."],
        totalAbsences: 1,
      });
    });

    const unresolvedAbsenceCount =
      verifiedAbsenceCount - getAbsentSummariesAbsenceCount(summaries);

    if (unresolvedAbsenceCount > 0) {
      const representativeFine = absenceFines[0];
      const remarks = representativeFine
        ? getFineAbsentEventRemarks(representativeFine)
        : "";

      const eventDate = representativeFine
        ? getFineAbsentEventDateValue(representativeFine, eventById)
        : null;

      addAbsentEventSummary(summaries, {
        key: `unresolved-absent-event-${representativeFine?.id ?? "attendance-record"}`,
        eventName: representativeFine
          ? getFineAbsentEventName(representativeFine, eventById)
          : "Absence record",
        latestScannedAt: eventDate,
        eventOrder: representativeFine
          ? getFineEventOrderValue(representativeFine, eventById)
          : null,
        eventDate,
        remarks: remarks ? [remarks] : [],
        totalAbsences: unresolvedAbsenceCount,
      });
    }
  }

  return Array.from(summaries.values())
    .map((summary) => ({
      ...summary,
      remarks: Array.from(new Set(summary.remarks)),
      records: [...summary.records].sort(
        compareAttendanceRecordsByBackendEventOrder,
      ),
    }))
    .sort(compareStudentAbsentEventSummaries);
}
function getFallbackAbsenceCount(
  attendance: AttendanceRecord[],
  allAttendanceRecords: AttendanceRecord[] = [],
  attendanceEvents: AttendanceEvent[] = [],
  preferredCollegeKey?: string | null,
  preferredYearLevel?: string | null,
) {
  const collegeLinkedAbsentEvents = getCollegeLinkedAbsentEventSummaries(
    attendance,
    allAttendanceRecords,
    attendanceEvents,
    preferredCollegeKey,
    preferredYearLevel,
  );

  if (collegeLinkedAbsentEvents !== null)
    return getAbsentEventsAbsenceCount(collegeLinkedAbsentEvents);

  if (attendance.some(isZeroAttendanceRecord))
    return getTotalAbsences(attendance);

  const explicitAbsenceCounts = getUniqueDisplayAttendance(attendance)
    .filter(
      (record) =>
        !isFinalAttendanceResultRecord(record) &&
        isExplicitAbsentAttendanceRecord(record),
    )
    .map(getRecordAbsenceCount);

  if (!explicitAbsenceCounts.length) return 0;

  return Math.max(0, ...explicitAbsenceCounts);
}

function getVerifiedTotalAbsences(props: {
  attendance: AttendanceRecord[];
  fines: FineRecord[];
  absentEvents: StudentAbsentEventSummary[];
  hasCollegeAttendanceScope?: boolean;
}) {
  const recordedAbsenceCount = getTotalAbsences(props.attendance, props.fines);

  if (hasZeroAttendanceResult(props.attendance, props.fines)) {
    return Math.max(
      recordedAbsenceCount,
      getAbsentEventsAbsenceCount(props.absentEvents),
    );
  }

  const summarizedAbsenceCount = props.absentEvents.reduce(
    (total, eventSummary) => total + getAbsentSummaryAbsenceCount(eventSummary),
    0,
  );

  if (props.hasCollegeAttendanceScope) {
    return Math.max(recordedAbsenceCount, summarizedAbsenceCount);
  }

  if (!props.absentEvents.length) return recordedAbsenceCount;

  return Math.max(recordedAbsenceCount, summarizedAbsenceCount);
}

function getAbsentEventKeySet(absentEvents: StudentAbsentEventSummary[]) {
  return new Set(absentEvents.map((eventSummary) => eventSummary.key));
}

function getAbsentAttendanceRecordIdSet(
  absentEvents: StudentAbsentEventSummary[],
) {
  return new Set(
    absentEvents
      .flatMap((eventSummary) =>
        eventSummary.records.map(getAttendanceRecordId),
      )
      .filter(Boolean),
  );
}

function shouldDisplayFine(
  fine: FineRecord,
  absentEvents: StudentAbsentEventSummary[],
  hasZeroAttendance: boolean,
  collegeAttendanceScope?: CollegeLinkedAttendanceScope,
) {
  if (hasZeroAttendance || isZeroAttendanceFine(fine)) return true;
  if (isFallbackFine(fine)) return absentEvents.length > 0;
  if (getFineAbsenceCount(fine) <= 0) return false;

  const absentEventKeys = getAbsentEventKeySet(absentEvents);
  const absentRecordIds = getAbsentAttendanceRecordIdSet(absentEvents);
  const fineAttendanceEventId = getFineAttendanceEventId(fine);
  const fineAttendanceRecordId = getFineAttendanceRecordId(fine);

  if (fineAttendanceEventId) {
    return absentEventKeys.has(`event-id:${fineAttendanceEventId}`);
  }

  if (fineAttendanceRecordId) {
    if (absentRecordIds.has(fineAttendanceRecordId)) return true;

    return Boolean(
      collegeAttendanceScope?.hasScope &&
      collegeAttendanceScope.recordIds.has(fineAttendanceRecordId) &&
      absentEvents.length > 0,
    );
  }

  if (collegeAttendanceScope?.hasScope && absentEvents.length > 0) return true;

  return getFineAbsenceCount(fine) > 0;
}

function getDisplayedFineAbsenceCount(
  fine: FineRecord,
  totalAbsences: number,
  hasZeroAttendance: boolean,
) {
  const fineAbsenceCount = getFineAbsenceCount(fine);

  if (hasZeroAttendance || isZeroAttendanceFine(fine) || isFallbackFine(fine))
    return fineAbsenceCount;
  if (totalAbsences > 0)
    return Math.min(Math.max(1, fineAbsenceCount), totalAbsences);

  return fineAbsenceCount;
}

function getAbsentEventsAbsenceCount(
  absentEvents: StudentAbsentEventSummary[],
) {
  return absentEvents.reduce((total, eventSummary) => {
    return total + getAbsentSummaryAbsenceCount(eventSummary);
  }, 0);
}

function getFirstAbsentEventDateValue(
  absentEvents: StudentAbsentEventSummary[],
) {
  return (
    absentEvents.find((eventSummary) => eventSummary.latestScannedAt)
      ?.latestScannedAt ?? null
  );
}

function buildDisplayedAbsentEventFallbackFine(props: {
  baseFine: FineRecord | null;
  studentId: string;
  attendance: AttendanceRecord[];
  absentEvents: StudentAbsentEventSummary[];
}) {
  const absenceCount = Math.max(
    1,
    getAbsentEventsAbsenceCount(props.absentEvents),
  );
  const baseFine =
    props.baseFine ??
    buildFallbackFine(props.studentId, props.attendance, absenceCount, null);
  const displayDate =
    getFirstAbsentEventDateValue(props.absentEvents) ??
    baseFine.created_at ??
    new Date().toISOString();
  const studentAttendanceRecord = props.attendance.find((record) => {
    return (
      normalizeDisplayValue(record.student_id) ===
      normalizeDisplayValue(props.studentId)
    );
  });
  const eventKey =
    normalizeEventKey(
      props.absentEvents.map((eventSummary) => eventSummary.key).join(" "),
    ) || "absent";

  return {
    ...baseFine,
    id: `${baseFine.id}-display-${eventKey}`,
    attendance_record_id: studentAttendanceRecord?.id ?? null,
    attendance_event_id: studentAttendanceRecord?.event_id ?? null,
    student_id: props.studentId || baseFine.student_id,
    name:
      baseFine.name ||
      studentAttendanceRecord?.name ||
      props.studentId ||
      "Student record pending",
    no_of_absences: absenceCount,
    created_at: String(displayDate),
    updated_at: String(baseFine.updated_at ?? displayDate),
  } satisfies FineRecord;
}

function isFallbackFine(fine: FineRecord) {
  return fine.id.startsWith("fallback-fine-");
}

function normalizeFineDisplayValue(value: unknown) {
  return normalizeDisplayValue(value);
}

function getFineDisplayKey(fine: FineRecord) {
  return [
    normalizeFineDisplayValue(fine.student_id),
    normalizeFineDisplayValue(fine.attendance_event_id),
    normalizeFineDisplayValue(fine.attendance_record_id),
    getFineAbsenceCount(fine),
    normalizeFineDisplayValue(fine.prescribed_penalty),
    normalizeFineDisplayValue(fine.created_at),
  ].join("::");
}

function getUniqueDisplayFines(fines: FineRecord[]) {
  const uniqueFines = new Map<string, FineRecord>();

  fines.forEach((fine) => {
    const key = getFineDisplayKey(fine);

    if (!uniqueFines.has(key)) {
      uniqueFines.set(key, fine);
    }
  });

  return Array.from(uniqueFines.values());
}

function getFineTimestamp(fine: FineRecord) {
  const value = fine.created_at ?? fine.updated_at;
  const time = value ? new Date(value).getTime() : 0;

  return Number.isNaN(time) ? 0 : time;
}

function getFineLinkedAttendanceRecord(
  fine: FineRecord,
  attendanceRecordById?: Map<string, AttendanceRecord>,
) {
  const attendanceRecordId = getFineAttendanceRecordId(fine);

  return attendanceRecordId
    ? (attendanceRecordById?.get(attendanceRecordId) ?? null)
    : null;
}

function getFineBackendEventOrder(
  fine: FineRecord,
  eventById?: Map<string, AttendanceEvent>,
  attendanceRecordById?: Map<string, AttendanceRecord>,
) {
  return (
    getFineEventOrderValue(fine, eventById) ??
    (getFineLinkedAttendanceRecord(fine, attendanceRecordById)
      ? getAttendanceRecordEventOrderValue(
          getFineLinkedAttendanceRecord(fine, attendanceRecordById)!,
          eventById,
        )
      : null)
  );
}

function getFineBackendEventTime(
  fine: FineRecord,
  eventById?: Map<string, AttendanceEvent>,
  attendanceRecordById?: Map<string, AttendanceRecord>,
) {
  const linkedRecord = getFineLinkedAttendanceRecord(
    fine,
    attendanceRecordById,
  );
  const value =
    getFineAbsentEventDateValue(fine, eventById) ??
    (linkedRecord
      ? getAttendanceEventSummaryDateValue(linkedRecord, eventById)
      : null) ??
    fine.created_at ??
    fine.updated_at ??
    null;

  return getBackendEventSortTime(value);
}

function compareFineRecordsByBackendEventOrder(
  leftFine: FineRecord,
  rightFine: FineRecord,
  eventById?: Map<string, AttendanceEvent>,
  attendanceRecordById?: Map<string, AttendanceRecord>,
) {
  const leftOrder =
    getFineBackendEventOrder(leftFine, eventById, attendanceRecordById) ??
    Number.MAX_SAFE_INTEGER;
  const rightOrder =
    getFineBackendEventOrder(rightFine, eventById, attendanceRecordById) ??
    Number.MAX_SAFE_INTEGER;
  const orderDifference = leftOrder - rightOrder;

  if (orderDifference !== 0) return orderDifference;

  const timeDifference =
    getFineBackendEventTime(leftFine, eventById, attendanceRecordById) -
    getFineBackendEventTime(rightFine, eventById, attendanceRecordById);
  if (timeDifference !== 0) return timeDifference;

  return eventNameCollator.compare(
    getFineAbsentEventName(leftFine, eventById),
    getFineAbsentEventName(rightFine, eventById),
  );
}

function getStudentMergedFineKey(fine: FineRecord) {
  if (isFallbackFine(fine)) return `fallback:${fine.id}`;

  const cleanStudentId = normalizeFineDisplayValue(fine.student_id);

  return cleanStudentId || getFineDisplayKey(fine);
}

function getMergedFineIds(fines: FineRecord[]) {
  return Array.from(new Set(fines.map((fine) => fine.id).filter(Boolean)));
}

function mergeStudentFineRecords(fines: FineRecord[]): DisplayFineRecord[] {
  const fineGroups = new Map<string, FineRecord[]>();

  fines.forEach((fine) => {
    const key = getStudentMergedFineKey(fine);
    const currentGroup = fineGroups.get(key) ?? [];

    currentGroup.push(fine);
    fineGroups.set(key, currentGroup);
  });

  return Array.from(fineGroups.values()).map((group) => {
    if (group.length === 1) {
      return {
        ...group[0],
        merged_fine_ids: getMergedFineIds(group),
        merged_record_count: 1,
      };
    }

    const sortedGroup = [...group].sort((leftFine, rightFine) => {
      const absenceDifference =
        getFineAbsenceCount(rightFine) - getFineAbsenceCount(leftFine);

      if (absenceDifference !== 0) return absenceDifference;

      return getFineTimestamp(rightFine) - getFineTimestamp(leftFine);
    });
    const baseFine = sortedGroup[0];
    const mergedAbsenceCount = group.reduce((highestCount, fine) => {
      return Math.max(highestCount, getFineAbsenceCount(fine));
    }, 0);

    return {
      ...baseFine,
      no_of_absences: mergedAbsenceCount,
      merged_fine_ids: getMergedFineIds(group),
      merged_record_count: group.length,
    };
  });
}

async function resolveFallbackPenalty(noOfAbsences: number) {
  try {
    return await matchPenalty(noOfAbsences);
  } catch {
    return null;
  }
}

function buildFallbackFine(
  studentId: string,
  attendance: AttendanceRecord[],
  noOfAbsences: number,
  penalty: PenaltyRecord | null,
): FineRecord {
  const latestAttendance = [...attendance].sort((leftRecord, rightRecord) => {
    return getRecordTimestamp(rightRecord) - getRecordTimestamp(leftRecord);
  })[0];
  const now = new Date().toISOString();

  return {
    id: `fallback-fine-${studentId}-${noOfAbsences}`,
    school_year_id: latestAttendance?.school_year_id ?? null,
    attendance_record_id: latestAttendance?.id ?? null,
    penalty_id: penalty?.id ?? null,
    student_id: latestAttendance?.student_id ?? studentId,
    name: latestAttendance?.name ?? "Student record pending",
    no_of_absences: noOfAbsences,
    prescribed_penalty:
      penalty?.prescribed_penalty ?? "No prescribed penalty configured.",
    attendance_event_id: latestAttendance?.event_id ?? null,
    attendance_remarks: latestAttendance?.remarks ?? null,
    created_at: String(latestAttendance?.created_at ?? now),
    updated_at: String(
      latestAttendance?.updated_at ?? latestAttendance?.created_at ?? now,
    ),
  };
}

function normalizeManualAttendanceFineForDisplay(
  fine: unknown,
  attendanceRecord: AttendanceRecord,
): FineRecord | null {
  const fineRecord = fine as Partial<FineRecord> | null | undefined;

  if (!fineRecord?.id) return null;

  const createdAt = String(
    fineRecord.created_at ??
      attendanceRecord.created_at ??
      new Date().toISOString(),
  );
  const updatedAt = String(
    fineRecord.updated_at ?? attendanceRecord.updated_at ?? createdAt,
  );
  return {
    id: String(fineRecord.id),
    school_year_id:
      fineRecord.school_year_id ?? attendanceRecord.school_year_id ?? null,
    attendance_record_id:
      fineRecord.attendance_record_id ?? attendanceRecord.id,
    penalty_id: fineRecord.penalty_id ?? null,
    student_id: fineRecord.student_id ?? attendanceRecord.student_id,
    name: fineRecord.name ?? attendanceRecord.name,
    no_of_absences: Number(
      fineRecord.no_of_absences ?? attendanceRecord.no_of_absences ?? 0,
    ),
    prescribed_penalty:
      fineRecord.prescribed_penalty ?? "No prescribed penalty configured.",
    attendance_event_id:
      fineRecord.attendance_event_id ?? attendanceRecord.event_id ?? null,
    attendance_remarks:
      fineRecord.attendance_remarks ?? attendanceRecord.remarks ?? null,
    created_at: createdAt,
    updated_at: updatedAt,
  };
}

function getResultClassification(props: {
  lookup: LookupState | null;
  finalResult: AttendanceFinalResultRecord | null;
  displayedFines: FineRecord[];
  totalAbsences: number;
  attendedEvents: StudentAttendedEventSummary[];
}) {
  if (!props.lookup) return "Search result";

  const hasZeroAttendanceRecord =
    props.lookup.attendance.some(isZeroAttendanceRecord) ||
    props.displayedFines.some(isZeroAttendanceFine);

  if (hasZeroAttendanceRecord) return "Zero attendance";
  if (props.totalAbsences > 0) return "With absences";

  const final = props.finalResult;
  const details = final?.event_details;
  const hasDetails = Array.isArray(details);
  const expected = hasDetails ? details.length : Number(final?.expected_events ?? 0);
  const attended = hasDetails ? details.filter((event) => event.attended).length : Number(final?.attended_events ?? 0);
  if (final && expected > 0 && props.attendedEvents.length >= expected && attended >= expected && props.totalAbsences === 0 && (hasDetails || Number(final.total_absences) === 0)) return "Perfect attendance";
  if (props.displayedFines.length > 0) return "With absences";
  if (props.attendedEvents.length > 0) return !final && props.lookup.masterlist?.active && props.lookup.masterlist.onMasterlist === false ? "Not on masterlist" : "Pending final result";
  return "No attendance record";
}

function pendingAttendanceMessage(classification: string) {
  if (classification === "Not on masterlist") return "This Student ID is not on the masterlist for this semester, so no final attendance result exists yet. If you scanned with a wrong Student ID, your attendance is moved to your real Student ID when your name matches the masterlist. Search your real Student ID or ask your SSG/college officer to correct it.";
  if (classification === "Pending final result") return "No final attendance result has been calculated for this Student ID yet. The events shown are scans recorded under this ID only.";
  return "";
}

function getClassificationStyle(classification: string) {
  if (classification === "Perfect attendance")
    return "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/35 dark:text-emerald-300";
  if (classification === "Zero attendance")
    return "border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/35 dark:text-red-300";
  if (["With absences", "Not on masterlist", "Pending final result"].includes(classification))
    return "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/35 dark:text-amber-200";
  return "border-slate-200 bg-slate-50 text-slate-700";
}

function StudentAttendedEventsDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  studentId: string;
  studentName: string;
  events: StudentAttendedEventSummary[];
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        onCloseAutoFocus={(event) => event.preventDefault()}
        className={`${landingDialogContentClassName} sm:max-w-4xl`}
      >
        <DialogHeader className={landingDialogHeaderClassName}>
          <DialogTitle>
            Events attended by {props.studentName || props.studentId}
          </DialogTitle>
          <DialogDescription>
            Review the attendance events recorded for this student.
          </DialogDescription>
        </DialogHeader>

        {props.events.length ? (
          <div className="space-y-3">
            {props.events.map((eventSummary, index) => (
              <article
                key={eventSummary.key}
                className="rounded-2xl border bg-background p-4"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex gap-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-full border bg-card text-sm font-black">
                      {index + 1}
                    </span>
                    <div>
                      <p className="wrap-break-word font-black">{eventSummary.eventName}</p>
                      <p className="mt-1 text-sm text-muted-foreground">
                        Latest {formatDate(eventSummary.latestScannedAt)} •{" "}
                        {eventSummary.records.length} record/s
                      </p>
                    </div>
                  </div>
                </div>

                <div className="mt-3 space-y-2">
                  {eventSummary.records.map((record) => (
                    <div
                      key={record.id}
                      className="rounded-xl border bg-card px-3 py-2 text-sm"
                    >
                      <p className="font-semibold">
                        {formatDate(record.scanned_at ?? record.created_at)}
                      </p>
                      <p className="mt-1 whitespace-pre-wrap wrap-break-word text-muted-foreground">
                        {record.remarks || "No remarks"}
                      </p>
                    </div>
                  ))}
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="rounded-2xl border border-dashed bg-background p-6 text-center text-sm font-semibold text-muted-foreground">
            No attended events found for this student.
          </div>
        )}

        <DialogFooter className={landingDialogFooterClassName}>
          <Button
            type="button"
            variant="outline"
            onClick={() => props.onOpenChange(false)}
            className="min-h-11 w-full rounded-xl font-black sm:w-auto sm:min-w-28"
          >
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RequiredEventsDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  studentId: string;
  studentName: string;
  events: RequiredAttendanceEventSummary[];
  absentEvents: StudentAbsentEventSummary[];
  requiredEventCount: number;
  classification: string;
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        onCloseAutoFocus={(event) => event.preventDefault()}
        className={`${landingDialogContentClassName} sm:max-w-4xl`}
      >
        <DialogHeader className={landingDialogHeaderClassName}>
          <DialogTitle>
            Required events for {props.studentName || props.studentId}
          </DialogTitle>
          <DialogDescription>
            Review the events required for perfect attendance.
          </DialogDescription>
        </DialogHeader>

        {pendingAttendanceMessage(props.classification) ? (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/35 dark:text-amber-200">{pendingAttendanceMessage(props.classification)}</div>
        ) : props.absentEvents.length ? (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-900 dark:border-amber-800 dark:bg-amber-950/35 dark:text-amber-200">
            <p className="font-black">
              You have missed perfect attendance by missing these events:
            </p>
            <div className="mt-3 space-y-2">
              {props.absentEvents.map((eventSummary) => (
                <div
                  key={eventSummary.key}
                  className="min-w-0 rounded-xl border border-amber-200/80 bg-background/70 px-3 py-2 dark:border-amber-900/50"
                >
                  <p className="wrap-break-word text-sm font-bold">
                    {eventSummary.eventName}
                  </p>
                  <p className="mt-1 text-xs font-semibold opacity-80">
                    {formatDate(
                      eventSummary.eventDate ?? eventSummary.latestScannedAt,
                    )}
                  </p>
                </div>
              ))}
            </div>
          </div>
        ) : props.classification === "Perfect attendance" ? (
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300">
            You have perfect attendance — you attended all{" "}
            {props.requiredEventCount} required event
            {props.requiredEventCount === 1 ? "" : "s"}.
          </div>
        ) : null}

        {props.events.length ? (
          <div className="space-y-3">
            {props.events.map((eventSummary, index) => (
              <article
                key={eventSummary.key}
                className="min-w-0 rounded-2xl border bg-background p-4"
              >
                <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex min-w-0 gap-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-full border bg-card text-sm font-black">
                      {index + 1}
                    </span>
                    <div className="min-w-0">
                      <p className="wrap-break-word font-black">
                        {eventSummary.eventName}
                      </p>
                      <p className="mt-1 text-sm text-muted-foreground">
                        {formatDate(eventSummary.eventDate)}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`inline-flex w-fit shrink-0 rounded-full border px-3 py-1 text-xs font-black ${
                      eventSummary.attended
                        ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300"
                        : "border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300"
                    }`}
                  >
                    {eventSummary.attended ? "Attended" : "Missed"}
                  </span>
                </div>
              </article>
            ))}
          </div>
        ) : null}

        <DialogFooter className={landingDialogFooterClassName}>
          <Button
            type="button"
            variant="outline"
            onClick={() => props.onOpenChange(false)}
            className="min-h-11 w-full rounded-xl font-black sm:w-auto sm:min-w-28"
          >
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SchoolYearBadge(props: { label: string; className?: string }) {
  return (
    <span
      className={`inline-flex min-h-11 max-w-full items-center justify-center whitespace-normal wrap-break-word rounded-2xl border bg-background px-4 text-center text-sm font-black ${props.className ?? ""}`}
    >
      {props.label}
    </span>
  );
}

function ZeroAttendanceRegistrationDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  form: ZeroAttendanceFormState;
  schoolYears: SchoolYearRecord[];
  error: string;
  isSaving: boolean;
  onFieldChange: (field: keyof ZeroAttendanceFormState, value: string) => void;
  onRequestReview: () => void;
  onSubmit: () => void;
}) {
  const [confirmationOpen, setConfirmationOpen] = useState(false);
  const programOptions = getStudentProgramOptions(props.form.college);
  const schoolYearLabel =
    getSchoolYearLabel(props.schoolYears, props.form.schoolYearId) ||
    "Current school year";

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open && confirmationOpen) return;
        props.onOpenChange(open);
      }}
    >
      <DialogContent
        onCloseAutoFocus={(event) => event.preventDefault()}
        className={`${landingDialogContentClassName} sm:max-w-3xl`}
      >
        <DialogHeader className={landingDialogHeaderClassName}>
          <DialogTitle>Student ID not found</DialogTitle>
          <DialogDescription>
            Choose how to continue when this Student ID has no recorded attendance.
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(event) => {
            event.preventDefault();
            setConfirmationOpen(true);
          }}
          className="w-full min-w-0 space-y-5"
        >
          <div className="space-y-3 rounded-3xl border border-amber-200 bg-amber-50 p-5 text-sm font-semibold leading-6 text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/35 dark:text-amber-200">
            <p>
              This Student ID has no saved attendance or fine record. If you attended one or more events, use{" "}
              <strong>Request Event Review</strong>{" "}
              and provide public-access links for every event you claim: either a screenshot of your conversation with the College Representative or a signed letter/note plus a photo of the College Representative holding it. The date and time must be visible in the evidence image(s).
            </p>
            <p>
              SSG officers will review the evidence before attendance is added. Keep checking your status by entering your Student ID every now and then.
            </p>
            <p>
              Choose <strong>I did not attend any of these events</strong> if you did not participate in any event. Your declaration will be sent to SSG officers for review.
            </p>
          </div>

          {props.error ? (
            <div className="min-w-0 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700 wrap-anywhere dark:border-red-900/60 dark:bg-red-950/35 dark:text-red-300">
              {props.error}
            </div>
          ) : null}

          <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="space-y-2 text-sm font-bold">
              <span>Student ID</span>
              <Input
                value={props.form.studentId}
                onChange={(event) =>
                  props.onFieldChange("studentId", event.target.value)
                }
                placeholder="Student ID"
                required
                className={textInputClassName}
              />
            </label>
            <label className="space-y-2 text-sm font-bold">
              <span>Name</span>
              <Input
                value={props.form.name}
                onChange={(event) =>
                  props.onFieldChange("name", event.target.value)
                }
                placeholder="Full name"
                required
                className={textInputClassName}
              />
            </label>
            <div className="min-w-0 space-y-2 text-sm font-bold">
              <span>School Year / Semester</span>
              <SchoolYearBadge
                label={schoolYearLabel}
                className="w-full justify-center"
              />
            </div>
            <div className="min-w-0 space-y-2 text-sm font-bold">
              <span>Year Level</span>
              <Select
                value={props.form.yearLevel}
                onValueChange={(value) =>
                  props.onFieldChange("yearLevel", value)
                }
              >
                <SelectTrigger className={selectTriggerClassName}>
                  <SelectValue
                    placeholder="Select year level"
                    className="truncate max-lg:overflow-visible max-lg:whitespace-normal max-lg:text-clip max-lg:wrap-anywhere"
                  />
                </SelectTrigger>
                <SelectContent className="max-h-72 max-w-[calc(100vw-2rem)] sm:max-w-80">
                  {renderCurrentStudentSelectOption(
                    QR_CODE_YEAR_LEVEL_OPTIONS,
                    props.form.yearLevel,
                  )}
                  {QR_CODE_YEAR_LEVEL_OPTIONS.map((yearLevel) => (
                    <SelectItem
                      key={yearLevel}
                      value={yearLevel}
                      className="max-w-full whitespace-normal wrap-anywhere"
                    >
                      {yearLevel}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                value={props.form.yearLevel}
                onChange={(event) =>
                  props.onFieldChange("yearLevel", event.target.value)
                }
                placeholder="Type custom year level if not listed"
                className={customSelectInputClassName}
              />
            </div>
            <div className="min-w-0 space-y-2 text-sm font-bold">
              <span>College</span>
              <Select
                value={props.form.college}
                onValueChange={(value) => props.onFieldChange("college", value)}
              >
                <SelectTrigger className={selectTriggerClassName}>
                  <SelectValue
                    placeholder="Select college"
                    className="truncate max-lg:overflow-visible max-lg:whitespace-normal max-lg:text-clip max-lg:wrap-anywhere"
                  />
                </SelectTrigger>
                <SelectContent className="max-h-72 max-w-[calc(100vw-2rem)] sm:max-w-80">
                  {renderCurrentStudentSelectOption(
                    QR_CODE_COLLEGE_OPTIONS,
                    props.form.college,
                  )}
                  {QR_CODE_COLLEGE_OPTIONS.map((college) => (
                    <SelectItem
                      key={college}
                      value={college}
                      className="max-w-full whitespace-normal wrap-anywhere"
                    >
                      {college}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                value={props.form.college}
                onChange={(event) =>
                  props.onFieldChange("college", event.target.value)
                }
                placeholder="Type custom college if not listed"
                className={customSelectInputClassName}
              />
            </div>
            <div className="min-w-0 space-y-2 text-sm font-bold">
              <span>Program</span>
              <Select
                value={props.form.program}
                onValueChange={(value) => props.onFieldChange("program", value)}
                disabled={!props.form.college}
              >
                <SelectTrigger className={selectTriggerClassName}>
                  <SelectValue
                    placeholder={
                      props.form.college
                        ? "Select program"
                        : "Select college first"
                    }
                    className="truncate max-lg:overflow-visible max-lg:whitespace-normal max-lg:text-clip max-lg:wrap-anywhere"
                  />
                </SelectTrigger>
                <SelectContent className="max-h-72 max-w-[calc(100vw-2rem)] sm:max-w-80">
                  {renderCurrentStudentSelectOption(
                    programOptions,
                    props.form.program,
                  )}
                  {programOptions.map((program) => (
                    <SelectItem
                      key={program}
                      value={program}
                      className="max-w-full whitespace-normal wrap-anywhere"
                    >
                      {program}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                value={props.form.program}
                onChange={(event) =>
                  props.onFieldChange("program", event.target.value)
                }
                placeholder={
                  props.form.college
                    ? "Type custom program if not listed"
                    : "Select college before typing program"
                }
                disabled={!props.form.college}
                className={customSelectInputClassName}
              />
            </div>
            <div className="min-w-0 space-y-2 text-sm font-bold">
              <span>Institution</span>
              <Select
                value={props.form.institution}
                onValueChange={(value) =>
                  props.onFieldChange("institution", value)
                }
              >
                <SelectTrigger className={selectTriggerClassName}>
                  <SelectValue
                    placeholder="Select institution"
                    className="truncate max-lg:overflow-visible max-lg:whitespace-normal max-lg:text-clip max-lg:wrap-anywhere"
                  />
                </SelectTrigger>
                <SelectContent className="max-h-72 max-w-[calc(100vw-2rem)] sm:max-w-80">
                  {renderCurrentStudentSelectOption(
                    QR_CODE_INSTITUTION_OPTIONS,
                    props.form.institution,
                  )}
                  {QR_CODE_INSTITUTION_OPTIONS.map((institution) => (
                    <SelectItem
                      key={institution}
                      value={institution}
                      className="max-w-full whitespace-normal wrap-anywhere"
                    >
                      {institution}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                value={props.form.institution}
                onChange={(event) =>
                  props.onFieldChange("institution", event.target.value)
                }
                placeholder="Type custom institution if not listed"
                className={customSelectInputClassName}
              />
            </div>
          </div>

          <DialogFooter className={landingDialogFooterClassName}>
            <Button
              type="button"
              variant="outline"
              disabled={props.isSaving}
              onClick={() => props.onOpenChange(false)}
              className="min-h-12 rounded-2xl px-6 py-3 text-sm font-black"
            >
              Close
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={props.isSaving}
              onClick={props.onRequestReview}
              className="min-h-12 rounded-2xl px-6 py-3 text-sm font-black"
            >
              Request Event Review
            </Button>
            <Button
              type="submit"
              disabled={props.isSaving}
              className="min-h-12 rounded-2xl px-6 py-3 text-sm font-black"
            >
              {props.isSaving ? "Submitting..." : isAuthenticated() ? "Save Zero Attendance" : "Request No-Participation Review"}
            </Button>
          </DialogFooter>
        </form>

        <AlertDialog
          open={confirmationOpen}
          onOpenChange={(open) => {
            if (!props.isSaving) setConfirmationOpen(open);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Confirm you did not participate?</AlertDialogTitle>
              <AlertDialogDescription>
                You are about to record <strong>{props.form.studentId.trim()}</strong>{" "}
                as having attended <strong>zero events</strong> for {schoolYearLabel}.
                Only continue if you are certain the attendee did not attend any
                event. If they attended at least one event, go back and use{" "}
                <strong>Request Event Review</strong>{" "}
                instead.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={props.isSaving}>
                Close
              </AlertDialogCancel>
              <AlertDialogAction
                disabled={props.isSaving}
                onClick={() => props.onSubmit()}
                className="bg-destructive text-destructive-foreground hover:opacity-90"
              >
                {props.isSaving ? "Submitting..." : "Submit Declaration"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}


function detailsCorrectionValueChanged(currentValue: unknown, requestedValue: unknown) {
  return normalizeDisplayValue(currentValue) !== normalizeDisplayValue(requestedValue);
}

function DetailsCorrectionDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  form: DetailsCorrectionFormState;
  error: string;
  isSaving: boolean;
  onFieldChange: (
    field: "yearLevel" | "college" | "program" | "note",
    value: string,
  ) => void;
  onSubmit: (event: SyntheticEvent<HTMLFormElement>) => void;
}) {
  const programOptions = getStudentProgramOptions(props.form.college);
  const yearLevelChanged = detailsCorrectionValueChanged(
    props.form.currentYearLevel,
    props.form.yearLevel,
  );
  const collegeChanged = detailsCorrectionValueChanged(
    props.form.currentCollege,
    props.form.college,
  );
  const programChanged = detailsCorrectionValueChanged(
    props.form.currentProgram,
    props.form.program,
  );
  const hasChanges = yearLevelChanged || collegeChanged || programChanged;
  const canSubmit = hasChanges;
  const changedFieldClassName =
    "min-w-0 rounded-2xl border border-amber-300 bg-amber-50/60 p-3 dark:border-amber-800/60 dark:bg-amber-950/35";
  const unchangedFieldClassName = "min-w-0 rounded-2xl border bg-background p-3";

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        onCloseAutoFocus={(event) => event.preventDefault()}
        className={`${landingDialogContentClassName} sm:max-w-3xl`}
      >
        <DialogHeader className={landingDialogHeaderClassName}>
          <DialogTitle>Details Correction</DialogTitle>
          <DialogDescription>
            Request corrections to your Year Level, College, or Program.
            Student ID and name cannot be changed here.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={props.onSubmit} className="w-full min-w-0 space-y-5">
          <div className="min-w-0 rounded-3xl border border-blue-200 bg-blue-50 p-5 text-sm font-semibold leading-6 text-blue-800 wrap-anywhere">
            Student ID: <strong>{props.form.studentId || "—"}</strong>. Officers will
            review the requested corrections before applying them.
          </div>

          {props.error ? (
            <div className="min-w-0 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700 wrap-anywhere dark:border-red-900/60 dark:bg-red-950/35 dark:text-red-300">
              {props.error}
            </div>
          ) : null}

          <section className="min-w-0 space-y-3 rounded-3xl border bg-muted/30 p-4">
            <div>
              <h3 className="text-sm font-black uppercase tracking-wide">
                Current details
              </h3>
              <p className="mt-1 text-xs text-muted-foreground">
                These are the details currently found for this Student ID.
              </p>
            </div>
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
              {[
                ...(isAuthenticated() ? [["Name", props.form.currentName]] : []),
                ["Year Level", props.form.currentYearLevel],
                ["College", props.form.currentCollege],
                ["Program", props.form.currentProgram],
              ].map(([label, value]) => (
                <div key={label} className="min-w-0 rounded-2xl border bg-background p-3">
                  <p className="text-xs font-bold uppercase text-muted-foreground">
                    {label}
                  </p>
                  <p className="mt-1 font-semibold wrap-anywhere">{value || "—"}</p>
                </div>
              ))}
            </div>
          </section>

          <section className="min-w-0 space-y-4">
            <h3 className="text-sm font-black uppercase tracking-wide">
              Correct details
            </h3>
            <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
              <div className={yearLevelChanged ? changedFieldClassName : unchangedFieldClassName}>
                <span className="flex items-center justify-between gap-2 text-sm font-bold">
                  <span>Year Level</span>
                  {yearLevelChanged ? (
                    <span className="text-xs font-black uppercase text-amber-700 dark:text-amber-300">
                      Changed
                    </span>
                  ) : null}
                </span>
                <Select
                  value={props.form.yearLevel}
                  onValueChange={(value) => props.onFieldChange("yearLevel", value)}
                >
                  <SelectTrigger className={`${selectTriggerClassName} mt-2`}>
                    <SelectValue placeholder="Select year level" className="truncate max-lg:overflow-visible max-lg:whitespace-normal max-lg:text-clip max-lg:wrap-anywhere" />
                  </SelectTrigger>
                  <SelectContent className="max-h-72 max-w-[calc(100vw-2rem)] sm:max-w-80">
                    {renderCurrentStudentSelectOption(
                      QR_CODE_YEAR_LEVEL_OPTIONS,
                      props.form.yearLevel,
                    )}
                    {QR_CODE_YEAR_LEVEL_OPTIONS.map((yearLevel) => (
                      <SelectItem key={yearLevel} value={yearLevel}>
                        {yearLevel}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  value={props.form.yearLevel}
                  onChange={(event) =>
                    props.onFieldChange("yearLevel", event.target.value)
                  }
                  placeholder="Type custom year level if not listed"
                  className={customSelectInputClassName}
                />
              </div>

              <div className={collegeChanged ? changedFieldClassName : unchangedFieldClassName}>
                <span className="flex items-center justify-between gap-2 text-sm font-bold">
                  <span>College</span>
                  {collegeChanged ? (
                    <span className="text-xs font-black uppercase text-amber-700 dark:text-amber-300">
                      Changed
                    </span>
                  ) : null}
                </span>
                <Select
                  value={props.form.college}
                  onValueChange={(value) => props.onFieldChange("college", value)}
                >
                  <SelectTrigger className={`${selectTriggerClassName} mt-2`}>
                    <SelectValue placeholder="Select college" className="truncate max-lg:overflow-visible max-lg:whitespace-normal max-lg:text-clip max-lg:wrap-anywhere" />
                  </SelectTrigger>
                  <SelectContent className="max-h-72 max-w-[calc(100vw-2rem)] sm:max-w-80">
                    {renderCurrentStudentSelectOption(
                      QR_CODE_COLLEGE_OPTIONS,
                      props.form.college,
                    )}
                    {QR_CODE_COLLEGE_OPTIONS.map((college) => (
                      <SelectItem key={college} value={college}>
                        {college}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  value={props.form.college}
                  onChange={(event) => props.onFieldChange("college", event.target.value)}
                  placeholder="Type custom college if not listed"
                  className={customSelectInputClassName}
                />
              </div>

              <div className={programChanged ? changedFieldClassName : unchangedFieldClassName}>
                <span className="flex items-center justify-between gap-2 text-sm font-bold">
                  <span>Program</span>
                  {programChanged ? (
                    <span className="text-xs font-black uppercase text-amber-700 dark:text-amber-300">
                      Changed
                    </span>
                  ) : null}
                </span>
                <Select
                  value={props.form.program}
                  onValueChange={(value) => props.onFieldChange("program", value)}
                  disabled={!props.form.college}
                >
                  <SelectTrigger className={`${selectTriggerClassName} mt-2`}>
                    <SelectValue
                      placeholder={
                        props.form.college ? "Select program" : "Select college first"
                      }
                      className="truncate max-lg:overflow-visible max-lg:whitespace-normal max-lg:text-clip max-lg:wrap-anywhere"
                    />
                  </SelectTrigger>
                  <SelectContent className="max-h-72 max-w-[calc(100vw-2rem)] sm:max-w-80">
                    {renderCurrentStudentSelectOption(
                      programOptions,
                      props.form.program,
                    )}
                    {programOptions.map((program) => (
                      <SelectItem key={program} value={program}>
                        {program}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  value={props.form.program}
                  onChange={(event) => props.onFieldChange("program", event.target.value)}
                  placeholder={
                    props.form.college
                      ? "Type custom program if not listed"
                      : "Select college before typing program"
                  }
                  disabled={!props.form.college}
                  className={customSelectInputClassName}
                />
              </div>
            </div>
          </section>

          <label className="block min-w-0 space-y-2 text-sm font-bold">
            <span>Note (optional)</span>
            <Textarea
              value={props.form.note}
              onChange={(event) => props.onFieldChange("note", event.target.value)}
              rows={3}
              placeholder="Explain the correction or anything the reviewer should verify."
              className="w-full rounded-2xl border bg-background px-4 py-3 text-sm outline-none transition focus:border-primary focus:ring-4 focus:ring-ring/20"
            />
          </label>

          <DialogFooter className={landingDialogFooterClassName}>
            <Button
              type="button"
              variant="outline"
              onClick={() => props.onOpenChange(false)}
              disabled={props.isSaving}
              className="min-h-11 rounded-xl px-5 font-black"
            >
              Close
            </Button>
            <Button
              type="submit"
              disabled={props.isSaving || !canSubmit}
              className="min-h-11 rounded-xl px-5 font-black"
            >
              {props.isSaving ? "Submitting..." : "Submit Correction"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AttendanceRequestDialog(props: {
  masterlistActive: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  form: AttendanceRequestFormState;
  schoolYears: SchoolYearRecord[];
  events: AttendanceEvent[];
  excludedEventIds: string[];
  error: string;
  isSaving: boolean;
  isLoadingEvents: boolean;
  onFieldChange: (
    field: Exclude<
      keyof AttendanceRequestFormState,
      "selectedEventIds" | "evidenceByEvent" | "evidenceTypeByEvent" | "evidencePhotoByEvent" | "evidenceDateTimeConfirmedByEvent" | "hasNoAttendanceRecord" | "noEventsAttended"
    >,
    value: string,
  ) => void;
  onToggleEvent: (eventId: string, selected: boolean) => void;
  onNoEventsAttendedChange: (selected: boolean) => void;
  onEvidenceChange: (eventId: string, value: string) => void;
  onEvidenceTypeChange: (eventId: string, value: AttendanceEvidenceType) => void;
  onEvidencePhotoChange: (eventId: string, value: string) => void;
  onEvidenceDateTimeConfirmedChange: (eventId: string, value: boolean) => void;
  onSubmit: (event: SyntheticEvent<HTMLFormElement>) => void;
}) {
  const programOptions = getStudentProgramOptions(props.form.college);
  const showStudentDetails = props.form.hasNoAttendanceRecord && !props.masterlistActive;
  const excludedEventIds = new Set(props.excludedEventIds);
  const availableEvents = props.events.filter(
    (event) =>
      !excludedEventIds.has(event.id) &&
      !isStudentExemptFromEvent(
        event,
        props.form.college,
        props.form.yearLevel,
      ),
  );
  const schoolYearLabel = getSchoolYearLabel(
    props.schoolYears,
    props.form.schoolYearId,
  );

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        onCloseAutoFocus={(event) => event.preventDefault()}
        className={`${landingDialogContentClassName} sm:max-w-4xl`}
      >
        <DialogHeader className={landingDialogHeaderClassName}>
          <DialogTitle>Request Event Attendance Review</DialogTitle>
          <DialogDescription>
            Student ID {props.form.studentId || "—"} · {schoolYearLabel}. Select
            the events you attended{props.masterlistActive ? "." : ", or declare that you did not attend any."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={props.onSubmit} className="w-full min-w-0 space-y-5">
          <div className="rounded-3xl border border-blue-200 bg-blue-50 p-5 text-sm font-semibold leading-6 text-blue-800">
            <p>
              Select the events you attended and provide either a screenshot of your conversation with the College Representative or both a signed letter/note and a photo of the College Representative holding that same letter/note for each event. The date and time must be visible in the evidence image(s), such as a chat timestamp, date and time written on the signed letter/note, or a visible date/time stamp on the photo. If you have no recorded attendance, you may instead declare that you did not attend any event. SSG officers must review and approve your request before your record is updated. Check your status using your Student ID.
            </p>
            <p className="mt-3">
              For corrections to an existing year level, college or program, use Request Details Correction instead.
            </p>
            <p className="mt-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/35 dark:text-amber-200">
              Warning: All evidence links must be set to PUBLIC access (for example, 'Anyone with the link can view' in Google Drive) so SSG officers can easily open and view it during review. Links that are not public, or that ask the reviewer to request access, will NOT be accepted and your request may be rejected. You may use Google Drive, OneDrive, Dropbox, iCloud, or any other HTTP/HTTPS link. Upload images with a visible date and time, and confirm this for each event.
            </p>
          </div>

          {props.error ? (
            <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700 dark:border-red-900/60 dark:bg-red-950/35 dark:text-red-300">
              {props.error}
            </div>
          ) : null}

          {showStudentDetails ? (
            <section className="space-y-4 rounded-3xl border bg-muted/30 p-4">
              <div>
                <h3 className="text-sm font-black uppercase tracking-wide">Student details</h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  Required when there is no saved attendance record. Choose your actual college, program, and year level.
                </p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="space-y-2 text-sm font-bold">
                  <span>Full name</span>
                  <Input
                    value={props.form.name}
                    onChange={(event) => props.onFieldChange("name", event.target.value)}
                    placeholder="Enter your full name"
                    required
                    className={textInputClassName}
                  />
                </label>
                <div className="space-y-2 text-sm font-bold">
                  <span>Year Level</span>
                  <Select value={props.form.yearLevel} onValueChange={(value) => props.onFieldChange("yearLevel", value)}>
                    <SelectTrigger className={selectTriggerClassName}><SelectValue placeholder="Select year level" /></SelectTrigger>
                    <SelectContent className="max-h-72">
                      {renderCurrentStudentSelectOption(QR_CODE_YEAR_LEVEL_OPTIONS, props.form.yearLevel)}
                      {QR_CODE_YEAR_LEVEL_OPTIONS.map((yearLevel) => (
                        <SelectItem key={yearLevel} value={yearLevel}>{yearLevel}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input
                    value={props.form.yearLevel}
                    onChange={(event) => props.onFieldChange("yearLevel", event.target.value)}
                    placeholder="Other year level"
                    className={customSelectInputClassName}
                  />
                </div>
                <div className="space-y-2 text-sm font-bold">
                  <span>College</span>
                  <Select value={props.form.college} onValueChange={(value) => props.onFieldChange("college", value)}>
                    <SelectTrigger className={selectTriggerClassName}><SelectValue placeholder="Select college" /></SelectTrigger>
                    <SelectContent className="max-h-72">
                      {renderCurrentStudentSelectOption(QR_CODE_COLLEGE_OPTIONS, props.form.college)}
                      {QR_CODE_COLLEGE_OPTIONS.map((college) => (
                        <SelectItem key={college} value={college}>{college}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input
                    value={props.form.college}
                    onChange={(event) => props.onFieldChange("college", event.target.value)}
                    placeholder="Other college"
                    className={customSelectInputClassName}
                  />
                </div>
                <div className="space-y-2 text-sm font-bold">
                  <span>Program</span>
                  <Select value={props.form.program} onValueChange={(value) => props.onFieldChange("program", value)} disabled={!props.form.college}>
                    <SelectTrigger className={selectTriggerClassName}>
                      <SelectValue placeholder={props.form.college ? "Select program" : "Select college first"} />
                    </SelectTrigger>
                    <SelectContent className="max-h-72">
                      {renderCurrentStudentSelectOption(programOptions, props.form.program)}
                      {programOptions.map((program) => (
                        <SelectItem key={program} value={program}>{program}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input
                    value={props.form.program}
                    onChange={(event) => props.onFieldChange("program", event.target.value)}
                    placeholder="Other program"
                    disabled={!props.form.college}
                    className={customSelectInputClassName}
                  />
                </div>
              </div>
            </section>
          ) : null}

          <label className="block space-y-2 text-sm font-bold">
            <span>Request note (optional)</span>
            <Textarea
              value={props.form.note}
              onChange={(event) =>
                props.onFieldChange("note", event.target.value)
              }
              rows={3}
              placeholder="Explain anything the reviewer should know about your attendance or evidence."
              className="w-full rounded-2xl border bg-background px-4 py-3 text-sm outline-none transition focus:border-primary focus:ring-4 focus:ring-ring/20"
            />
          </label>

          <section className="space-y-3">
            <div>
              <h3 className="text-sm font-black uppercase tracking-wide">
                Events attended
              </h3>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                Select the event first, then paste a separate accessible evidence
                link for that event.
              </p>
            </div>

            {!props.masterlistActive && props.form.hasNoAttendanceRecord ? (
              <label className={`flex cursor-pointer items-start gap-3 rounded-2xl border p-4 ${props.form.noEventsAttended ? "border-primary bg-muted/60" : "bg-background"}`}>
                <Checkbox
                  checked={props.form.noEventsAttended}
                  onCheckedChange={(checked) => props.onNoEventsAttendedChange(checked === true)}
                  className="mt-1 shrink-0"
                />
                <span className="min-w-0">
                  <span className="block font-black">I did not attend any of these events</span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    Choose this only if you did not participate in any event for this school year. Your declaration will be reviewed by an officer.
                  </span>
                </span>
              </label>
            ) : null}

            {props.form.noEventsAttended && !props.masterlistActive ? null : props.isLoadingEvents ? (
              <div className="rounded-2xl border border-dashed bg-background p-5 text-center text-sm font-semibold text-muted-foreground">
                Loading events for the selected school year / semester...
              </div>
            ) : availableEvents.length ? (
              <div className="space-y-3">
                {availableEvents.map((attendanceEvent) => {
                  const selected = props.form.selectedEventIds.includes(
                    attendanceEvent.id,
                  );

                  const evidenceType = props.form.evidenceTypeByEvent[attendanceEvent.id] ?? "";

                  return (
                    <article
                      key={attendanceEvent.id}
                      className={`rounded-2xl border p-4 ${
                        selected ? "bg-muted/60" : "bg-background"
                      }`}
                    >
                      <label className="flex cursor-pointer items-start gap-3">
                        <Checkbox
                          checked={selected}
                          onCheckedChange={(checked) =>
                            props.onToggleEvent(
                              attendanceEvent.id,
                              checked === true,
                            )
                          }
                          className="mt-1 shrink-0"
                        />
                        <span className="min-w-0">
                          <span className="block wrap-break-word font-black">
                            {attendanceEvent.name}
                          </span>
                          <span className="mt-1 block text-xs text-muted-foreground">
                            {formatDate(
                              attendanceEvent.event_start_at ??
                                attendanceEvent.created_at,
                            )}
                          </span>
                        </span>
                      </label>

                      {selected ? (
                        <div className="mt-4 space-y-3 text-sm font-bold">
                          <div className="space-y-2">
                            <p>Evidence type</p>
                            <Select
                              value={evidenceType}
                              onValueChange={(value) => {
                                if (value === "rep_conversation" || value === "letter_with_rep_photo") {
                                  props.onEvidenceTypeChange(attendanceEvent.id, value);
                                }
                              }}
                            >
                              <SelectTrigger aria-label={`Evidence type for ${attendanceEvent.name}`} className="min-h-11 h-auto w-full rounded-xl whitespace-normal text-left">
                                <SelectValue placeholder="Choose an evidence type" />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="rep_conversation">Screenshot of conversation with College Representative</SelectItem>
                                <SelectItem value="letter_with_rep_photo">Signed letter/note + photo of College Representative holding it</SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                          {evidenceType ? (
                            <label className="block space-y-2">
                              <span>{evidenceType === "rep_conversation" ? "Conversation screenshot link (must be public access)" : "Signed letter or note link (must be public access)"}</span>
                              <Input
                                type="url"
                                value={props.form.evidenceByEvent[attendanceEvent.id] ?? ""}
                                onChange={(event) => props.onEvidenceChange(attendanceEvent.id, event.target.value)}
                                placeholder="https://drive.google.com/... (set sharing to Anyone with the link)"
                                className={textInputClassName}
                              />
                            </label>
                          ) : null}
                          {evidenceType === "letter_with_rep_photo" ? (
                            <label className="block space-y-2">
                              <span>Photo of College Representative holding the letter/note link (must be public access)</span>
                              <Input
                                type="url"
                                value={props.form.evidencePhotoByEvent[attendanceEvent.id] ?? ""}
                                onChange={(event) => props.onEvidencePhotoChange(attendanceEvent.id, event.target.value)}
                                placeholder="https://drive.google.com/... (set sharing to Anyone with the link)"
                                className={textInputClassName}
                              />
                            </label>
                          ) : null}
                          <label className="flex cursor-pointer items-start gap-3">
                            <Checkbox
                              checked={props.form.evidenceDateTimeConfirmedByEvent[attendanceEvent.id] === true}
                              onCheckedChange={(checked) => props.onEvidenceDateTimeConfirmedChange(attendanceEvent.id, checked === true)}
                              className="mt-1 shrink-0"
                            />
                            <span>I confirm the date and time are clearly visible in my evidence image(s).</span>
                          </label>
                          <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                            Make sure every link is set to public access. Non-public links will not be accepted.
                          </p>
                          <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                            The date and time must be visible in the image. Evidence without a visible date and time may be rejected.
                          </p>
                        </div>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-2xl border border-dashed bg-background p-5 text-center text-sm font-semibold text-muted-foreground">
                No unclaimed attendance events are available for this school year
                / semester.
              </div>
            )}
          </section>

          <DialogFooter className={landingDialogFooterClassName}>
            <Button
              type="button"
              variant="outline"
              disabled={props.isSaving}
              onClick={() => props.onOpenChange(false)}
              className="min-h-12 rounded-2xl px-6 py-3 text-sm font-black"
            >
              Close
            </Button>
            <Button
              type="submit"
              disabled={props.isSaving || (props.isLoadingEvents && !props.form.noEventsAttended)}
              className="min-h-12 rounded-2xl px-6 py-3 text-sm font-black"
            >
              {props.isSaving ? "Submitting..." : "Submit Attendance Request"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}


function manualAttendanceToLandingAttendanceRecord(
  record: ManualAttendanceRecord,
): AttendanceRecord {
  return {
    id: record.id,
    school_year_id: record.school_year_id,
    import_id: null,
    event_id: record.event_id,
    event_name: record.event_name ?? null,
    event_order: record.event_order ?? null,
    event_start_at: record.event_start_at ?? null,
    event_end_at: record.event_end_at ?? null,
    student_id: record.student_id,
    name: record.name,
    year_level: record.year_level,
    college: record.college,
    program: record.program,
    institution: record.institution,
    no_of_absences: record.no_of_absences,
    remarks: record.remarks,
    masterlist_status: record.masterlist_status,
    scanned_at: record.scanned_at,
    deleted_at: null,
    deleted_by: null,
    delete_reason: null,
    created_at: record.created_at,
    updated_at: record.updated_at,
  };
}

async function listLandingAttendanceRecords(
  onProgress?: (progress: LandingAttendanceRecordsPageProgress) => void,
) {
  const attendanceRows = await listAllAttendanceRecords({
    pageSize: 500,
    maxPages: 100,
  });
  const rows = getUniqueDisplayAttendance(
    attendanceRows.filter((record) => !isFinalAttendanceResultRecord(record)),
  );

  onProgress?.({
    loadedRows: rows.length,
    pageCount: Math.max(1, Math.ceil(rows.length / 500)),
    isComplete: true,
  });

  return rows;
}

export default function LandingPage() {
  const { active: masterlistActive, loading: masterlistStatusLoading } = useMasterlistStatus(true);
  const navigate = useNavigate();
  const [studentId, setStudentId] = useState("");
  const [honeypot, setHoneypot] = useState("");
  const [formStartedAt, setFormStartedAt] = useState(() => Date.now());
  const [lookup, setLookup] = useState<LookupState | null>(null);
  const [schoolYears, setSchoolYears] = useState<SchoolYearRecord[]>([]);
  const [searchedId, setSearchedId] = useState("");
  const statusStudentRef = useRef("");
  useEffect(() => { statusStudentRef.current = searchedId; }, [searchedId]);
  const [resultYearFilter, setResultYearFilter] = useState("");
  const [isSearching, setIsSearching] = useState(false);
  const [attendanceRequestsLoadFailed, setAttendanceRequestsLoadFailed] = useState(false);
  const [requestStatusError, setRequestStatusError] = useState("");
  const [requestStatusRetrying, setRequestStatusRetrying] = useState(false);
  const [attendanceRequestsDialogOpen, setAttendanceRequestsDialogOpen] = useState(false);
  const [searchProgress, setSearchProgress] = useState<ProgressiveLoadProgress>(
    INITIAL_PROGRESSIVE_LOAD_PROGRESS,
  );
  const [isCheckingSession, setIsCheckingSession] = useState(true);
  const [resultDialogOpen, setResultDialogOpen] = useState(false);
  const [eventsDialogOpen, setEventsDialogOpen] = useState(false);
  const [requiredEventsDialogOpen, setRequiredEventsDialogOpen] =
    useState(false);
  const [zeroAttendanceDialogOpen, setZeroAttendanceDialogOpen] =
    useState(false);
  const [zeroAttendanceForm, setZeroAttendanceForm] =
    useState<ZeroAttendanceFormState>(emptyZeroAttendanceForm);
  const [isSavingZeroAttendance, setIsSavingZeroAttendance] = useState(false);
  const [zeroAttendanceError, setZeroAttendanceError] = useState("");
  const [attendanceRequestDialogOpen, setAttendanceRequestDialogOpen] =
    useState(false);
  const [attendanceRequestForm, setAttendanceRequestForm] =
    useState<AttendanceRequestFormState>(emptyAttendanceRequestForm);
  const [attendanceRequestEvents, setAttendanceRequestEvents] = useState<
    AttendanceEvent[]
  >([]);
  const [attendanceRequestExcludedEventIds, setAttendanceRequestExcludedEventIds] =
    useState<string[]>([]);
  const [attendanceRequestError, setAttendanceRequestError] = useState("");
  const [isSavingAttendanceRequest, setIsSavingAttendanceRequest] =
    useState(false);
  const [isLoadingAttendanceRequestEvents, setIsLoadingAttendanceRequestEvents] =
    useState(false);
  const [detailsCorrectionDialogOpen, setDetailsCorrectionDialogOpen] =
    useState(false);
  const [detailsCorrectionForm, setDetailsCorrectionForm] =
    useState<DetailsCorrectionFormState>(emptyDetailsCorrectionForm);
  const [detailsCorrectionError, setDetailsCorrectionError] = useState("");
  const [isSavingDetailsCorrection, setIsSavingDetailsCorrection] = useState(false);
  const [error, setError] = useState("");
  const searchProgressPercent = useProgressivePercent(
    isSearching,
    searchProgress.percent,
  );

  async function loadLandingSchoolYears() {
    try {
      const rows = await listSchoolYears({ activeOnly: true });
      setSchoolYears(rows);
      const activeSchoolYearId = getLandingActiveSchoolYearId(rows);

      setResultYearFilter((current) => {
        if (current && current !== ALL_YEARS_VALUE) return current;
        return activeSchoolYearId || current;
      });
      setZeroAttendanceForm((current) => ({
        ...current,
        schoolYearId: current.schoolYearId || activeSchoolYearId,
      }));
      setAttendanceRequestForm((current) => ({
        ...current,
        schoolYearId: current.schoolYearId || activeSchoolYearId,
      }));
      setDetailsCorrectionForm((current) => ({
        ...current,
        schoolYearId: current.schoolYearId || activeSchoolYearId,
      }));
      return rows;
    } catch {
      return [] as SchoolYearRecord[];
    }
  }

  useEffect(() => {
    if (hasCurrentSession()) {
      navigate("/dashboard", { replace: true });
      return;
    }

    setIsCheckingSession(false);
  }, [navigate]);

  useEffect(() => {
    if (isCheckingSession) return;
    if (isAuthenticated()) void loadLandingSchoolYears();
  }, [isCheckingSession]);

  const lookupFines = useMemo(() => {
    if (!lookup) return [];
    return lookup.fallbackFine ? [lookup.fallbackFine] : lookup.fines;
  }, [lookup]);
  const attendanceEventById = useMemo(() => {
    return lookup
      ? getAttendanceEventById(lookup.attendanceEvents)
      : new Map<string, AttendanceEvent>();
  }, [lookup]);
  const attendanceRecordById = useMemo(() => {
    return lookup
      ? getAttendanceRecordById([
          ...lookup.attendanceRecords,
          ...lookup.attendance,
        ])
      : new Map<string, AttendanceRecord>();
  }, [lookup]);
  const yearOptions = useMemo(() => {
    return lookup
      ? getLookupYearOptions(
          lookup.attendance,
          lookup.finalResults,
          lookupFines,
          lookup.schoolYears,
          attendanceEventById,
          attendanceRecordById,
        )
      : schoolYears.map((schoolYear) => schoolYear.id);
  }, [
    lookup,
    lookupFines,
    schoolYears,
    attendanceEventById,
    attendanceRecordById,
  ]);
  const selectedYearLabel =
    getSchoolYearLabel(lookup?.schoolYears ?? schoolYears, resultYearFilter) ||
    "Active school year";

  useEffect(() => {
    if (!yearOptions.length) return;

    if (
      !resultYearFilter ||
      resultYearFilter === ALL_YEARS_VALUE ||
      !yearOptions.includes(resultYearFilter)
    ) {
      const activeSchoolYearId = getLandingActiveSchoolYearId(
        lookup?.schoolYears ?? schoolYears,
      );

      setResultYearFilter(activeSchoolYearId || yearOptions[0] || "");
    }
  }, [resultYearFilter, yearOptions, lookup, schoolYears]);

  const displayedAttendance = useMemo(() => {
    if (!lookup) return [];

    return getUniqueDisplayAttendance(
      lookup.attendance.filter((record) =>
        matchesSelectedYear(
          getAttendanceRecordYear(record, attendanceEventById),
          resultYearFilter,
        ),
      ),
    );
  }, [lookup, resultYearFilter, attendanceEventById]);

  const displayedFinalResult = useMemo(() => {
    if (!lookup) return null;

    const matchingResults = lookup.finalResults
      .filter((result) =>
        matchesSelectedYear(result.school_year_id || "", resultYearFilter),
      )
      .sort((left, right) => {
        // A school-year result includes approved manual attendance; an import-only
        // result can have a newer timestamp but cannot represent the whole term.
        const consolidatedOrder = Number(Boolean(left.import_id)) - Number(Boolean(right.import_id));
        if (consolidatedOrder) return consolidatedOrder;
        const leftTime = new Date(left.updated_at || left.created_at).getTime();
        const rightTime = new Date(right.updated_at || right.created_at).getTime();
        return rightTime - leftTime;
      });

    return matchingResults[0] ?? null;
  }, [lookup, resultYearFilter]);

  const displayedAttendanceRequests = useMemo(() => {
    if (!lookup) return [];

    // Public status responses include approved event names, but not private evidence.
    return lookup.attendanceRequests.filter((request) =>
      matchesSelectedYear(request.school_year_id, resultYearFilter),
    );
  }, [lookup, resultYearFilter]);

  const rejectedAttendanceRequestCount = displayedAttendanceRequests.filter(
    (request) => request.status === "rejected",
  ).length;
  const pendingAttendanceRequestCount = displayedAttendanceRequests.filter(
    (request) => request.status === "pending",
  ).length;
  const approvedAttendanceRequestCount = displayedAttendanceRequests.filter(
    (request) => request.status === "approved",
  ).length;

  const displayedCollegeAttendanceRecords = useMemo(() => {
    if (!lookup) return [];

    return lookup.attendanceRecords
      .filter((record) =>
        matchesSelectedYear(
          getAttendanceRecordYear(record, attendanceEventById),
          resultYearFilter,
        ),
      )
      .sort(compareAttendanceRecordsByBackendEventOrder);
  }, [lookup, resultYearFilter, attendanceEventById]);

  const allDisplayedFines = useMemo(() => {
    return getUniqueDisplayFines(
      lookupFines.filter((fine) =>
        matchesSelectedYear(
          getFineRecordYear(fine, attendanceEventById, attendanceRecordById),
          resultYearFilter,
        ),
      ),
    ).sort((leftFine, rightFine) =>
      compareFineRecordsByBackendEventOrder(
        leftFine,
        rightFine,
        attendanceEventById,
        attendanceRecordById,
      ),
    );
  }, [
    lookupFines,
    resultYearFilter,
    attendanceEventById,
    attendanceRecordById,
  ]);

  const collegeAttendanceScope = useMemo(() => {
    return getCollegeLinkedAttendanceScope(
      displayedAttendance,
      displayedCollegeAttendanceRecords,
      lookup?.attendanceEvents ?? [],
      lookup?.resolvedCollege ?? lookup?.profile?.college ?? displayedFinalResult?.college,
      lookup?.profile?.year_level ?? displayedFinalResult?.year_level,
    );
  }, [displayedAttendance, displayedCollegeAttendanceRecords, displayedFinalResult, lookup]);
  const attendedEvents = useMemo(() => {
    if (Array.isArray(displayedFinalResult?.event_details)) {
      return getFinalResultAttendedEventSummaries(
        displayedFinalResult,
        displayedAttendance,
      );
    }

    return getStudentAttendedEventSummaries(
      displayedAttendance,
      lookup?.attendanceEvents ?? [],
    );
  }, [displayedAttendance, displayedFinalResult, lookup]);
  const absentEvents = useMemo(() => {
    const finalResultAbsentEvents = getFinalResultAbsentEventSummaries(
      displayedFinalResult,
      displayedAttendance,
      lookup?.attendanceEvents ?? [],
    );

    if (finalResultAbsentEvents !== null) return finalResultAbsentEvents;

    return getStudentAbsentEventSummaries(
      displayedAttendance,
      allDisplayedFines,
      lookup?.attendanceEvents ?? [],
      displayedCollegeAttendanceRecords,
      null,
      lookup?.resolvedCollege ?? lookup?.profile?.college ?? displayedFinalResult?.college,
      lookup?.profile?.year_level ?? displayedFinalResult?.year_level,
    );
  }, [
    displayedAttendance,
    allDisplayedFines,
    displayedCollegeAttendanceRecords,
    displayedFinalResult,
    lookup,
  ]);
  const requiredEvents = useMemo<RequiredAttendanceEventSummary[]>(() => {
    if (!displayedFinalResult || !lookup) return [];

    const studentCollegeKey = getResolvedStudentCollegeKey(
      displayedAttendance,
      displayedFinalResult,
      lookup?.resolvedCollege ?? lookup?.profile?.college,
    );
    const studentYearLevel = getResolvedStudentYearLevel(
      displayedAttendance,
      displayedFinalResult,
    );
    const eventById = getAttendanceEventById(lookup.attendanceEvents);

    if (Array.isArray(displayedFinalResult.event_details)) {
      const uniqueEventIds = new Set<string>();

      return displayedFinalResult.event_details
        .filter((event) => {
          const eventId = String(event.id ?? "").trim();
          if (eventId && uniqueEventIds.has(eventId)) return false;
          if (eventId) uniqueEventIds.add(eventId);

          const attendanceEvent = eventId
            ? eventById.get(eventId)
            : lookup.attendanceEvents.find(
                (candidate) =>
                  candidate.school_year_id ===
                    displayedFinalResult.school_year_id &&
                  normalizeEventKey(candidate.name) ===
                    normalizeEventKey(event.name),
              );
          return !isStudentExemptFromEvent(
            attendanceEvent,
            studentCollegeKey,
            studentYearLevel,
          );
        })
        .map((event, index) => {
          const eventId = String(event.id ?? "").trim();
          const eventName = String(event.name ?? "").trim();
          const normalizedEventName = normalizeEventKey(eventName);

          return {
            key: eventId
              ? `required-event:${eventId}`
              : `required-event:${normalizedEventName || index + 1}`,
            eventName:
              eventName ||
              (event.event_order !== null
                ? `Event ${event.event_order}`
                : "Required event"),
            eventDate: event.event_start_at ?? event.event_end_at ?? null,
            eventOrder: event.event_order ?? null,
            attended: event.attended,
          };
        })
        .sort((left, right) => {
          if (left.eventOrder !== null || right.eventOrder !== null) {
            if (left.eventOrder === null) return 1;
            if (right.eventOrder === null) return -1;
            if (left.eventOrder !== right.eventOrder) {
              return left.eventOrder - right.eventOrder;
            }
          }

          return eventNameCollator.compare(left.eventName, right.eventName);
        });
    }

    const combinedEvents: RequiredAttendanceEventSummary[] = [
      ...attendedEvents.map((event, index) => ({
        key: `required-attended:${event.key || index + 1}`,
        eventName: event.eventName,
        eventDate: event.eventDate ?? event.latestScannedAt,
        eventOrder: event.eventOrder ?? null,
        attended: true,
      })),
      ...absentEvents.map((event, index) => ({
        key: `required-missed:${event.key || index + 1}`,
        eventName: event.eventName,
        eventDate: event.eventDate ?? event.latestScannedAt,
        eventOrder: event.eventOrder ?? null,
        attended: false,
      })),
    ];

    if (combinedEvents.length) {
      return combinedEvents.sort((left, right) => {
        if (left.eventOrder !== null || right.eventOrder !== null) {
          if (left.eventOrder === null) return 1;
          if (right.eventOrder === null) return -1;
          if (left.eventOrder !== right.eventOrder) {
            return left.eventOrder - right.eventOrder;
          }
        }

        return eventNameCollator.compare(left.eventName, right.eventName);
      });
    }

    return lookup.attendanceEvents
      .filter(
        (event) =>
          event.school_year_id === displayedFinalResult.school_year_id &&
          !isStudentExemptFromEvent(event, studentCollegeKey, studentYearLevel),
      )
      .sort((left, right) => {
        if (left.event_order !== right.event_order) {
          return left.event_order - right.event_order;
        }
        return eventNameCollator.compare(left.name, right.name);
      })
      .map((event) => ({
        key: `required-event:${event.id}`,
        eventName: event.name,
        eventDate: event.event_start_at ?? event.event_end_at ?? null,
        eventOrder: event.event_order,
        attended: !absentEvents.some(
          (absentEvent) =>
            normalizeEventKey(absentEvent.eventName) ===
            normalizeEventKey(event.name),
        ),
      }));
  }, [
    displayedFinalResult,
    lookup,
    displayedAttendance,
    attendedEvents,
    absentEvents,
  ]);
  const requiredEventCount = useMemo(() => {
    if (!displayedFinalResult) return 0;

    if (Array.isArray(displayedFinalResult.event_details)) {
      return requiredEvents.length;
    }

    const summarizedEventCount = attendedEvents.length + absentEvents.length;
    if (summarizedEventCount > 0) return summarizedEventCount;

    return Math.max(0, Number(displayedFinalResult.expected_events || 0));
  }, [displayedFinalResult, requiredEvents, attendedEvents, absentEvents]);

  const hasZeroAttendanceForDisplay = useMemo(() => {
    return hasZeroAttendanceResult(displayedAttendance, allDisplayedFines);
  }, [displayedAttendance, allDisplayedFines]);
  const displayedFines = useMemo(() => {
    const authoritativeAbsenceCount = Array.isArray(displayedFinalResult?.event_details)
      ? absentEvents.length
      : displayedFinalResult ? Math.max(0, Number(displayedFinalResult.total_absences || 0)) : null;

    if (authoritativeAbsenceCount === 0) return [];

    const visibleFines = mergeStudentFineRecords(
      allDisplayedFines.filter((fine) =>
        shouldDisplayFine(
          fine,
          absentEvents,
          hasZeroAttendanceForDisplay,
          collegeAttendanceScope,
        ),
      ),
    );

    if (visibleFines.length || !lookup || !absentEvents.length)
      return visibleFines;

    return [
      buildDisplayedAbsentEventFallbackFine({
        baseFine: lookup.fallbackFine,
        studentId: searchedId,
        attendance: displayedAttendance,
        absentEvents,
      }),
    ];
  }, [
    allDisplayedFines,
    absentEvents,
    hasZeroAttendanceForDisplay,
    collegeAttendanceScope,
    lookup,
    searchedId,
    displayedAttendance,
    displayedFinalResult,
  ]);
  const fallbackFineActive = displayedFines.some(isFallbackFine);
  const totalAbsences = useMemo(() => {
    const verifiedAbsences = getVerifiedTotalAbsences({
      attendance: displayedAttendance,
      fines: displayedFines,
      absentEvents,
      hasCollegeAttendanceScope: collegeAttendanceScope.hasScope,
    });

    if (displayedFinalResult) {
      if (Array.isArray(displayedFinalResult.event_details)) return absentEvents.length;
      const savedTotal = Math.max(
        0,
        Number(displayedFinalResult.total_absences || 0),
      );
      const savedMissedEvents = displayedFinalResult.missed_events ?? [];

      if (savedMissedEvents.length) {
        const exemptedMissedEventCount = Math.max(
          0,
          savedMissedEvents.length - absentEvents.length,
        );
        return Math.max(0, savedTotal - exemptedMissedEventCount);
      }

      return savedTotal;
    }

    return verifiedAbsences;
  }, [
    displayedAttendance,
    displayedFines,
    absentEvents,
    collegeAttendanceScope,
    displayedFinalResult,
  ]);

  const studentDisplayName = useMemo(() => {
    if (displayedFinalResult?.name) return displayedFinalResult.name;

    return lookup
      ? getStudentDisplayName(
          displayedAttendance,
          allDisplayedFines,
          searchedId,
        )
      : searchedId;
  }, [
    lookup,
    displayedAttendance,
    allDisplayedFines,
    searchedId,
    displayedFinalResult,
  ]);
  const totalAbsencesLabel = formatAbsenceCount(totalAbsences);
  const resultClassification = useMemo(
    () =>
      getResultClassification({
        lookup,
        finalResult: displayedFinalResult,
        displayedFines,
        totalAbsences,
        attendedEvents,
      }),
    [
      lookup,
      displayedFinalResult,
      displayedFines,
      totalAbsences,
      attendedEvents,
    ],
  );
  const resultClassificationClassName =
    getClassificationStyle(resultClassification);

  function openZeroAttendanceRegistration(
    cleanStudentId: string,
    availableSchoolYears: SchoolYearRecord[] = schoolYears,
  ) {
    if (isPlaceholderStudentNumber(cleanStudentId)) {setError(placeholderStudentNumberMessage(cleanStudentId));return;}
    if (masterlistActive || masterlistStatusLoading) {
      setError(masterlistActive ? "No-participation registration is unavailable for this semester." : "Checking masterlist status. Please try again.");
      return;
    }
    setLookup(null);
    setResultDialogOpen(false);
    setEventsDialogOpen(false);
    setRequiredEventsDialogOpen(false);
    const activeSchoolYearId = getLandingActiveSchoolYearId(
      availableSchoolYears,
    );

    setZeroAttendanceError("");
    setFormStartedAt(Date.now());
    setResultYearFilter(activeSchoolYearId);
    setZeroAttendanceForm({
      ...emptyZeroAttendanceForm,
      studentId: cleanStudentId,
      schoolYearId: activeSchoolYearId,
    });
    setZeroAttendanceDialogOpen(true);
  }

  function handleZeroAttendanceFieldChange(
    field: keyof ZeroAttendanceFormState,
    value: string,
  ) {
    setZeroAttendanceForm((current) => ({
      ...current,
      [field]: value,
      ...(field === "college" ? { program: "" } : {}),
    }));
  }

  function getAttendanceRequestFinalResult(schoolYearId: string) {
    if (!lookup) return null;

    return lookup.finalResults
      .filter((result) => result.school_year_id === schoolYearId)
      .sort((left, right) => {
        const leftTime = new Date(left.updated_at || left.created_at).getTime();
        const rightTime = new Date(right.updated_at || right.created_at).getTime();
        return rightTime - leftTime;
      })[0] ?? null;
  }

  async function loadAttendanceRequestEvents(schoolYearId: string) {
    if (!schoolYearId) {
      setAttendanceRequestEvents([]);
      return;
    }

    const filterRequestableEvents = (rows: AttendanceEvent[]) => {
      const allowedIds = getRequestableMissedEventIds(
        getAttendanceRequestFinalResult(schoolYearId),
      );
      let filteredRows: AttendanceEvent[];

      if (allowedIds !== null) {
        filteredRows = rows.filter((event) => allowedIds.has(event.id));
        const includedIds = new Set(filteredRows.map((event) => event.id));

        for (const event of lookup?.attendanceEvents ?? []) {
          if (
            event.school_year_id === schoolYearId &&
            allowedIds.has(event.id) &&
            !includedIds.has(event.id)
          ) {
            filteredRows.push(event);
            includedIds.add(event.id);
          }
        }
      } else if (!isAuthenticated() && lookup?.attendanceRecords.length) {
        const rosterEventIds = new Set(
          lookup.attendanceRecords
            .filter((record) =>
              getAttendanceRecordYear(record, attendanceEventById) === schoolYearId,
            )
            .map((record) => String(record.event_id ?? "").trim())
            .filter(Boolean),
        );
        filteredRows = rows.filter((event) => rosterEventIds.has(event.id));
      } else {
        filteredRows = rows;
      }

      return filteredRows.sort((left, right) => {
        const orderDifference =
          (left.event_order ?? Number.MAX_SAFE_INTEGER) -
          (right.event_order ?? Number.MAX_SAFE_INTEGER);
        if (orderDifference !== 0) return orderDifference;

        const dateDifference = (left.event_start_at ?? "\uffff").localeCompare(
          right.event_start_at ?? "\uffff",
        );
        if (dateDifference !== 0) return dateDifference;

        return eventNameCollator.compare(left.name, right.name);
      });
    };

    if (!isAuthenticated()) {
      setAttendanceRequestEvents(
        filterRequestableEvents(
          (lookup?.attendanceEvents ?? []).filter(
            (item) => item.school_year_id === schoolYearId,
          ),
        ),
      );
      return;
    }

    setIsLoadingAttendanceRequestEvents(true);
    try {
      const rows = await listAttendanceEvents({
        schoolYearId,
        limit: 500,
        offset: 0,
      });
      setAttendanceRequestEvents(filterRequestableEvents(rows));
    } catch (requestError) {
      setAttendanceRequestEvents([]);
      setAttendanceRequestError(
        requestError instanceof Error
          ? requestError.message
          : "Unable to load attendance events.",
      );
    } finally {
      setIsLoadingAttendanceRequestEvents(false);
    }
  }

  function getExcludedAttendanceRequestEventIds(schoolYearId: string) {
    if (!lookup || !schoolYearId) return [] as string[];

    return Array.from(
      new Set(
        lookup.attendance
          .filter(
            (record) =>
              getAttendanceRecordYear(record, attendanceEventById) ===
              schoolYearId,
          )
          .map((record) => record.event_id)
          .filter((eventId): eventId is string => Boolean(eventId)),
      ),
    );
  }

  function openAttendanceRequestReview(
    initial: Partial<AttendanceRequestFormState>,
    excludedEventIds: string[] = [],
  ) {
    if (initial.studentId && isPlaceholderStudentNumber(initial.studentId)) {setError(placeholderStudentNumberMessage(initial.studentId));return;}
    const schoolYearId =
      initial.schoolYearId ||
      (resultYearFilter && resultYearFilter !== ALL_YEARS_VALUE
        ? resultYearFilter
        : "") ||
      getLandingActiveSchoolYearId(schoolYears);

    setFormStartedAt(Date.now());
    setAttendanceRequestError("");
    setAttendanceRequestExcludedEventIds(excludedEventIds);
    setAttendanceRequestForm({
      ...emptyAttendanceRequestForm,
      ...initial,
      schoolYearId,
      selectedEventIds: [],
      evidenceByEvent: {},
      evidenceTypeByEvent: {},
      evidencePhotoByEvent: {},
      evidenceDateTimeConfirmedByEvent: {},
      noEventsAttended: false,
    });
    setAttendanceRequestDialogOpen(true);
    void loadAttendanceRequestEvents(schoolYearId);
  }

  function handleZeroAttendanceRequestReview() {
    setZeroAttendanceDialogOpen(false);
    openAttendanceRequestReview({
      studentId: zeroAttendanceForm.studentId,
      schoolYearId: zeroAttendanceForm.schoolYearId,
      name: zeroAttendanceForm.name,
      yearLevel: zeroAttendanceForm.yearLevel,
      college: zeroAttendanceForm.college,
      program: zeroAttendanceForm.program,
      institution: zeroAttendanceForm.institution,
      hasNoAttendanceRecord: true,
    });
  }

  function handleLookupAttendanceRequestReview() {
    const attendanceProfile = displayedAttendance[0] ?? lookup?.attendance[0];
    const schoolYearId =
      resultYearFilter && resultYearFilter !== ALL_YEARS_VALUE
        ? resultYearFilter
        : getLandingActiveSchoolYearId(lookup?.schoolYears ?? schoolYears);

    openAttendanceRequestReview(
      {
        studentId: searchedId,
        schoolYearId,
        name: isAuthenticated()
          ? (displayedFinalResult?.name || attendanceProfile?.name || studentDisplayName || "")
          : "",
        yearLevel:
          displayedFinalResult?.year_level || attendanceProfile?.year_level || "",
        college:
          displayedFinalResult?.college || attendanceProfile?.college || "",
        program:
          displayedFinalResult?.program || attendanceProfile?.program || "",
        institution: isAuthenticated()
          ? (displayedFinalResult?.institution || attendanceProfile?.institution || DEFAULT_STUDENT_INSTITUTION)
          : DEFAULT_STUDENT_INSTITUTION,
        hasNoAttendanceRecord: !lookup?.attendance.some(
          (record) =>
            getAttendanceRecordYear(record, attendanceEventById) === schoolYearId &&
            (Boolean(record.event_id) || Boolean(record.scanned_at)),
        ),
      },
      getExcludedAttendanceRequestEventIds(schoolYearId),
    );
  }

  function handleLookupDetailsCorrection() {
    if (isPlaceholderStudentNumber(searchedId)) {setError(placeholderStudentNumberMessage(searchedId));return;}
    const attendanceProfile = displayedAttendance[0] ?? lookup?.attendance[0];
    const currentName = isAuthenticated()
      ? (displayedFinalResult?.name || attendanceProfile?.name || studentDisplayName || "")
      : "";
    const currentYearLevel =
      displayedFinalResult?.year_level || attendanceProfile?.year_level || "";
    const currentCollege =
      displayedFinalResult?.college || attendanceProfile?.college || "";
    const currentProgram =
      displayedFinalResult?.program || attendanceProfile?.program || "";
    const activeSchoolYearId = getLandingActiveSchoolYearId(
      lookup?.schoolYears ?? schoolYears,
    );

    setFormStartedAt(Date.now());
    setDetailsCorrectionError("");
    setDetailsCorrectionForm({
      ...emptyDetailsCorrectionForm,
      studentId: searchedId,
      schoolYearId:
        activeSchoolYearId ||
        (resultYearFilter !== ALL_YEARS_VALUE ? resultYearFilter : ""),
      currentName,
      currentYearLevel,
      currentCollege,
      currentProgram,
      name: currentName,
      yearLevel: currentYearLevel,
      college: currentCollege,
      program: currentProgram,
    });
    setDetailsCorrectionDialogOpen(true);
  }

  function handleDetailsCorrectionFieldChange(
    field: "yearLevel" | "college" | "program" | "note",
    value: string,
  ) {
    setDetailsCorrectionError("");
    setDetailsCorrectionForm((current) => {
      if (field !== "college") {
        return { ...current, [field]: value };
      }

      const programOptions = getStudentProgramOptions(value);
      return {
        ...current,
        college: value,
        program: programOptions.includes(current.program) ? current.program : "",
      };
    });
  }

  async function handleDetailsCorrectionSubmit(
    event: SyntheticEvent<HTMLFormElement>,
  ) {
    event.preventDefault();

    const studentIdValue = detailsCorrectionForm.studentId.trim();
    const schoolYearId =
      detailsCorrectionForm.schoolYearId.trim() ||
      getLandingActiveSchoolYearId(lookup?.schoolYears ?? schoolYears);
    const yearLevel = detailsCorrectionForm.yearLevel.trim();
    const college = detailsCorrectionForm.college.trim();
    const program = detailsCorrectionForm.program.trim();
    const hasChanges =
      detailsCorrectionValueChanged(
        detailsCorrectionForm.currentYearLevel,
        yearLevel || detailsCorrectionForm.currentYearLevel,
      ) ||
      detailsCorrectionValueChanged(
        detailsCorrectionForm.currentCollege,
        college || detailsCorrectionForm.currentCollege,
      ) ||
      detailsCorrectionValueChanged(
        detailsCorrectionForm.currentProgram,
        program || detailsCorrectionForm.currentProgram,
      );

    if (!studentIdValue) {
      setDetailsCorrectionError("Student ID is required.");
      return;
    }
    if (!schoolYearId) {
      setDetailsCorrectionError("School year / semester is required.");
      return;
    }
    if (!hasChanges) {
      setDetailsCorrectionError("No changes detected.");
      return;
    }
    setIsSavingDetailsCorrection(true);
    setDetailsCorrectionError("");
    try {
      await createAttendanceRequest({
        requestType: "details_correction",
        honeypot,
        formStartedAt,
        schoolYearId,
        studentId: studentIdValue,
        name: detailsCorrectionForm.currentName,
        yearLevel,
        college,
        program,
        note: detailsCorrectionForm.note.trim(),
      });

      if (
        lookup &&
        searchedId &&
        normalizeDisplayValue(searchedId) === normalizeDisplayValue(studentIdValue)
      ) {
        try {
          const refreshedRequests = await getStudentAttendanceRequestStatus(searchedId);
          setLookup((current) =>
            current ? { ...current, attendanceRequests: refreshedRequests } : current,
          );
          setAttendanceRequestsLoadFailed(false);
        } catch (error) {
          setRequestStatusError(error instanceof Error ? error.message : "Unable to load request status.");
          setAttendanceRequestsLoadFailed(true);
        }
      }

      setDetailsCorrectionDialogOpen(false);
      setDetailsCorrectionForm(emptyDetailsCorrectionForm);
      toast.success(
        "Details correction submitted. Check its status with your Student ID.",
      );
    } catch (requestError) {
      setDetailsCorrectionError(
        requestError instanceof Error
          ? requestError.message
          : "Unable to submit details correction request.",
      );
    } finally {
      setIsSavingDetailsCorrection(false);
    }
  }

  function handleAttendanceRequestFieldChange(
    field: Exclude<
      keyof AttendanceRequestFormState,
      "selectedEventIds" | "evidenceByEvent" | "evidenceTypeByEvent" | "evidencePhotoByEvent" | "evidenceDateTimeConfirmedByEvent" | "hasNoAttendanceRecord" | "noEventsAttended"
    >,
    value: string,
  ) {
    setAttendanceRequestForm((current) => ({
      ...current,
      [field]: value,
      ...(field === "college"
        ? { program: "", selectedEventIds: [], evidenceByEvent: {}, evidenceTypeByEvent: {}, evidencePhotoByEvent: {}, evidenceDateTimeConfirmedByEvent: {} }
        : {}),
    }));
  }



  function handleAttendanceRequestEventToggle(
    eventId: string,
    selected: boolean,
  ) {
    setAttendanceRequestForm((current) => {
      const selectedEventIds = selected
        ? Array.from(new Set([...current.selectedEventIds, eventId]))
        : current.selectedEventIds.filter((id) => id !== eventId);
      const evidenceByEvent = { ...current.evidenceByEvent };
      const evidenceTypeByEvent = { ...current.evidenceTypeByEvent };
      const evidencePhotoByEvent = { ...current.evidencePhotoByEvent };
      const evidenceDateTimeConfirmedByEvent = { ...current.evidenceDateTimeConfirmedByEvent };
      if (!selected) {
        delete evidenceByEvent[eventId];
        delete evidenceTypeByEvent[eventId];
        delete evidencePhotoByEvent[eventId];
        delete evidenceDateTimeConfirmedByEvent[eventId];
      }

      return {
        ...current,
        selectedEventIds,
        evidenceByEvent,
        evidenceTypeByEvent,
        evidencePhotoByEvent,
        evidenceDateTimeConfirmedByEvent,
        noEventsAttended: selected ? false : current.noEventsAttended,
      };
    });
  }

  function handleNoEventsAttendedChange(selected: boolean) {
    if (masterlistActive) return;
    setAttendanceRequestError("");
    setAttendanceRequestForm((current) => ({
      ...current,
      noEventsAttended: selected,
      ...(selected ? { selectedEventIds: [], evidenceByEvent: {}, evidenceTypeByEvent: {}, evidencePhotoByEvent: {}, evidenceDateTimeConfirmedByEvent: {} } : {}),
    }));
  }

  function handleAttendanceRequestEvidenceChange(
    eventId: string,
    value: string,
  ) {
    setAttendanceRequestForm((current) => ({
      ...current,
      evidenceByEvent: {
        ...current.evidenceByEvent,
        [eventId]: value,
      },
      evidenceDateTimeConfirmedByEvent: { ...current.evidenceDateTimeConfirmedByEvent, [eventId]: false },
    }));
  }

  function handleAttendanceRequestEvidenceTypeChange(eventId: string, value: AttendanceEvidenceType) {
    setAttendanceRequestForm((current) => {
      if (current.evidenceTypeByEvent[eventId] === value) return current;
      return {
        ...current,
        evidenceTypeByEvent: { ...current.evidenceTypeByEvent, [eventId]: value },
        evidenceByEvent: { ...current.evidenceByEvent, [eventId]: "" },
        evidencePhotoByEvent: { ...current.evidencePhotoByEvent, [eventId]: "" },
        evidenceDateTimeConfirmedByEvent: { ...current.evidenceDateTimeConfirmedByEvent, [eventId]: false },
      };
    });
  }

  function handleAttendanceRequestEvidencePhotoChange(eventId: string, value: string) {
    setAttendanceRequestForm((current) => ({
      ...current,
      evidencePhotoByEvent: { ...current.evidencePhotoByEvent, [eventId]: value },
      evidenceDateTimeConfirmedByEvent: { ...current.evidenceDateTimeConfirmedByEvent, [eventId]: false },
    }));
  }

  function handleAttendanceRequestEvidenceDateTimeConfirmedChange(eventId: string, value: boolean) {
    setAttendanceRequestForm((current) => ({
      ...current,
      evidenceDateTimeConfirmedByEvent: { ...current.evidenceDateTimeConfirmedByEvent, [eventId]: value },
    }));
  }

  async function handleAttendanceRequestSubmit(
    event: SyntheticEvent<HTMLFormElement>,
  ) {
    event.preventDefault();

    const studentIdValue = attendanceRequestForm.studentId.trim();
    const name = attendanceRequestForm.name.trim();
    const schoolYearId = attendanceRequestForm.schoolYearId.trim();

    if (!studentIdValue) {
      setAttendanceRequestError("Student ID is required.");
      return;
    }
    if (!schoolYearId && !attendanceRequestForm.hasNoAttendanceRecord) {
      setAttendanceRequestError("School year / semester is required.");
      return;
    }
    if (attendanceRequestForm.hasNoAttendanceRecord && !masterlistActive &&
        (!name || !attendanceRequestForm.yearLevel.trim() ||
         !attendanceRequestForm.college.trim() || !attendanceRequestForm.program.trim())) {
      setAttendanceRequestError("Full name, year level, college, and program are required.");
      return;
    }
    if (masterlistActive && attendanceRequestForm.noEventsAttended) {
      setAttendanceRequestForm(current => ({ ...current, noEventsAttended: false }));
      setAttendanceRequestError("No-participation registration is unavailable for this semester.");
      return;
    }
    if (!attendanceRequestForm.noEventsAttended && !attendanceRequestForm.selectedEventIds.length) {
      setAttendanceRequestError(
        "Select at least one event or confirm that you did not attend any.",
      );
      return;
    }

    const events: Extract<CreateAttendanceRequestInput, { requestType: "event_review" }>["events"] = [];
    for (const eventId of attendanceRequestForm.selectedEventIds) {
      const eventName = attendanceRequestEvents.find((item) => item.id === eventId)?.name ?? "the selected event";
      const evidenceType = attendanceRequestForm.evidenceTypeByEvent[eventId];
      if (evidenceType !== "rep_conversation" && evidenceType !== "letter_with_rep_photo") {
        setAttendanceRequestError(`Choose an evidence type for ${eventName}.`);
        return;
      }
      const evidenceUrl = (attendanceRequestForm.evidenceByEvent[eventId] ?? "").trim();
      if (!evidenceUrl) {
        setAttendanceRequestError(evidenceType === "rep_conversation"
          ? `Provide the conversation screenshot link for ${eventName}.`
          : `Provide the signed letter or note link for ${eventName}.`);
        return;
      }
      const evidencePhotoUrl = evidenceType === "letter_with_rep_photo"
        ? (attendanceRequestForm.evidencePhotoByEvent[eventId] ?? "").trim()
        : undefined;
      if (evidenceType === "letter_with_rep_photo") {
        if (!evidencePhotoUrl) {
          setAttendanceRequestError(`Provide the photo of the College Representative holding the letter/note for ${eventName}.`);
          return;
        }
        if (evidencePhotoUrl === evidenceUrl) {
          setAttendanceRequestError(`Use two different links for the signed letter/note and the photo for ${eventName}.`);
          return;
        }
      }
      if (attendanceRequestForm.evidenceDateTimeConfirmedByEvent[eventId] !== true) {
        setAttendanceRequestError(`Confirm that the date and time are visible in the evidence for ${eventName}.`);
        return;
      }
      for (const link of evidencePhotoUrl ? [evidenceUrl, evidencePhotoUrl] : [evidenceUrl]) {
        try {
          const parsed = new URL(link);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            throw new Error("Unsupported protocol");
          }
        } catch {
          setAttendanceRequestError(
            "Every evidence entry must be a valid HTTP/HTTPS link set to public access, such as Google Drive, OneDrive, Dropbox, iCloud, or another public link.",
          );
          return;
        }
      }
      events.push({ eventId, evidenceType, evidenceUrl, ...(evidencePhotoUrl ? { evidencePhotoUrl } : {}), evidenceDateTimeConfirmed: true });
    }

    setIsSavingAttendanceRequest(true);
    setAttendanceRequestError("");
    try {
      const common = {
        honeypot,
        formStartedAt,
        schoolYearId,
        studentId: studentIdValue,
        name,
        yearLevel: attendanceRequestForm.yearLevel.trim(),
        college: attendanceRequestForm.college.trim(),
        program: attendanceRequestForm.program.trim(),
        institution: attendanceRequestForm.institution.trim(),
        note: attendanceRequestForm.note.trim(),
      };
      await createAttendanceRequest(attendanceRequestForm.noEventsAttended
        ? { ...common, requestType: "zero_attendance" }
        : { ...common, requestType: "event_review", events });

      if (lookup && searchedId && normalizeDisplayValue(searchedId) === normalizeDisplayValue(studentIdValue)) {
        try {
          const refreshedRequests = await getStudentAttendanceRequestStatus(searchedId);
          setLookup((current) =>
            current ? { ...current, attendanceRequests: refreshedRequests } : current,
          );
          setAttendanceRequestsLoadFailed(false);
        } catch (error) {
          setRequestStatusError(error instanceof Error ? error.message : "Unable to load request status.");
          setAttendanceRequestsLoadFailed(true);
        }
      }

      setAttendanceRequestDialogOpen(false);
      setAttendanceRequestForm(emptyAttendanceRequestForm);
      setAttendanceRequestEvents([]);
      setAttendanceRequestExcludedEventIds([]);
      toast.success(
        "Attendance request submitted. Check its status with your Student ID.",
      );
    } catch (requestError) {
      setAttendanceRequestError(
        requestError instanceof Error
          ? requestError.message
          : "Unable to submit attendance request.",
      );
    } finally {
      setIsSavingAttendanceRequest(false);
    }
  }

  async function handleZeroAttendanceSubmit() {
    const payload: ZeroAttendanceFinePayload = {
      studentId: zeroAttendanceForm.studentId.trim(),
      schoolYearId:
        zeroAttendanceForm.schoolYearId ||
        getLandingActiveSchoolYearId(schoolYears) ||
        undefined,
      name: zeroAttendanceForm.name.trim(),
      yearLevel: zeroAttendanceForm.yearLevel.trim(),
      college: zeroAttendanceForm.college.trim(),
      program: zeroAttendanceForm.program.trim(),
      institution: zeroAttendanceForm.institution.trim(),
    };

    if (!payload.studentId) {
      setZeroAttendanceError("Student ID is required.");
      return;
    }

    if (!payload.name) {
      setZeroAttendanceError("Name is required.");
      return;
    }

    if (!payload.yearLevel || !payload.college || !payload.program) {
      setZeroAttendanceError("Year level, college, and program are required.");
      return;
    }
    setIsSavingZeroAttendance(true);
    setZeroAttendanceError("");

    try {
      // Student submissions must be reviewed by officers; the direct zero-attendance
      // registration endpoint is reserved for authenticated administrators.
      if (!isAuthenticated()) {
        await createAttendanceRequest({
          requestType: "zero_attendance",
          honeypot,
          formStartedAt,
          studentId: payload.studentId,
          schoolYearId: payload.schoolYearId || "",
          name: payload.name,
          yearLevel: payload.yearLevel || "",
          college: payload.college || "",
          program: payload.program || "",
          institution: payload.institution || "",
        });
        setZeroAttendanceDialogOpen(false);
        setZeroAttendanceForm(emptyZeroAttendanceForm);
        toast.success("Declaration submitted for officer review. Check the status using your Student ID.");
        return;
      }
      const result = await registerZeroAttendanceFine(payload);

      if (!result?.attendanceRecord) {
        throw new Error("Unable to save zero attendance record.");
      }

      const [attendanceEvents, allAttendanceRecords, finalResults] =
        await Promise.all([
          listAttendanceEvents({
            schoolYearId: payload.schoolYearId,
            limit: 500,
            offset: 0,
          }).catch(() => [] as AttendanceEvent[]),
          listLandingAttendanceRecords().catch(() => [] as AttendanceRecord[]),
          listAttendanceFinalResults({
            schoolYearId: payload.schoolYearId,
            studentId: payload.studentId,
            limit: 100,
            offset: 0,
          }).catch(() => [] as AttendanceFinalResultRecord[]),
        ]);

      const savedZeroAttendanceRecord = {
        ...result.attendanceRecord,
        import_id: null,
        event_id: null,
        event_name: null,
        remarks: result.attendanceRecord.remarks || ZERO_ATTENDANCE_REMARK,
      } satisfies AttendanceRecord;
      const fine = normalizeManualAttendanceFineForDisplay(
        result.fine,
        savedZeroAttendanceRecord,
      );
      const attendanceRecord = {
        ...savedZeroAttendanceRecord,
        no_of_absences: Math.max(
          result.totalEvents,
          getRecordAbsenceCount(savedZeroAttendanceRecord),
          fine ? getFineAbsenceCount(fine) : 0,
        ),
      };
      const attendanceRecords = allAttendanceRecords.some(
        (record) => record.id === attendanceRecord.id,
      )
        ? allAttendanceRecords
        : [attendanceRecord, ...allAttendanceRecords];

      setStudentId(formatStudentIdInput(attendanceRecord.student_id));
      setSearchedId(attendanceRecord.student_id);
      setResultYearFilter(
        attendanceRecord.school_year_id ||
          payload.schoolYearId ||
          getLandingActiveSchoolYearId(schoolYears),
      );
      setLookup({
        attendance: [attendanceRecord],
        finalResults,
        attendanceEvents,
        attendanceRecords,
        schoolYears,
        fines: fine ? [fine] : [],
        fallbackFine: null,
        attendanceRequests: lookup?.attendanceRequests ?? [],
      });
      setZeroAttendanceDialogOpen(false);
      setResultDialogOpen(true);
    } catch (saveError) {
      setZeroAttendanceError(
        saveError instanceof Error
          ? saveError.message
          : "Unable to save zero attendance record.",
      );
    } finally {
      setIsSavingZeroAttendance(false);
    }
  }

  async function handleSearch(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSearching) return;

    if (!isValidStudentIdInput(studentId)) {
      setError(studentIdInputError(studentId) || "Enter your Student ID.");
      setLookup(null);
      setResultDialogOpen(false);
      setEventsDialogOpen(false);
      setRequiredEventsDialogOpen(false);
      setZeroAttendanceDialogOpen(false);
      return;
    }

    const cleanStudentId = normalizeStudentNumberKey(studentId);
    if (isPlaceholderStudentNumber(cleanStudentId)) {
      setError(placeholderStudentNumberMessage(cleanStudentId));setLookup(null);setResultDialogOpen(false);setEventsDialogOpen(false);setRequiredEventsDialogOpen(false);setZeroAttendanceDialogOpen(false);setAttendanceRequestDialogOpen(false);setDetailsCorrectionDialogOpen(false);return;
    }

    let completedWeight = 0;
    let attendanceRecordsWeight = 0;

    const updateProgress = (
      percent: number,
      message: string,
      detail: string,
    ) => {
      setSearchProgress({
        percent: Math.max(1, Math.min(100, Math.round(percent))),
        message,
        detail,
      });
    };

    const markProgressStepComplete = (
      weight: number,
      message: string,
      detail: string,
    ) => {
      completedWeight = Math.min(100, completedWeight + weight);
      updateProgress(Math.min(96, 2 + completedWeight * 0.94), message, detail);
    };

    const updateAttendanceRecordsProgress = (
      progress: LandingAttendanceRecordsPageProgress,
    ) => {
      const nextRecordsWeight = progress.isComplete
        ? 35
        : Math.min(
            31,
            Math.max(
              attendanceRecordsWeight,
              Math.round((progress.loadedRows / 50000) * 36),
            ),
          );

      if (nextRecordsWeight <= attendanceRecordsWeight) return;

      completedWeight += nextRecordsWeight - attendanceRecordsWeight;
      attendanceRecordsWeight = nextRecordsWeight;

      updateProgress(
        Math.min(92, 2 + completedWeight * 0.94),
        "Loading attendance history...",
        `${progress.loadedRows.toLocaleString()} attendance record/s checked from ${progress.pageCount} page/s.`,
      );
    };

    if (!isAuthenticated()) {
      setIsSearching(true);
      setError("");
      setAttendanceRequestsLoadFailed(false);
      setSearchedId(cleanStudentId);
      updateProgress(2, "Searching student records...", "Connecting to the server to check your attendance, fines, and events.");

      try {
        const records = await getPublicStudentRecords(cleanStudentId, (progress) => {
          updateProgress(progress.percent, progress.message, progress.detail);
        });
        if (!records) {
          updateProgress(88, "Checking attendance requests...", "Looking for any existing attendance requests.");
          const existingRequests = await getStudentAttendanceRequestStatus(cleanStudentId);
          if (existingRequests.length) {
            setLookup({
              profile: null,
              attendance: [],
              finalResults: [],
              attendanceEvents: [],
              attendanceRecords: [],
              schoolYears,
              fines: [],
              fallbackFine: null,
              attendanceRequests: existingRequests,
            });
            setResultYearFilter(getLandingActiveSchoolYearId(schoolYears));
            setAttendanceRequestsDialogOpen(true);
          } else {
            openZeroAttendanceRegistration(cleanStudentId);
          }
          return;
        }

        updateProgress(84, "Student records loaded...", "Preparing attendance, absences, fines, and event details.");
        const attendance = getUniqueDisplayAttendance([
          ...records.attendance,
          ...records.manualAttendance.map(manualAttendanceToLandingAttendanceRecord),
        ]);
        const fines = [
          ...records.fines,
          ...records.penaltyResults.map(penaltyResultToFineRecord),
        ];
        const schoolYearRows = records.schoolYears;
        const attendanceEvents = records.attendanceEvents;
        const attendanceRecords = records.collegeEventRecords;
        const finalResults = records.finalResults;

        updateProgress(88, "Checking attendance requests...", "Your student records are loaded. Checking request status.");
        const attendanceRequests = await getStudentAttendanceRequestStatus(cleanStudentId)
          .catch((error: unknown) => {
            setRequestStatusError(error instanceof Error ? error.message : "Unable to load request status.");
            setAttendanceRequestsLoadFailed(true);
            return [] as StudentAttendanceRequestStatus[];
          });

        updateProgress(94, "Preparing search result...", "Classifying attendance status and checking related fines.");
        const activeSchoolYearId = getLandingActiveSchoolYearId(schoolYearRows);
        const authoritativeAbsenceCount = finalResults
          .filter((result) => !activeSchoolYearId || result.school_year_id === activeSchoolYearId)
          .reduce((highest, result) => Math.max(highest, (Array.isArray(result.event_details) ? result.event_details.filter((event) => !event.attended).length : Number(result.total_absences || 0))), 0);
        const hasFinalDetails = finalResults.some((result) => (!activeSchoolYearId || result.school_year_id === activeSchoolYearId) && Array.isArray(result.event_details));
        const fallbackAbsenceCount = hasFinalDetails ? authoritativeAbsenceCount : Math.max(
          authoritativeAbsenceCount,
          getFallbackAbsenceCount(attendance, attendanceRecords, attendanceEvents, records.resolvedCollege ?? records.profile?.college, records.profile?.year_level),
        );
        // The private match-penalty route selects the greatest threshold <= absences.
        const matchingPenalty = records.penalties.reduce<PenaltyRecord | null>(
          (best, row) => row.no_of_absences <= fallbackAbsenceCount &&
            (!best || row.no_of_absences > best.no_of_absences) ? row : best,
          null,
        );
        const fallbackFine = fines.length === 0 && fallbackAbsenceCount > 0
          ? buildFallbackFine(cleanStudentId, attendance, fallbackAbsenceCount, matchingPenalty)
          : null;

        setSchoolYears(schoolYearRows);
        setResultYearFilter(activeSchoolYearId);
        setLookup({
          profile: records.profile,
          masterlist: records.masterlist,
          resolvedCollege: records.resolvedCollege,
          attendance,
          finalResults,
          attendanceEvents,
          attendanceRecords,
          schoolYears: schoolYearRows,
          fines,
          fallbackFine,
          attendanceRequests,
        });
        setZeroAttendanceDialogOpen(false);
        setResultDialogOpen(true);
        updateProgress(100, "Search complete.", "Attendance result is ready to review.");
      } catch (searchError) {
        setLookup(null);
        setResultDialogOpen(false);
        setEventsDialogOpen(false);
        setRequiredEventsDialogOpen(false);
        setZeroAttendanceDialogOpen(false);
        setError(searchError instanceof Error ? searchError.message : "Unable to search student records.");
      } finally {
        setIsSearching(false);
        setSearchProgress(INITIAL_PROGRESSIVE_LOAD_PROGRESS);
      }
      return;
    }

    setIsSearching(true);
    setError("");
    setZeroAttendanceError("");
    setAttendanceRequestsLoadFailed(false);
    setSearchedId(cleanStudentId);
    updateProgress(
      2,
      "Searching student records...",
      "Checking attendance, fines, events, and import history from the server.",
    );

    try {
      const attendancePromise = Promise.all([
        getStudentAttendanceRecords(cleanStudentId),
        listManualAttendanceRecords({
          studentId: cleanStudentId,
          limit: 500,
          offset: 0,
        }).catch(() => [] as ManualAttendanceRecord[]),
      ]).then(([attendance, manualAttendance]) => {
        const combinedAttendance = getUniqueDisplayAttendance([
          ...attendance.filter(r => !masterlistActive || r.masterlist_status !== "unmatched"),
          ...manualAttendance.filter(r => !masterlistActive || r.masterlist_status !== "unmatched").map(manualAttendanceToLandingAttendanceRecord),
        ]);

        markProgressStepComplete(
          25,
          "Student attendance loaded...",
          `${combinedAttendance.length.toLocaleString()} imported/manual attendance record/s matched this Student ID.`,
        );

        return combinedAttendance;
      });
      const finalResultsPromise = listAttendanceFinalResults({
        studentId: cleanStudentId,
        limit: 1000,
        offset: 0,
        includeMissedEvents: true,
        includeEventDetails: true,
      }).catch(() => [] as AttendanceFinalResultRecord[]);
      const finesPromise = getStudentFines(cleanStudentId).then((fines) => {
        markProgressStepComplete(
          20,
          "Student fines loaded...",
          `${fines.length.toLocaleString()} fine record/s matched this Student ID.`,
        );

        return fines;
      });
      const schoolYearsPromise = listSchoolYears()
        .then((schoolYearRows) => {
          markProgressStepComplete(
            5,
            "School years loaded...",
            `${schoolYearRows.length.toLocaleString()} school year/s checked for record segregation.`,
          );

          return schoolYearRows;
        })
        .catch(() => {
          markProgressStepComplete(
            5,
            "School years skipped...",
            "The search will continue using saved record dates.",
          );

          return [] as SchoolYearRecord[];
        });
      const attendanceEventsPromise = listAttendanceEvents({
        limit: 500,
        offset: 0,
      })
        .then((attendanceEvents) => {
          markProgressStepComplete(
            10,
            "Attendance events loaded...",
            `${attendanceEvents.length.toLocaleString()} event/s checked for matching records, college exemptions, and year level exemptions.`,
          );

          return attendanceEvents;
        })
        .catch(() => {
          markProgressStepComplete(
            10,
            "Attendance events skipped...",
            "The search will continue using the student attendance records.",
          );

          return [] as AttendanceEvent[];
        });
      const attendanceRequestsPromise = getStudentAttendanceRequestStatus(cleanStudentId)
        .then((requests) => {
          markProgressStepComplete(5, "Request status loaded...", `${requests.length.toLocaleString()} attendance request/s checked.`);
          return requests;
        })
        .catch((error: unknown) => {
          setRequestStatusError(error instanceof Error ? error.message : "Unable to load request status.");
          setAttendanceRequestsLoadFailed(true);
          markProgressStepComplete(5, "Request status unavailable...", "Attendance results will still be shown.");
          return [] as StudentAttendanceRequestStatus[];
        });

      const attendanceRecordsPromise = listLandingAttendanceRecords(
        updateAttendanceRecordsProgress,
      )
        .then((attendanceRecords) => {
          if (attendanceRecordsWeight < 35) {
            markProgressStepComplete(
              35 - attendanceRecordsWeight,
              "Attendance history loaded...",
              `${attendanceRecords.length.toLocaleString()} total attendance record/s checked for college-linked events.`,
            );
            attendanceRecordsWeight = 35;
          }

          return attendanceRecords;
        })
        .catch(() => {
          markProgressStepComplete(
            35 - attendanceRecordsWeight,
            "Attendance history skipped...",
            "The search will continue without the full attendance history.",
          );
          attendanceRecordsWeight = 35;

          return [] as AttendanceRecord[];
        });

      const [
        attendance,
        finalResults,
        fines,
        schoolYearRows,
        attendanceEvents,
        rawAttendanceRecords,
        attendanceRequests,
      ] = await Promise.all([
        attendancePromise,
        finalResultsPromise,
        finesPromise,
        schoolYearsPromise,
        attendanceEventsPromise,
        attendanceRecordsPromise,
        attendanceRequestsPromise,
      ]);

      const attendanceRecords = masterlistActive ? rawAttendanceRecords.filter(r=>r.masterlist_status!=="unmatched") : rawAttendanceRecords;
      setSchoolYears(schoolYearRows);

      updateProgress(
        98,
        "Preparing search result...",
        "Classifying attendance status and checking related fines.",
      );

      if (!attendance.length && !finalResults.length && !fines.length && !attendanceRequests.length) {
        updateProgress(
          100,
          "No saved student record found.",
          "Opening the zero-attendance registration form.",
        );
        openZeroAttendanceRegistration(cleanStudentId, schoolYearRows);
        return;
      }

      const activeSchoolYearId = getLandingActiveSchoolYearId(schoolYearRows);
      const authoritativeAbsenceCount = finalResults
        .filter(
          (result) =>
            !activeSchoolYearId || result.school_year_id === activeSchoolYearId,
        )
        .reduce(
          (highestAbsenceCount, result) =>
            Math.max(highestAbsenceCount, (Array.isArray(result.event_details) ? result.event_details.filter((event) => !event.attended).length : Number(result.total_absences || 0))),
          0,
        );
      const newestFinal = [...finalResults].sort((a,b)=>String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? "")))[0];
      const hasFinalDetails = finalResults.some((result) => (!activeSchoolYearId || result.school_year_id === activeSchoolYearId) && Array.isArray(result.event_details));
      const fallbackAbsenceCount = hasFinalDetails ? authoritativeAbsenceCount : Math.max(
        authoritativeAbsenceCount,
        getFallbackAbsenceCount(
          attendance,
          attendanceRecords,
          attendanceEvents,
          newestFinal?.college,
          newestFinal?.year_level,
        ),
      );
      const shouldBuildFallbackFine =
        fines.length === 0 && fallbackAbsenceCount > 0;
      const fallbackFine = shouldBuildFallbackFine
        ? buildFallbackFine(
            cleanStudentId,
            attendance,
            fallbackAbsenceCount,
            await resolveFallbackPenalty(fallbackAbsenceCount),
          )
        : null;

      setResultYearFilter(activeSchoolYearId);
      setLookup({
        masterlist: {active: masterlistActive, schoolYearId: null, onMasterlist: finalResults.length > 0},
        resolvedCollege: newestFinal?.college ?? undefined,
        attendance,
        finalResults,
        attendanceEvents,
        attendanceRecords,
        schoolYears: schoolYearRows,
        fines,
        fallbackFine,
        attendanceRequests,
      });
      setResultDialogOpen(true);
      setZeroAttendanceDialogOpen(false);
      updateProgress(
        100,
        "Search complete.",
        "Attendance result is ready to review.",
      );
    } catch (searchError) {
      setLookup(null);
      setResultDialogOpen(false);
      setEventsDialogOpen(false);
      setRequiredEventsDialogOpen(false);
      setZeroAttendanceDialogOpen(false);
      setError(
        searchError instanceof Error
          ? searchError.message
          : "Unable to search student records.",
      );
    } finally {
      setIsSearching(false);
      setSearchProgress(INITIAL_PROGRESSIVE_LOAD_PROGRESS);
    }
  }

  if (isCheckingSession) {
    return (
      <main className="photo-layout relative isolate flex min-h-svh items-center justify-center text-foreground">
        <PageBackground image={BACKGROUNDS.landing} overlay="medium" />
        <ThemeToggle />
        <LogoMark textClassName="text-2xl" />
      </main>
    );
  }

  return (
    <main className="photo-layout relative isolate min-h-svh w-full min-w-0 max-w-full text-foreground">
      <PageBackground image={BACKGROUNDS.landing} overlay="strong" mobileOverlay="light" objectPosition="center 36%" />
      <section className="relative isolate overflow-hidden border-b">
        <div className="pointer-events-none absolute inset-0 -z-10 bg-linear-to-b from-background/0 via-background/5 to-background/20 sm:from-background/0 sm:via-background/10 sm:to-background/25 dark:from-background/5 dark:via-background/10 dark:to-background/28 dark:sm:from-background/5 dark:sm:via-background/12 dark:sm:to-background/30" />
        <div className="mx-auto min-h-svh w-full min-w-0 max-w-400 px-4 py-6 sm:px-6 lg:px-8">
          <header className="flex flex-wrap items-center justify-between gap-3 py-4">
            <a href="/" className="inline-flex drop-shadow-sm">
              <LogoMark textClassName="text-2xl text-shadow-[0_1px_8px_rgba(255,255,255,0.9)] dark:text-shadow-[0_2px_8px_rgba(0,0,0,0.9)]" />
            </a>
            <div className="flex items-center gap-3">
              <ThemeToggle />
              <Button
                asChild
                variant="outline"
                className="min-h-11 rounded-xl px-5 py-2 text-sm font-bold"
              >
                <Link to="/login">SSG Login</Link>
              </Button>
            </div>
          </header>

          <div className="mx-auto w-full min-w-0 max-w-4xl py-8 text-center sm:py-10 lg:py-14">
            <h1 className="mx-auto max-w-4xl text-[clamp(1.6rem,7vw,2.2rem)] font-black leading-tight tracking-tight text-shadow-[0_1px_9px_rgba(245,247,255,0.95),0_0_20px_rgba(245,247,255,0.8)] sm:text-5xl dark:text-shadow-[0_2px_10px_rgba(0,0,0,0.95),0_0_24px_rgba(0,0,0,0.8)] lg:text-6xl">
              Check your attendance, absences, and fines.
            </h1>

            <form
              onSubmit={handleSearch}
              className="mx-auto mt-8 grid w-full max-w-3xl gap-3 rounded-3xl border bg-card/90 p-3 text-left shadow-xl shadow-black/5 backdrop-blur-sm sm:grid-cols-2"
            >
              <label className="sr-only" htmlFor="student-id-search">
                Student ID
              </label>
              <Input
                id="student-id-search"
                value={studentId}
                onChange={(event) => setStudentId(formatStudentIdInput(event.target.value))}
                placeholder="Enter Student ID (e.g. TC-23-A-00427)"
                maxLength={20}
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                inputMode="text"
                aria-invalid={!!studentId && !isValidStudentIdInput(studentId)}
                aria-describedby="student-id-search-error"
                className={`${textInputClassName} sm:col-span-2`}
              />
              {studentIdInputError(studentId) && (
                <p id="student-id-search-error" role="alert" className="text-xs font-semibold text-red-600 dark:text-red-400 sm:col-span-2">{studentIdInputError(studentId)}</p>
              )}
              <label aria-hidden="true" className="absolute -left-2500 top-auto">
                Leave this field blank
                <input tabIndex={-1} autoComplete="off" name="contact_website" value={honeypot}
                  onChange={(event) => setHoneypot(event.target.value)} />
              </label>
              <Button
                type="submit"
                disabled={isSearching || !isValidStudentIdInput(studentId)}
                className="min-h-12 w-full rounded-2xl px-6 py-3 text-sm font-black sm:col-span-2"
              >
                {isSearching ? "Checking..." : "Check Records"}
              </Button>
            </form>

            {isSearching ? (
              <div role="status" aria-live="polite" className="mx-auto mt-4 w-full max-w-3xl space-y-2 rounded-2xl border bg-card/90 p-4 text-left shadow-sm backdrop-blur-sm">
                <div className="flex items-center justify-between gap-3 text-xs font-black text-muted-foreground">
                  <span className="min-w-0 truncate max-lg:overflow-visible max-lg:whitespace-normal max-lg:text-clip max-lg:wrap-anywhere">
                    {searchProgress.message || "Searching student records..."}
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {`${searchProgressPercent}%`}
                  </span>
                </div>
                <Progress value={searchProgressPercent} />
                <p className="text-xs font-semibold leading-5 text-muted-foreground">
                  {searchProgress.detail ||
                    "Checking attendance records, events, and fines from the server."}
                </p>
              </div>
            ) : null}

            {error ? (
              <div className="mx-auto mt-4 max-w-3xl rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-left text-sm font-semibold text-red-700 dark:border-red-900/60 dark:bg-red-950/35 dark:text-red-300">
                {error}
              </div>
            ) : null}

            <div className="mx-auto mt-8 w-full max-w-5xl rounded-3xl border bg-card/90 p-4 text-left shadow-xl shadow-black/5 backdrop-blur-sm sm:p-6">
              <div className="flex flex-col gap-2 text-center sm:text-left">
                <p className="text-sm font-bold uppercase tracking-wide text-muted-foreground">
                  Quick access services
                </p>
                <h2 className="text-2xl font-black tracking-tight sm:text-3xl">
                  Helpful links for officers, students, and researchers
                </h2>
                <p className="text-sm leading-7 text-muted-foreground sm:text-base">
                  Access the scanner, generate student QR codes, or open the
                  thesis survey and statistics service.
                </p>
              </div>

              <div className="mt-5 grid gap-4 md:grid-cols-3">
                {LANDING_RESOURCE_LINKS.map((resource) => (
                  <article
                    key={resource.href}
                    className="flex h-full flex-col rounded-2xl border bg-background p-5 shadow-sm"
                  >
                    <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
                      {resource.audience}
                    </p>
                    <h3 className="mt-2 text-lg font-black">
                      {resource.title}
                    </h3>
                    <p className="mt-2 flex-1 text-sm leading-6 text-muted-foreground">
                      {resource.description}
                    </p>
                    <Button
                      asChild
                      className="mt-5 min-h-11 w-full rounded-xl px-4 py-2 text-sm font-black"
                    >
                      <a
                        href={resource.href}
                        target={resource.download ? undefined : "_blank"}
                        rel={resource.download ? undefined : "noreferrer"}
                        download={resource.download ? true : undefined}
                      >
                        {resource.cta}
                      </a>
                    </Button>
                  </article>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      <Dialog
        open={Boolean(lookup) && resultDialogOpen}
        onOpenChange={(open) => {
          if (
            !open &&
            (eventsDialogOpen ||
              requiredEventsDialogOpen ||
              attendanceRequestsDialogOpen ||
              attendanceRequestDialogOpen ||
              detailsCorrectionDialogOpen)
          ) {
            return;
          }
          setResultDialogOpen(open);
        }}
      >
        <DialogContent
          onCloseAutoFocus={(event) => event.preventDefault()}
          className={`${landingDialogContentClassName} sm:max-w-6xl`}
        >
          <DialogHeader className={landingDialogHeaderClassName}>
            <DialogTitle>
              Search result for Student ID: {searchedId}
            </DialogTitle>
            <DialogDescription>
              Review this student's attendance and fine information for the selected school year.
            </DialogDescription>
          </DialogHeader>

          {lookup ? (
            <section className="space-y-6">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
                <div>
                  <p className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                    Search result / {selectedYearLabel}
                  </p>
                  <h2 className="wrap-break-word text-2xl font-black sm:text-3xl">
                    Student ID: {searchedId}
                  </h2>
                  <div className="mt-2 space-y-1 wrap-break-word text-base font-semibold text-muted-foreground">
                    <p>Course: {displayedFinalResult?.program || lookup?.profile?.course || displayedAttendance[0]?.program || "—"}</p>
                    <p>Year level: {displayedFinalResult?.year_level || lookup?.profile?.year_level || displayedAttendance[0]?.year_level || "—"}</p>
                    <p>College: {displayedFinalResult?.college || lookup?.profile?.college || displayedAttendance[0]?.college || "—"}</p>
                  </div>
                </div>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center lg:justify-end">
                  <SchoolYearBadge label={selectedYearLabel} />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
                <div
                  className={`rounded-2xl border px-5 py-4 ${resultClassificationClassName}`}
                >
                  <p className="text-xs font-bold uppercase">Classification</p>
                  <p className="text-2xl font-black">{resultClassification}</p>
                </div>
                <div className="rounded-2xl border bg-card px-5 py-4">
                  <p className="text-xs font-bold uppercase text-muted-foreground">
                    Total absences
                  </p>
                  <p className="text-2xl font-black">{totalAbsencesLabel}</p>
                  {fallbackFineActive ? (
                    <p className="mt-1 text-xs font-semibold text-muted-foreground">
                      Computed from the configured penalty table.
                    </p>
                  ) : null}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!attendedEvents.length}
                  onClick={() => setEventsDialogOpen(true)}
                  className="min-h-24 min-w-0 rounded-2xl border-sky-300 bg-sky-50 px-3 py-4 text-center text-xs font-black leading-tight text-sky-800 whitespace-normal hover:bg-sky-100 sm:text-sm dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200 dark:hover:bg-sky-950/70"
                >
                  View Events
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleLookupAttendanceRequestReview}
                  className="min-h-24 min-w-0 rounded-2xl border-amber-300 bg-amber-50 px-3 py-4 text-center text-xs font-black leading-tight text-amber-900 whitespace-normal hover:bg-amber-100 sm:text-sm dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200 dark:hover:bg-amber-950/70"
                >
                  Attendance Review
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleLookupDetailsCorrection}
                  className="min-h-24 min-w-0 rounded-2xl border-violet-300 bg-violet-50 px-3 py-4 text-center text-xs font-black leading-tight text-violet-800 whitespace-normal hover:bg-violet-100 sm:text-sm dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-200 dark:hover:bg-violet-950/70"
                >
                  Details Correction
                </Button>
              </div>

              {rejectedAttendanceRequestCount > 0 ? (
                <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
                  {rejectedAttendanceRequestCount} request{rejectedAttendanceRequestCount === 1 ? "" : "s"} rejected. Open Attendance Requests to review.
                </div>
              ) : null}

              <Button
                  type="button"
                  variant="outline"
                  onClick={() => setAttendanceRequestsDialogOpen(true)}
                  className="min-h-12 w-full flex-wrap justify-between gap-2 rounded-2xl border-teal-300 bg-teal-50 px-4 py-2 text-sm font-black text-teal-900 whitespace-normal hover:bg-teal-100 sm:w-auto dark:border-teal-800 dark:bg-teal-950/40 dark:text-teal-200 dark:hover:bg-teal-950/70"
                >
                  <span className="shrink-0">Attendance Requests</span>
                  {displayedAttendanceRequests.length > 0 ? (
                    <span className="flex flex-wrap items-center justify-end gap-1.5">
                      {pendingAttendanceRequestCount > 0 ? (
                        <span
                          className={`inline-flex items-center justify-center rounded-full border px-2.5 py-1 text-xs font-black ${attendanceRequestStatusBadgeClass("pending")}`}
                        >
                          {pendingAttendanceRequestCount} pending
                        </span>
                      ) : null}
                      {approvedAttendanceRequestCount > 0 ? (
                        <span
                          className={`inline-flex items-center justify-center rounded-full border px-2.5 py-1 text-xs font-black ${attendanceRequestStatusBadgeClass("approved")}`}
                        >
                          {approvedAttendanceRequestCount} approved
                        </span>
                      ) : null}
                      {rejectedAttendanceRequestCount > 0 ? (
                        <span
                          className={`inline-flex items-center justify-center rounded-full border px-2.5 py-1 text-xs font-black ${attendanceRequestStatusBadgeClass("rejected")}`}
                        >
                          {rejectedAttendanceRequestCount} rejected
                        </span>
                      ) : null}
                    </span>
                  ) : null}
                </Button>

              {pendingAttendanceMessage(resultClassification) ? <div className="rounded-3xl border border-amber-200 bg-amber-50 p-5 text-sm font-semibold text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">{pendingAttendanceMessage(resultClassification)}</div> : null}
              {!pendingAttendanceMessage(resultClassification) && resultClassification !== "Zero attendance" &&
              resultClassification !== "No attendance record" &&
              requiredEventCount > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setRequiredEventsDialogOpen(true)}
                  className={`min-h-0 w-full justify-start whitespace-normal rounded-3xl p-5 text-left text-sm font-semibold ${
                    resultClassification === "Perfect attendance"
                      ? "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 hover:text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300 dark:hover:bg-emerald-950/50"
                      : "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100 hover:text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300 dark:hover:bg-amber-950/50"
                  }`}
                >
                  <span>
                    {resultClassification === "Perfect attendance" ? (
                      <>
                        You attended all {requiredEventCount} required {requiredEventCount === 1 ? "event" : "events"} for {selectedYearLabel}.
                      </>
                    ) : (
                      <>
                        You attended {Math.max(0, requiredEventCount - totalAbsences)} of {requiredEventCount} required {requiredEventCount === 1 ? "event" : "events"} ({totalAbsences} missed).
                      </>
                    )}{" "}
                    <span className="font-black underline underline-offset-2">
                      View events →
                    </span>
                  </span>
                </Button>
              ) : null}

              {resultClassification === "Zero attendance" ? (
                <div className="rounded-3xl border border-red-200 bg-red-50 p-5 text-sm font-semibold text-red-700 dark:border-red-900/60 dark:bg-red-950/35 dark:text-red-300">
                  Zero attendance record found. This student has been recorded
                  with no attended events and the related fine is shown below.
                </div>
              ) : null}

              {fallbackFineActive ? (
                <div className="rounded-3xl border border-amber-200 bg-amber-50 p-5 text-sm font-semibold text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/35 dark:text-amber-200">
                  No saved fine record was returned. A computed fine is
                  shown using the configured penalty table.
                </div>
              ) : null}

              <div className="grid gap-6 lg:grid-cols-2">
                <div className="rounded-3xl border bg-card p-4 shadow-sm sm:p-6">
                  <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <h3 className="text-xl font-black">Absent Events</h3>
                    <span className="rounded-full bg-muted px-3 py-1 text-xs font-bold text-muted-foreground">
                      {absentEvents.length} event/s
                    </span>
                  </div>

                  {absentEvents.length ? (
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                      {absentEvents.map((eventSummary, index) => (
                        <article
                          key={eventSummary.key}
                          className="min-w-0 rounded-2xl border bg-background p-4"
                        >
                          <div className="flex min-w-0 gap-3">
                            <span className="flex size-9 shrink-0 items-center justify-center rounded-full border bg-card text-sm font-black">
                              {index + 1}
                            </span>
                            <div className="min-w-0">
                              <p className="wrap-break-word font-black">
                                {eventSummary.eventName}
                              </p>
                            </div>
                          </div>
                        </article>
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-dashed bg-background p-6 text-center text-sm font-semibold text-muted-foreground">
                      No absent events found for this Student ID.
                    </div>
                  )}
                </div>

                <div className="rounded-3xl border bg-card p-4 shadow-sm sm:p-6">
                  <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <h3 className="text-xl font-black">Fines</h3>
                    <span className="rounded-full bg-muted px-3 py-1 text-xs font-bold text-muted-foreground">
                      {displayedFines.length} record/s
                    </span>
                  </div>

                  {displayedFines.length ? (
                    <div className="space-y-3">
                      {displayedFines.map((fine) => (
                        <article
                          key={fine.id}
                          className="rounded-2xl border bg-background p-4"
                        >
                          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <p className="wrap-break-word text-sm font-black">
                                  {fine.prescribed_penalty}
                                </p>
                                {isZeroAttendanceFine(fine) ? (
                                  <span className="rounded-full border border-red-200 bg-red-50 px-3 py-1 text-xs font-bold uppercase text-red-700 dark:border-red-900/60 dark:bg-red-950/35 dark:text-red-300">
                                    Zero attendance
                                  </span>
                                ) : null}
                              </div>
                              <p className="mt-1 text-xs text-muted-foreground">
                                Total:{" "}
                                {formatAbsenceCount(
                                  getDisplayedFineAbsenceCount(
                                    fine,
                                    totalAbsences,
                                    hasZeroAttendanceForDisplay,
                                  ),
                                  isFallbackFine(fine) &&
                                    getFineAbsenceCount(fine) >= 10,
                                )}
                                {isFallbackFine(fine) ? " • computed" : ""}
                              </p>
                            </div>
                          </div>
                        </article>
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-dashed bg-background p-6 text-center text-sm font-semibold text-muted-foreground">
                      No fine record found.
                    </div>
                  )}
                </div>
              </div>

              <DialogFooter className={landingDialogFooterClassName}>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setResultDialogOpen(false)}
                  className="min-h-11 w-full rounded-xl font-black sm:w-auto sm:min-w-28"
                >
                  Close
                </Button>
              </DialogFooter>
            </section>
          ) : null}
        </DialogContent>
      </Dialog>

      <ZeroAttendanceRegistrationDialog
        open={zeroAttendanceDialogOpen && !masterlistActive && !masterlistStatusLoading}
        onOpenChange={(open) => {
          if (!open && attendanceRequestDialogOpen) return;
          setZeroAttendanceDialogOpen(open);
        }}
        form={zeroAttendanceForm}
        schoolYears={schoolYears}
        error={zeroAttendanceError}
        isSaving={isSavingZeroAttendance}
        onFieldChange={handleZeroAttendanceFieldChange}
        onRequestReview={handleZeroAttendanceRequestReview}
        onSubmit={handleZeroAttendanceSubmit}
      />

      <DetailsCorrectionDialog
        open={detailsCorrectionDialogOpen}
        onOpenChange={setDetailsCorrectionDialogOpen}
        form={detailsCorrectionForm}
        error={detailsCorrectionError}
        isSaving={isSavingDetailsCorrection}
        onFieldChange={handleDetailsCorrectionFieldChange}
        onSubmit={handleDetailsCorrectionSubmit}
      />

      <Dialog
        open={attendanceRequestsDialogOpen}
        onOpenChange={(open) => {
          if (
            !open &&
            (attendanceRequestDialogOpen || detailsCorrectionDialogOpen)
          ) {
            return;
          }
          setAttendanceRequestsDialogOpen(open);
        }}
      >
        <DialogContent
          className={`${landingDialogContentClassName} sm:max-w-3xl`}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <DialogHeader className={landingDialogHeaderClassName}>
            <DialogTitle>Attendance Requests</DialogTitle>
            <DialogDescription>
              Review the status and reviewer notes of attendance requests for {selectedYearLabel}.
            </DialogDescription>
          </DialogHeader>

          <div className="min-w-0 space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-muted px-3 py-1 text-xs font-bold text-muted-foreground">
                {attendanceRequestsLoadFailed ? "Request count unavailable" : `${displayedAttendanceRequests.length} request/s`}
              </span>
              {pendingAttendanceRequestCount > 0 ? (
                <span
                  className={`rounded-full border px-3 py-1 text-xs font-black ${attendanceRequestStatusBadgeClass("pending")}`}
                >
                  {pendingAttendanceRequestCount} pending
                </span>
              ) : null}
              {approvedAttendanceRequestCount > 0 ? (
                <span
                  className={`rounded-full border px-3 py-1 text-xs font-black ${attendanceRequestStatusBadgeClass("approved")}`}
                >
                  {approvedAttendanceRequestCount} approved
                </span>
              ) : null}
              {rejectedAttendanceRequestCount > 0 ? (
                <span
                  className={`rounded-full border px-3 py-1 text-xs font-black ${attendanceRequestStatusBadgeClass("rejected")}`}
                >
                  {rejectedAttendanceRequestCount} rejected
                </span>
              ) : null}
            </div>

            {attendanceRequestsLoadFailed ? (
              <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                <p>{requestStatusError || "Couldn't load request status."}</p>
                <Button type="button" variant="outline" className="mt-2" disabled={requestStatusRetrying || !searchedId} onClick={async () => {
                  const studentId = searchedId;
                  setRequestStatusRetrying(true);
                  try {
                    const rows = await getStudentAttendanceRequestStatus(studentId);
                    if (statusStudentRef.current !== studentId) return;
                    setLookup(current => current ? { ...current, attendanceRequests: rows } : current);
                    setAttendanceRequestsLoadFailed(false);
                    setRequestStatusError("");
                  } catch (error) {
                    if (statusStudentRef.current !== studentId) return;
                    setRequestStatusError(error instanceof Error ? error.message : "Unable to load request status.");
                  } finally { setRequestStatusRetrying(false); }
                }}>{requestStatusRetrying ? "Checking status…" : "Retry request status"}</Button>
              </div>
            ) : null}

            {displayedAttendanceRequests.length ? (
              <div className="grid gap-4 md:grid-cols-2">
                {displayedAttendanceRequests.map((request) => (
                  <article key={request.id} className="min-w-0 rounded-2xl border bg-background p-4">
                    <div className="flex flex-col gap-3">
                      <div className="min-w-0">
                        <p className="wrap-break-word font-black">
                          {request.school_year_name} / {request.semester}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Submitted {formatDate(request.created_at)}
                          {request.reviewed_at ? ` • Reviewed ${formatDate(request.reviewed_at)}` : ""}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex w-fit rounded-full border bg-muted px-3 py-1 text-xs font-black uppercase text-muted-foreground">
                          {request.request_type === "details_correction"
                            ? "Details Correction"
                            : request.request_type === "zero_attendance"
                              ? "No-Participation Review"
                              : "Event Review"}
                        </span>
                        <span
                          className={`inline-flex w-fit rounded-full border px-3 py-1 text-xs font-black uppercase ${attendanceRequestStatusBadgeClass(request.status)}`}
                        >
                          {request.status}
                        </span>
                      </div>
                    </div>

                    {request.status === "approved" && request.request_type === "event_review" ? (
                      <div className="mt-4 space-y-2 rounded-xl border bg-muted/40 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-bold uppercase text-muted-foreground">Approved events</p>
                          {request.approved_events ? (
                            <span className="text-xs font-semibold text-muted-foreground">{request.approved_events.length} event/s</span>
                          ) : null}
                        </div>
                        {request.approved_events?.length ? (
                          <ul className="space-y-2">
                            {request.approved_events.map((event, index) => (
                              <li key={event.event_id ?? `${event.event_name}-${index}`} className="flex items-start gap-2 rounded-lg border bg-background px-3 py-2 text-sm font-semibold">
                                <span className="shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true">✓</span>
                                <span className="min-w-0 wrap-break-word">{event.event_name}</span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-sm text-muted-foreground">Approved event details are unavailable.</p>
                        )}
                      </div>
                    ) : null}
                    <p className="mt-4 text-sm font-semibold text-muted-foreground">
                      Evidence and private request details are available to authorized officers.
                    </p>

                    {request.review_note ? (
                      <div className="mt-4 rounded-xl border bg-muted/40 p-3">
                        <p className="text-xs font-bold uppercase text-muted-foreground">Reviewer's note</p>
                        <p className="mt-2 whitespace-pre-wrap wrap-break-word text-sm">{request.review_note}</p>
                      </div>
                    ) : request.status === "rejected" ? (
                      <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
                        No reason was provided. Please contact your college officer.
                      </div>
                    ) : null}

                    <div className="mt-4 flex flex-col gap-3">
                      <p className="text-sm font-semibold text-muted-foreground">
                        {request.status === "approved"
                          ? request.request_type === "details_correction"
                            ? "Your corrected details have been applied."
                            : request.request_type === "zero_attendance"
                              ? "Your no-participation declaration has been recorded."
                              : "Your event review was approved. Attendance totals reflect completed processing and any subsequent officer corrections."
                          : request.status === "pending"
                            ? "Waiting for review."
                            : request.review_note
                              ? "This request was rejected. Review the note and submit a corrected request."
                              : "This request was rejected. Contact your college officer before submitting a corrected request."}
                      </p>
                      {request.status === "rejected" ? (
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => {
                            if (request.request_type === "details_correction") {
                              handleLookupDetailsCorrection();
                            } else {
                              handleLookupAttendanceRequestReview();
                            }
                          }}
                          className="min-h-11 w-full rounded-xl sm:w-auto"
                        >
                          New Request
                        </Button>
                      ) : null}
                    </div>
                  </article>
                ))}
              </div>
            ) : !attendanceRequestsLoadFailed ? (
              <div className="rounded-2xl border border-dashed bg-background p-6 text-center text-sm font-semibold text-muted-foreground">
                No attendance requests for this school year.
              </div>
            ) : null}
          </div>

          <DialogFooter className={landingDialogFooterClassName}>
            <Button
              type="button"
              variant="outline"
              onClick={() => setAttendanceRequestsDialogOpen(false)}
              className="min-h-11 w-full rounded-xl font-black sm:w-auto sm:min-w-28"
            >
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AttendanceRequestDialog
        masterlistActive={masterlistActive}
        open={attendanceRequestDialogOpen}
        onOpenChange={setAttendanceRequestDialogOpen}
        form={attendanceRequestForm}
        schoolYears={schoolYears}
        events={attendanceRequestEvents}
        excludedEventIds={attendanceRequestExcludedEventIds}
        error={attendanceRequestError}
        isSaving={isSavingAttendanceRequest}
        isLoadingEvents={isLoadingAttendanceRequestEvents}
        onFieldChange={handleAttendanceRequestFieldChange}
        onToggleEvent={handleAttendanceRequestEventToggle}
        onNoEventsAttendedChange={handleNoEventsAttendedChange}
        onEvidenceChange={handleAttendanceRequestEvidenceChange}
        onEvidenceTypeChange={handleAttendanceRequestEvidenceTypeChange}
        onEvidencePhotoChange={handleAttendanceRequestEvidencePhotoChange}
        onEvidenceDateTimeConfirmedChange={handleAttendanceRequestEvidenceDateTimeConfirmedChange}
        onSubmit={handleAttendanceRequestSubmit}
      />

      <RequiredEventsDialog
        open={requiredEventsDialogOpen}
        onOpenChange={setRequiredEventsDialogOpen}
        studentId={searchedId}
        studentName={isAuthenticated() ? studentDisplayName : ""}
        events={requiredEvents}
        absentEvents={absentEvents}
        requiredEventCount={requiredEventCount}
        classification={resultClassification}
      />

      <StudentAttendedEventsDialog
        open={eventsDialogOpen}
        onOpenChange={setEventsDialogOpen}
        studentId={searchedId}
        studentName={isAuthenticated() ? studentDisplayName : ""}
        events={attendedEvents}
      />
    </main>
  );
}

