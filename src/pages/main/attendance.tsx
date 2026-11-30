import CustomScopePreview from "../../components/custom-scope-preview";
import { listMaintenanceJobs, runMaintenanceJob, type MaintenanceJob } from "../../api/maintenanceJobs";
import { listMasterlist, type MasterlistProgress, type MasterlistRow } from "../../api/masterlist";
import { isDatabaseBusy } from "../../api/http";
import { useMasterlistStatus } from "../../lib/use-masterlist-status";
import { isPlaceholderStudentNumber, normalizeStudentNumberKey } from "../../lib/student-number";
import { Badge } from "../../components/ui/badge";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, DragEvent, SyntheticEvent } from "react";
import { toast } from "sonner";
import { Loader2, Minus, Plus } from "lucide-react";
import { getStoredUser } from "../../api/auth";
import { markRepositorySync, restoreRepositoryUploadedStatus } from "../../api/repositorySync";
import type { RepositoryAttendanceReview } from "../../api/repositorySync";

import {
  getAcceptedAttendanceFileTypes,
  deleteAttendanceImport,
  getAttendanceImportDeleteImpact,
  deleteAttendanceFinalResultsByIds,
  listAllAttendanceFinalResults,
  listAllAttendanceRecords,
  listAllManualAttendanceRecords,
  listAttendanceEvents,
  listAttendanceFinalResults,
  listAttendanceImports,
  previewAttendanceFile,
  refreshAttendanceFinalResults,
  saveAttendanceFile,
  updateAttendanceFinalResultProfile,
  updateStudentEventAttendancesWithProgress,
  updateAttendanceRecord,
} from "../../api/attendance";
import type {
  AttendanceEvent,
  AttendanceEventMergeCandidate,
  AttendanceFinalResultRecord,
  AttendanceImportDeleteImpact,
  AttendanceImportProgress,
  StudentEventAttendanceProgress,
  StudentEventAttendanceChange,
  AttendanceImportReconciliation,
  AttendanceImportRecord,
  AttendanceRecord,
  ParsedAttendanceRow,
  AttendanceRowEventAssignment,
  AttendanceFinalResultProfileField,
  ManualAttendanceInput,
  ManualAttendanceRecord,
} from "../../api/attendance";
import {
  ALL_SCHOOL_YEARS_VALUE,
  getActiveSchoolYearId,
  getSchoolYearLabel,
  getSchoolYearRecordLabel,
  listSchoolYears,
} from "../../api/schoolYears";
import type { SchoolYearRecord } from "../../api/schoolYears";
import { ActionMenu } from "../../components/action-menu";
import { CollegeSelectDialog } from "../../components/college-select-dialog";
import { ProtectedDeleteDialog } from "../../components/protected-delete-dialog";
import { SortSelect } from "../../components/sort-select";
import { LoadingStatus } from "../../components/loading-status";
import type { LoadingStatusStep } from "../../components/loading-status";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { DateTimePicker } from "../../components/ui/date-time-picker";
import { FilePicker } from "../../components/ui/file-picker";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Progress } from "../../components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { sortByDate, useSortOrderSearchParam } from "../../lib/sort";
import type { SortOrder } from "../../lib/sort";
import { isCollegeExemptFromEvent, normalizeCollegeKey, QR_CODE_COLLEGE_OPTIONS } from "../../lib/colleges";
import {
  getYearLevelLabel,
  isYearLevelExemptFromEvent,
  normalizeYearLevelKey,
} from "../../lib/year-levels";

const ALL_YEARS_VALUE = ALL_SCHOOL_YEARS_VALUE;
const CUSTOM_UPLOAD_EVENT_VALUE = "__custom_upload_event__";
const FILE_UPLOAD_EVENT_VALUE = "__file_upload_event__";

type UploadFormState = {
  college: string;
  schoolYearId: string;
  eventId: string;
  eventName: string;
  eventStartAt: string;
  eventEndAt: string;
};

type FinalResultFormState = {
  id: string;
  originalStudentId: string;
  schoolYearId: string;
  studentId: string;
  name: string;
  yearLevel: string;
  college: string;
  program: string;
  institution: string;
  totalAbsences: string;
  latestScannedAt: string;
  remarks: string;
};

type FinalResultSaveField =
  | AttendanceFinalResultProfileField
  | "totalAbsences"
  | "latestScannedAt"
  | "remarks";

type AttendancePageLoadProgress = {
  progress: number;
  detail: string;
  steps: LoadingStatusStep[];
};

type FinalResultSaveProgress = AttendancePageLoadProgress & {
  title: string;
};

type StudentEventUpdateStage =
  | StudentEventAttendanceProgress["stage"]
  | "refreshing_student"
  | "refreshing_page"
  | "finished";

type StudentEventUpdateStatus = {
  stage: StudentEventUpdateStage;
  percent: number;
  message: string;
  eventName: string;
  action: "Adding" | "Removing" | "Updating";
};

const STUDENT_EVENT_UPDATE_STEPS: Array<{
  stage: StudentEventUpdateStage;
  label: string;
}> = [
  { stage: "validating", label: "Validate request" },
  { stage: "waiting_for_lock", label: "Acquire database lock" },
  { stage: "checking_student", label: "Verify student and year" },
  { stage: "checking_event", label: "Check event eligibility" },
  { stage: "saving_override", label: "Save attendance correction" },
  { stage: "refreshing_final_results", label: "Update attendance totals" },
  { stage: "refreshing_penalties", label: "Update penalties" },
  { stage: "committing", label: "Commit database transaction" },
  { stage: "refreshing_student", label: "Reload student events" },
  { stage: "refreshing_page", label: "Reload attendance table" },
];

function getStudentEventUpdateSteps(stage: StudentEventUpdateStage): LoadingStatusStep[] {
  const currentIndex = stage === "completed"
    ? STUDENT_EVENT_UPDATE_STEPS.findIndex((step) => step.stage === "refreshing_student")
    : stage === "finished"
      ? STUDENT_EVENT_UPDATE_STEPS.length
      : STUDENT_EVENT_UPDATE_STEPS.findIndex((step) => step.stage === stage);

  return STUDENT_EVENT_UPDATE_STEPS.map((step, index): LoadingStatusStep => ({
    label: step.label,
    status: index < currentIndex ? "done" : index === currentIndex ? "loading" : "pending",
  }));
}

type StudentSourceRecordBundle = {
  studentId: string;
  schoolYearId: string;
  uploaded: AttendanceRecord[];
  manual: ManualAttendanceRecord[];
};

const emptyStudentSourceRecordBundle: StudentSourceRecordBundle = {
  studentId: "",
  schoolYearId: "",
  uploaded: [],
  manual: [],
};

const emptyUploadForm: UploadFormState = {
  college: "",
  schoolYearId: "",
  eventId: "",
  eventName: "",
  eventStartAt: "",
  eventEndAt: "",
};

const emptyFinalResultForm: FinalResultFormState = {
  id: "",
  originalStudentId: "",
  schoolYearId: "",
  studentId: "",
  name: "",
  yearLevel: "",
  college: "",
  program: "",
  institution: "",
  totalAbsences: "0",
  latestScannedAt: "",
  remarks: "",
};

const FINAL_RESULT_PROFILE_SAVE_FIELDS: AttendanceFinalResultProfileField[] = [
  "studentId",
  "name",
  "yearLevel",
  "college",
  "program",
  "institution",
];

const FINAL_RESULT_SOURCE_SAVE_FIELDS: FinalResultSaveField[] = [
  "totalAbsences",
  "latestScannedAt",
  "remarks",
];

const FINAL_RESULT_SAVE_FIELD_LABELS: Record<FinalResultSaveField, string> = {
  studentId: "Student ID",
  name: "Name",
  yearLevel: "Year level",
  college: "College",
  program: "Program",
  institution: "Institution",
  totalAbsences: "Total absences",
  latestScannedAt: "Date",
  remarks: "Remarks",
};

function formatDateTime(value?: string | null) {
  if (!value) return "—";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";

  return new Intl.DateTimeFormat(undefined, {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function getPhilippineDateTimeParts(date: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return Object.fromEntries(parts.map((part) => [part.type, part.value]));
}

function formatDateTimeInputValue(value?: string | null) {
  if (!value) return "";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  const parts = getPhilippineDateTimeParts(date);
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

function matchesDateRange(
  value: string | null | undefined,
  fromDate: string,
  toDate: string,
) {
  if (!fromDate && !toDate) return true;
  if (!value) return false;

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return false;

  const parts = getPhilippineDateTimeParts(parsed);
  const localDate = `${parts.year}-${parts.month}-${parts.day}`;

  return (!fromDate || localDate >= fromDate) && (!toDate || localDate <= toDate);
}


type AttendanceFileMetadata = Partial<UploadFormState>;

type AttendanceUploadFileDetails = {
  metadata: AttendanceFileMetadata;
  eventOptions: AttendanceEvent[];
  matchedEventId: string;
  schoolYearId: string;
  eventId: string;
  eventName: string;
  eventStartAt: string;
  eventEndAt: string;
  previewError: string;
  rowsTotal: number;
  collegeLabels: string[];
  previewRows: ParsedAttendanceRow[];
  rowCollegeOverrides: Record<string, string>;
  rowMasterlistOverrides: Record<string, string>;
  reconciledRowSnapshots: Record<string, ParsedAttendanceRow>;
  rowEventOverrides: Record<string, AttendanceRowEventAssignment>;
  rowEventsReviewed: boolean;
  selectedRowNumbers: number[];
  assignmentCollege: string;
  rowSearch: string;
  collegeMismatchRows: Array<{ rowNumber: number; studentId: string; name: string; college: string }>;
  invalidCollegeRows: Array<{ rowNumber: number; studentId: string; name: string; college: string }>;
  yearLevelScopes: Array<{ yearLevel: string; college: string }>;
  mergeCandidates: AttendanceEventMergeCandidate[];
  mergeDecisionConfirmed: boolean;
  mergeIntoEventId: string;
  mergeIntoBatchIndex: number | null;
  forceCreateEvent: boolean;
  keepEventName: "existing" | "incoming";
  keepEventSchedule: "existing" | "incoming";
};

// Group the event actually recorded on each row. Do not use the workbook's
// first detected event as the event for an entire all-events workbook.
type AttendanceRowEventGroup = {
  key: string;
  eventName: string;
  eventStartAt: string;
  eventEndAt: string;
  rows: ParsedAttendanceRow[];
};

// Match the masterlist's searchable name tokens (ignore accents, initials and suffixes).
function reconciliationNameTokens(name: string): string[] {
  return [...new Set(name.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(/\s+/)
    .filter(token => token.length > 1 && !["JR", "SR", "II", "III", "IV"].includes(token))
    .map(token => token === "MA" ? "MARIA" : token))];
}

function hasMasterlistMatch(row: ParsedAttendanceRow) {
  return row.masterlist_status === "matched_by_id" || row.masterlist_status === "matched_by_partial_id" || row.masterlist_status === "matched_by_name" || row.masterlist_status === "id_name_mismatch";
}

function getEffectivePreviewCollege(row: ParsedAttendanceRow, override: string | undefined, fallback: string) {
  return hasMasterlistMatch(row) ? row.college ?? "" : override || row.college || fallback;
}

function MasterlistRowBadge({ row }: { row: ParsedAttendanceRow }) {
  const status = row.masterlist_status;
  const labels = { matched_by_id: "Corrected by ID", matched_by_partial_id: "Matched by partial ID", matched_by_name: "Matched by name", id_name_mismatch: "ID/name mismatch", unmatched: "Unresolved masterlist identity" };
  if (!row.masterlist_original?.reconciledStudentNumber && (!status || status === "no_masterlist") && !row.warnings?.length) return null;
  return <div className="mt-1 space-y-1">
    {row.masterlist_original?.reconciledStudentNumber
      ? <Badge variant="secondary">Reconciled manually</Badge>
      : status && status !== "no_masterlist" && <Badge variant={status === "unmatched" || status === "id_name_mismatch" ? "destructive" : "secondary"}>{labels[status]}</Badge>}
    {row.masterlist_original && <p className="text-xs text-muted-foreground">Original: {row.masterlist_original.studentId} · {row.masterlist_original.name}</p>}
    {row.warnings?.map((warning, index) => <p key={index} className="wrap-break-word text-xs text-amber-700 dark:text-amber-300">Warning: {warning}</p>)}
  </div>;
}

function getAttendanceRowEventGroups(rows: ParsedAttendanceRow[]): AttendanceRowEventGroup[] {
  const groups = new Map<string, AttendanceRowEventGroup>();
  rows.forEach((row) => {
    const eventName = (row.eventName ?? "").trim();
    const eventStartAt = (row.eventStartAt ?? "").trim();
    const eventEndAt = (row.eventEndAt ?? "").trim();
    const key = JSON.stringify([eventName.toLocaleLowerCase(), eventStartAt, eventEndAt]);
    const group = groups.get(key) ?? { key, eventName, eventStartAt, eventEndAt, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  });
  return [...groups.values()];
}

function getRowEventAssignmentValue(assignment?: AttendanceRowEventAssignment): string {
  if (!assignment) return "";
  return assignment.eventId ? assignment.eventId : assignment.eventName ? "__create_event__" : "";
}

const MAX_ATTENDANCE_IMPORT_FILES = 10;
const MAX_ATTENDANCE_IMPORT_FILE_BYTES = 5 * 1024 * 1024;

function getAttendanceUploadFileKey(file: File) {
  return `${file.name}::${file.size}::${file.lastModified}`;
}

// Imports store a filename, not a file hash. Match names conservatively to
// avoid importing the same named workbook again (also across school years).
function getAttendanceUploadFilenameKey(fileName: string) {
  // Match the backend Multer fileFilter: repository filenames can contain ':'
  // and other characters that are replaced with '_' before an import is stored.
  return fileName.normalize("NFC").split(/[\\/]/).pop()!
    .replace(/[^\p{L}\p{N}._() -]/gu, "_")
    .trim().toLocaleLowerCase();
}

// The imports API paginates in event order, not upload order. Reading just its
// first page can omit the newest upload (including uploads from another year).
async function listAllActiveAttendanceImports() {
  const result: AttendanceImportRecord[] = [];
  // The API caps import listings at 200; requesting 250 would stop pagination early.
  const pageSize = 200;

  for (let offset = 0; offset < 50_000; offset += pageSize) {
    const page = await listAttendanceImports({ limit: pageSize, offset });
    result.push(...page.filter((item) => !item.deleted_at && item.status === "saved"));
    if (page.length < pageSize) return result;
  }

  // An incomplete result must not be presented as a complete recent-upload list
  // or used to approve uploading an apparent duplicate.
  throw new Error("Unable to retrieve the complete attendance upload history.");
}

async function getExistingAttendanceUploadNames() {
  const imports = await listAllActiveAttendanceImports();
  return new Set(imports.map((item) => getAttendanceUploadFilenameKey(item.file_name)));
}

function getAttendancePreviewCollegeLabels(
  rows: Array<{ college?: string }>,
) {
  const collegesByKey = new Map<string, string>();

  rows.forEach((row) => {
    const label = String(row.college ?? "").trim();
    const key = normalizeCollegeKey(label);
    if (key && !collegesByKey.has(key)) collegesByKey.set(key, label);
  });

  return Array.from(collegesByKey.values());
}

// Rows from different recognised colleges remain valid. Unknown / misspelled
// college labels must be corrected using the per-row assignment editor.
function getAttendanceCollegeSummary(
  rows: ParsedAttendanceRow[],
  overrides: Record<string, string>,
  defaultCollege: string,
) {
  const effectiveRows = rows.map((row) => ({
    ...row,
    college: getEffectivePreviewCollege(row, overrides[String(row.rowNumber)], defaultCollege),
  }));
  const knownKeys = new Set(QR_CODE_COLLEGE_OPTIONS.map(normalizeCollegeKey));
  const rowInfo = (row: ParsedAttendanceRow) => ({
    rowNumber: row.rowNumber,
    studentId: row.studentId,
    name: row.name,
    college: row.college ?? "",
  });
  return {
    collegeLabels: getAttendancePreviewCollegeLabels(effectiveRows),
    collegeMismatchRows: effectiveRows.filter((row) =>
      Boolean(row.college && normalizeCollegeKey(row.college) !== normalizeCollegeKey(defaultCollege)),
    ).map(rowInfo),
    invalidCollegeRows: effectiveRows.filter((row) =>
      row.masterlist_status !== "unmatched" && !hasMasterlistMatch(row) && !knownKeys.has(normalizeCollegeKey(row.college)),
    ).map(rowInfo),
    yearLevelScopes: getAttendancePreviewYearLevelScopes(effectiveRows),
  };
}

function getEventExemptedPreviewColleges(
  event: AttendanceEvent | null | undefined,
  collegeLabels: string[],
) {
  return collegeLabels.filter((college) =>
    isCollegeExemptFromEvent(event, college),
  );
}

function getAttendancePreviewYearLevelScopes(
  rows: Array<{ yearLevel?: string; college?: string }>,
) {
  const scopes = new Map<string, { yearLevel: string; college: string }>();
  rows.forEach((row) => {
    const yearLevel = String(row.yearLevel ?? "").trim();
    const yearLevelKey = normalizeYearLevelKey(yearLevel);
    if (!yearLevelKey) return;
    const college = String(row.college ?? "").trim();
    const key = `${yearLevelKey}:${normalizeCollegeKey(college) ?? ""}`;
    if (!scopes.has(key)) scopes.set(key, { yearLevel, college });
  });
  return Array.from(scopes.values());
}

function getEventExemptedPreviewYearLevels(
  event: AttendanceEvent | null | undefined,
  scopes: Array<{ yearLevel: string; college: string }>,
) {
  const labels = new Set<string>();
  scopes.forEach((scope) => {
    if (isYearLevelExemptFromEvent(event, scope.yearLevel, scope.college)) {
      labels.add(getYearLevelLabel(scope.yearLevel));
    }
  });
  return Array.from(labels);
}

// Preview only. The backend independently enforces event exemptions at save time.
// A row exempted from one event remains eligible for other events in the file.
function getAttendanceUploadExemptedRows(
  details: AttendanceUploadFileDetails,
  fallbackCollege: string,
) {
  const isSingleEventFile = getAttendanceRowEventGroups(details.previewRows).length <= 1;
  return details.previewRows.flatMap((row) => {
    const assignedEventId = details.rowEventOverrides[String(row.rowNumber)]?.eventId ||
      (isSingleEventFile ? details.mergeIntoEventId || details.eventId : "");
    if (!assignedEventId) return [];
    const event = details.eventOptions.find((item) => item.id === assignedEventId);
    if (!event) return [];
    const college = getEffectivePreviewCollege(row, details.rowCollegeOverrides[String(row.rowNumber)], fallbackCollege);
    const isCollegeExempt = isCollegeExemptFromEvent(event, college);
    const isYearExempt = isYearLevelExemptFromEvent(event, row.yearLevel, college);
    if (!isCollegeExempt && !isYearExempt) return [];
    return [{ rowNumber: row.rowNumber, studentId: row.studentId, eventName: event.name }];
  });
}

function cleanAttendanceMetadataValue(value: unknown) {
  return String(value ?? "")
    .replace(/[\u00A0\u202F]+/g, " ")
    .replace(/^["'\s]+|["'\s]+$/g, "")
    .trim();
}

function resolveAttendanceMetadataSchoolYearId(
  value: string,
  schoolYears: SchoolYearRecord[],
) {
  const cleanValue = cleanAttendanceMetadataValue(value);
  if (!cleanValue) return "";

  const normalizedValue = cleanValue.toLowerCase();

  const exactMatch = schoolYears.find((schoolYear) => {
    return (
      schoolYear.id.toLowerCase() === normalizedValue ||
      getSchoolYearRecordLabel(schoolYear).toLowerCase() === normalizedValue
    );
  });

  if (exactMatch) return exactMatch.id;

  const years = cleanValue.match(/\d{4}/g) ?? [];

  if (years.length) {
    const requestedSemester = normalizedValue.includes("second")
      ? "second_semester"
      : normalizedValue.includes("first")
        ? "first_semester"
        : "";
    const yearMatches = schoolYears.filter((schoolYear) => {
      const normalizedName = schoolYear.name.toLowerCase();
      return (
        years.every((year) => normalizedName.includes(year)) &&
        (!requestedSemester || schoolYear.semester === requestedSemester)
      );
    });

    if (yearMatches.length === 1) return yearMatches[0].id;
  }

  return "";
}

function extractAttendancePreviewMetadata(
  detectedEvent: {
    eventName?: string | null;
    eventStartAt?: string | null;
    eventEndAt?: string | null;
    schoolYearLabel?: string | null;
  },
  schoolYears: SchoolYearRecord[],
) {
  const metadata: AttendanceFileMetadata = {};
  const schoolYearId = resolveAttendanceMetadataSchoolYearId(
    detectedEvent.schoolYearLabel ?? "",
    schoolYears,
  );

  if (schoolYearId) metadata.schoolYearId = schoolYearId;

  const eventName = cleanAttendanceMetadataValue(detectedEvent.eventName);
  if (eventName) metadata.eventName = eventName;

  const eventStartAt = formatDateTimeInputValue(detectedEvent.eventStartAt);
  if (eventStartAt) metadata.eventStartAt = eventStartAt;

  const eventEndAt = formatDateTimeInputValue(detectedEvent.eventEndAt);
  if (eventEndAt) metadata.eventEndAt = eventEndAt;

  return metadata;
}

function hasAttendanceFileMetadata(metadata: AttendanceFileMetadata) {
  return Boolean(
    metadata.schoolYearId ||
    metadata.eventName ||
    metadata.eventStartAt ||
    metadata.eventEndAt,
  );
}

function getSchoolYearBadgeLabel(
  schoolYears: SchoolYearRecord[],
  schoolYearId: string,
) {
  return getSchoolYearLabel(schoolYears, schoolYearId) || "No school year";
}

function SchoolYearBadge(props: { label: string; className?: string }) {
  return (
    <span
      className={`inline-flex min-w-0 max-w-full whitespace-normal wrap-anywhere min-h-12 items-center rounded-2xl border bg-background px-4 text-sm font-semibold ${props.className ?? ""}`}
    >
      {props.label}
    </span>
  );
}

function formatNumber(value: number | string | null | undefined) {
  const numberValue = Number(value ?? 0);
  return Number.isFinite(numberValue) ? numberValue.toLocaleString() : "0";
}

function getAttendanceImportProgressSteps(
  progress: AttendanceImportProgress,
): LoadingStatusStep[] {
  const stageOrder: AttendanceImportProgress["stage"][] = [
    "preparing",
    "parsing",
    "validating",
    "saving",
    "syncing",
    "completed",
  ];
  const currentStageIndex = stageOrder.indexOf(progress.stage);
  const statusForStage = (stage: AttendanceImportProgress["stage"]) => {
    const stageIndex = stageOrder.indexOf(stage);
    if (progress.stage === "completed") return "done" as const;
    if (stageIndex < 0 || currentStageIndex < 0) return "pending" as const;
    if (stageIndex < currentStageIndex) return "done" as const;
    if (stageIndex === currentStageIndex) return "loading" as const;
    return "pending" as const;
  };

  return [
    {
      label: "Prepare batch",
      status: statusForStage("preparing"),
      detail:
        progress.stage === "preparing"
          ? progress.message
          : "Upload batch prepared",
    },
    {
      label: "Parse files",
      status: statusForStage("parsing"),
      detail: `${formatNumber(progress.processedRows)} of ${formatNumber(progress.totalRows)} row/s processed`,
    },
    {
      label: "Validate records",
      status: statusForStage("validating"),
      detail: progress.stageCounts
        ? `${formatNumber(progress.stageCounts.valid)} valid row/s`
        : "Checking attendance rows",
    },
    {
      label: "Save records",
      status: statusForStage("saving"),
      detail: `${formatNumber(progress.savedRecords)} attendance record/s saved`,
    },
    {
      label: "Sync results",
      status: statusForStage("syncing"),
      detail:
        progress.stage === "completed"
          ? "Attendance results synchronized"
          : progress.stage === "syncing"
            ? progress.message
            : `${formatNumber(progress.createdFines)} fine record/s created or updated`,
    },
  ];
}

function getAttendanceImportProgressDetail(progress: AttendanceImportProgress) {
  const rowDetail = progress.totalRows
    ? `${formatNumber(progress.processedRows)} of ${formatNumber(progress.totalRows)} row/s processed`
    : progress.stage === "syncing" || progress.stage === "completed"
      ? `${formatNumber(progress.savedRecords)} attendance record/s saved`
      : "";
  const stageDetail = progress.stage === "syncing"
    ? rowDetail
    : progress.stageCounts
    ? `parsed ${formatNumber(progress.stageCounts.parsed)} → normalized ${formatNumber(progress.stageCounts.normalized)} → valid ${formatNumber(progress.stageCounts.valid)} → merged ${formatNumber(progress.stageCounts.merged)} → saved ${formatNumber(progress.stageCounts.saved)}`
    : rowDetail;

  const syncingNote = progress.stage === "syncing"
    ? " The attendance is already committed; final-result calculations or repository status updates are still running. Please do not reimport these files."
    : "";
  return `${progress.message}${stageDetail ? ` ${stageDetail}.` : ""}${syncingNote}`;
}

function normalizeStudentId(value: unknown) {
  return String(value ?? "")
    .trim()
    .toLowerCase();
}

function getAttendanceEventScheduleLabel(
  startAt?: string | null,
  endAt?: string | null,
) {
  const startLabel = formatDateTime(startAt);
  const endLabel = formatDateTime(endAt);

  if (startLabel === "—" && endLabel === "—") return "";
  if (startLabel !== "—" && endLabel !== "—") {
    return `${startLabel} - ${endLabel}`;
  }

  return startLabel !== "—" ? startLabel : `Ends ${endLabel}`;
}

function getAttendanceEventSelectLabel(
  eventName: string,
  startAt?: string | null,
  endAt?: string | null,
) {
  const scheduleLabel = getAttendanceEventScheduleLabel(startAt, endAt);

  return scheduleLabel ? `${eventName} - ${scheduleLabel}` : eventName;
}

function getDetectedAttendanceFileEvent(
  metadata: AttendanceFileMetadata,
  fallbackSchoolYearId: string,
) {
  const eventName = cleanAttendanceMetadataValue(metadata.eventName);

  if (!eventName) return null;

  return {
    schoolYearId: metadata.schoolYearId || fallbackSchoolYearId,
    eventName,
    eventStartAt: metadata.eventStartAt || "",
    eventEndAt: metadata.eventEndAt || "",
  };
}

function getResultBadgeClassName(result: AttendanceFinalResultRecord) {
  if (result.attendance_status === "unresolved_college") {
    return "border-slate-300 bg-slate-50 text-slate-700";
  }
  if (
    result.expected_events > 0 &&
    result.attended_events >= result.expected_events &&
    result.total_absences <= 0
  ) {
    return "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/35 dark:text-emerald-300";
  }
  if (result.total_absences >= 10) {
    return "border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/35 dark:text-red-300";
  }
  return "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/35 dark:text-amber-200";
}

function getResultLabel(result: AttendanceFinalResultRecord, masterlistActive = false) {
  if (result.attendance_status === "unresolved_college") return "Needs review";
  if (
    result.expected_events > 0 &&
    result.attended_events >= result.expected_events &&
    result.total_absences <= 0
  ) {
    return `Perfect attendance (${result.attended_events}/${result.expected_events})`;
  }
  if (masterlistActive && !result.latest_scanned_at && result.attendance_status === "with_absences") return "With absences";
  return `${result.total_absences} absence${result.total_absences === 1 ? "" : "s"}`;
}

type BackendEventOrderedRecord = {
  id?: string | null;
  event_order?: number | string | null;
  event_start_at?: string | null;
  event_end_at?: string | null;
  latest_scanned_at?: string | null;
  created_at?: string | null;
  event_name?: string | null;
  file_name?: string | null;
};

const eventOrderCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

function getBackendEventOrder(record: BackendEventOrderedRecord) {
  const numericValue = Number(record.event_order ?? 0);

  return Number.isFinite(numericValue) && numericValue > 0
    ? numericValue
    : Number.MAX_SAFE_INTEGER;
}

function getBackendEventTime(record: BackendEventOrderedRecord) {
  const value =
    record.event_start_at ??
    record.event_end_at ??
    record.latest_scanned_at ??
    record.created_at;
  const time = value ? new Date(value).getTime() : 0;

  return Number.isNaN(time) ? 0 : time;
}

function compareByBackendEventOrder<T extends BackendEventOrderedRecord>(
  leftRecord: T,
  rightRecord: T,
) {
  const orderDifference =
    getBackendEventOrder(leftRecord) - getBackendEventOrder(rightRecord);
  if (orderDifference !== 0) return orderDifference;

  const timeDifference =
    getBackendEventTime(leftRecord) - getBackendEventTime(rightRecord);
  if (timeDifference !== 0) return timeDifference;

  return eventOrderCollator.compare(
    leftRecord.event_name ?? leftRecord.file_name ?? leftRecord.id ?? "",
    rightRecord.event_name ?? rightRecord.file_name ?? rightRecord.id ?? "",
  );
}

function sortByBackendEventOrder<T extends BackendEventOrderedRecord>(
  records: T[],
) {
  return [...records].sort(compareByBackendEventOrder);
}

function isAcceptedAttendanceFile(file: File, acceptedFileTypes: string) {
  const extension = file.name.includes(".")
    ? `.${file.name.split(".").pop()}`.toLowerCase()
    : "";
  const acceptedExtensions = acceptedFileTypes
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);

  return acceptedExtensions.includes(extension);
}

function getStudentSourceRecords(
  result: AttendanceFinalResultRecord,
  uploadedRecords: AttendanceRecord[],
  manualRecords: ManualAttendanceRecord[],
) {
  const targetStudentId = normalizeStudentId(result.student_id);
  const targetSchoolYearId = result.school_year_id ?? "";

  return [
    ...uploadedRecords.filter(
      (record) =>
        normalizeStudentId(record.student_id) === targetStudentId &&
        (!targetSchoolYearId || record.school_year_id === targetSchoolYearId),
    ),
    ...manualRecords.filter(
      (record) =>
        normalizeStudentId(record.student_id) === targetStudentId &&
        (!targetSchoolYearId || record.school_year_id === targetSchoolYearId),
    ),
  ];
}

function hasFinalResultFieldChanged(
  field: FinalResultSaveField,
  current: FinalResultFormState,
  initial: FinalResultFormState,
) {
  if (field === "totalAbsences") {
    return Number(current.totalAbsences) !== Number(initial.totalAbsences);
  }

  return String(current[field] ?? "").trim() !== String(initial[field] ?? "").trim();
}

type AttendancePageProps = {
  /** Render the same Attendance upload/review wizard without leaving Repository Sync. */
  reviewOnly?: boolean;
  initialRepositoryReview?: RepositoryAttendanceReview;
  onRepositoryReviewClose?: () => void;
  onRepositoryReviewSaved?: (syncErrors: string[], skippedFiles: string[]) => void;
};

export default function AttendancePage({
  reviewOnly = false,
  initialRepositoryReview,
  onRepositoryReviewClose,
  onRepositoryReviewSaved,
}: AttendancePageProps = {}) {
  const { active: masterlistActive } = useMasterlistStatus();
  const [schoolYears, setSchoolYears] = useState<SchoolYearRecord[]>([]);
  const [selectedSchoolYearId, setSelectedSchoolYearId] =
    useState(ALL_YEARS_VALUE);
  const [collegeFilter, setCollegeFilter] = useState("__all_colleges__");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [studentSearch, setStudentSearch] = useState("");
  const [sortOrder, setSortOrder] = useSortOrderSearchParam();
  const [importsSortOrder, setImportsSortOrder] = useState<SortOrder>("newest");
  const [rowsPerPage, setRowsPerPage] = useState("10");
  const [currentPage, setCurrentPage] = useState(1);
  const [uploadDialogOpen, setUploadDialogOpen] = useState(false);
  const repositoryReviewRef = useRef<RepositoryAttendanceReview | null>(null);
  const repositorySaveController = useRef<AbortController | null>(null);
  useEffect(() => () => repositorySaveController.current?.abort(), []);
  const [repositoryReviewCount, setRepositoryReviewCount] = useState(0);
  const [repositorySyncFailures, setRepositorySyncFailures] = useState<string[]>([]);
  const [skippedExemptFiles, setSkippedExemptFiles] = useState<string[]>([]);
  const [uploadCollegeDialogOpen, setUploadCollegeDialogOpen] = useState(false);
  const [collegeReviewFileKey, setCollegeReviewFileKey] = useState("");
  const [eventReviewFileKey, setEventReviewFileKey] = useState("");
  const [eventReviewSearch, setEventReviewSearch] = useState("");
  const [eventReviewGroupNames, setEventReviewGroupNames] = useState<Record<string, string>>({});
  const [eventReviewGroupDates, setEventReviewGroupDates] = useState<Record<string, { start: string; end: string }>>({});
  const [collegeReviewFilter, setCollegeReviewFilter] = useState<
    "different" | "unrecognised" | "all" | "assigned"
  >("different");
  const [uploadForm, setUploadForm] =
    useState<UploadFormState>(emptyUploadForm);
  const [files, setFiles] = useState<File[]>([]);
  const [isCheckingUploadFiles, setIsCheckingUploadFiles] = useState(false);
  const fileSelectionRequestRef = useRef(0);
  const saveDuplicateCheckRef = useRef(false);
  const [fileDetails, setFileDetails] = useState<
    Record<string, AttendanceUploadFileDetails>
  >({});
  const [reconcileTarget, setReconcileTarget] = useState<{ fileKey: string; row: ParsedAttendanceRow } | null>(null);
  const [reconcileSearch, setReconcileSearch] = useState("");
  const [reconcileResults, setReconcileResults] = useState<MasterlistRow[]>([]);
  const [reconcileSelectedId, setReconcileSelectedId] = useState("");
  const [isReconcileSearching, setIsReconcileSearching] = useState(false);
  const [mergeDialogFileKey, setMergeDialogFileKey] = useState("");
  const [mergeDialogCandidateIndex, setMergeDialogCandidateIndex] = useState(0);
  const [mergeKeepEventName, setMergeKeepEventName] = useState<
    "existing" | "incoming"
  >("existing");
  const [mergeKeepEventSchedule, setMergeKeepEventSchedule] = useState<
    "existing" | "incoming"
  >("existing");
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [imports, setImports] = useState<AttendanceImportRecord[]>([]);
  const [isLoadingImports, setIsLoadingImports] = useState(false);
  const [importsLoadError, setImportsLoadError] = useState("");
  const [databaseBusy,setDatabaseBusy] = useState(false);
  const [attendanceEvents, setAttendanceEvents] = useState<AttendanceEvent[]>(
    [],
  );
  const [finalResults, setFinalResults] = useState<
    AttendanceFinalResultRecord[]
  >([]);
  const [selectedFinalResultIds, setSelectedFinalResultIds] = useState<
    string[]
  >([]);
  const [editSourceRecords, setEditSourceRecords] =
    useState<StudentSourceRecordBundle>(emptyStudentSourceRecordBundle);
  const [isLoadingEventsDialogDetails, setIsLoadingEventsDialogDetails] =
    useState(false);
  const [eventsDialogLoadMessage, setEventsDialogLoadMessage] = useState("");
  const [eventsDialogLoadError, setEventsDialogLoadError] = useState("");
  const [eventsDialogLoadProgress, setEventsDialogLoadProgress] = useState(0);
  const eventDetailsPageSizeRef = useRef(8);
  const eventDetailsCheckpointRef = useRef<{result:AttendanceFinalResultRecord; cursor:string; scanned:number; total:number} | null>(null);
  const [eventsDialogJobChecking, setEventsDialogJobChecking] = useState(false);
  const [eventsDialogJob, setEventsDialogJob] = useState<MaintenanceJob | null>(null);
  const [eventsDialogJobRevision, setEventsDialogJobRevision] = useState(0);
  const eventSaveAbortRef = useRef<AbortController | null>(null);
  const [savingEventId, setSavingEventId] = useState<string | null>(null);
  const savingEventInFlightRef = useRef(false);
  const [selectedEventChanges, setSelectedEventChanges] = useState<Record<string, boolean>>({});
  const [savingEventProgress, setSavingEventProgress] =
    useState<StudentEventUpdateStatus | null>(null);
  const [savingEventElapsedSeconds, setSavingEventElapsedSeconds] = useState(0);
  const [isLoadingEditSourceRecords, setIsLoadingEditSourceRecords] =
    useState(false);
  const [eventsDialogResult, setEventsDialogResult] =
    useState<AttendanceFinalResultRecord | null>(null);
  const canAdjustEventAttendance =
    getStoredUser()?.role === "admin" &&
    eventsDialogResult?.import_id === null &&
    Boolean(eventsDialogResult?.school_year_id);
  const eventsDialogCacheRef = useRef(
    new Map<string, AttendanceFinalResultRecord>(),
  );
  const eventsDialogAbortRef = useRef<AbortController | null>(null);
  const eventsDialogId = eventsDialogResult?.id;
  useEffect(() => {
    if (!eventsDialogId || !canAdjustEventAttendance) { setEventsDialogJob(null); setEventsDialogJobChecking(false); return; }
    setEventsDialogJobChecking(true);
    const controller = new AbortController();
    let loading = false;
    const refresh = async () => {
      if (loading || controller.signal.aborted) return;
      loading = true;
      try {
        const jobs = await listMaintenanceJobs({kind:"final_result_event_batch",open:true},controller.signal);
        if (!controller.signal.aborted) {
          setEventsDialogJob(jobs.find(job => (job.input as {finalResultId?:string} | null)?.finalResultId === eventsDialogId) ?? null);
          setEventsDialogJobChecking(false);
        }
      } catch { /* Retain the last known saved job. */ }
      finally { loading=false; }
    };
    void refresh();
    const timer = window.setInterval(refresh, 5000);
    window.addEventListener("focus",refresh);
    return () => { controller.abort(); window.clearInterval(timer); window.removeEventListener("focus",refresh); };
  },[eventsDialogId,canAdjustEventAttendance,eventsDialogJobRevision]);
  useEffect(() => () => { eventsDialogAbortRef.current?.abort(); eventSaveAbortRef.current?.abort(); }, []);
  useEffect(() => {
    if (!savingEventId) return;
    const warn = (event:BeforeUnloadEvent) => { event.preventDefault(); event.returnValue=""; };
    window.addEventListener("beforeunload",warn);
    return () => window.removeEventListener("beforeunload",warn);
  },[savingEventId]);
  useEffect(() => {
    if (!savingEventId) return;

    const startedAt = Date.now();
    const interval = window.setInterval(() => {
      setSavingEventElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(interval);
  }, [savingEventId]);
  const [finalResultDialogOpen, setFinalResultDialogOpen] = useState(false);
  const [finalResultForm, setFinalResultForm] =
    useState<FinalResultFormState>(emptyFinalResultForm);
  const [initialFinalResultForm, setInitialFinalResultForm] =
    useState<FinalResultFormState>(emptyFinalResultForm);
  const [selectedFinalResultSaveFields, setSelectedFinalResultSaveFields] =
    useState<FinalResultSaveField[]>([]);
  const [selectedFinalResultSourceRecordIds, setSelectedFinalResultSourceRecordIds] =
    useState<string[]>([]);
  const [isSavingFinalResult, setIsSavingFinalResult] = useState(false);
  const [finalResultSaveProgress, setFinalResultSaveProgress] =
    useState<FinalResultSaveProgress | null>(null);
  const [isDeletingFinalResults, setIsDeletingFinalResults] = useState(false);
  const [deletingImportId, setDeletingImportId] = useState("");
  const [deleteImportTarget, setDeleteImportTarget] =
    useState<AttendanceImportRecord | null>(null);
  const [deleteImportImpact, setDeleteImportImpact] =
    useState<AttendanceImportDeleteImpact | null>(null);
  const [deleteImportConfirmation, setDeleteImportConfirmation] = useState("");
  const [isLoadingDeleteImportImpact, setIsLoadingDeleteImportImpact] =
    useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [pageLoadProgress, setPageLoadProgress] =
    useState<AttendancePageLoadProgress | null>(null);
  const loadRequestIdRef = useRef(0);
  const [isSaving, setIsSaving] = useState(false);
  const [progress, setProgress] = useState<AttendanceImportProgress | null>(
    null,
  );
  const [reconciliationReports, setReconciliationReports] = useState<
    Array<{ fileName: string; reconciliation: AttendanceImportReconciliation }>
  >([]);
  useEffect(() => {
    if (!reconcileTarget) return;
    let active = true;
    const row = reconcileTarget.row;
    const originalId = (row.masterlist_original?.studentId || row.studentId).trim();
    const originalName = (row.masterlist_original?.name || row.name).trim();
    const placeholderId = isPlaceholderStudentNumber(originalId);
    const search = reconcileSearch.trim();
    const query = search && isPlaceholderStudentNumber(search) ? originalName : search;
    if (!query) {
      setReconcileResults([]);
      setIsReconcileSearching(false);
      return;
    }
    const searches = !placeholderId && query === originalId
      ? [...new Set([originalId, originalName].filter(Boolean))]
      : [query];
    setIsReconcileSearching(true);
    const timeout = window.setTimeout(async () => {
      try {
        const results = new Map<string, MasterlistRow>();
        const collect = (responses: Awaited<ReturnType<typeof listMasterlist>>[]) => {
          responses.forEach(response => response.rows.forEach(student => {
            if (!isPlaceholderStudentNumber(student.student_number)) results.set(student.id, student);
          }));
        };
        collect(await Promise.all(searches.map(value => listMasterlist({ search: value, limit: 20 }))));
        if (!active) return;
        // A placeholder ID has no identity value. If the full name does not
        // match, search its individual tokens and rank possible students.
        const nameTokens = placeholderId && !/\d/.test(query) ? reconciliationNameTokens(query) : [];
        if (!results.size && nameTokens.length > 1) {
          collect(await Promise.all(nameTokens.map(token => listMasterlist({ search: token, limit: 20 }))));
          if (!active) return;
          const score = (student: MasterlistRow) => {
            const tokens = new Set(reconciliationNameTokens(`${student.last_name} ${student.given_name}`));
            return nameTokens.filter(token => tokens.has(token)).length;
          };
          setReconcileResults([...results.values()].filter(student => score(student) > 0)
            .sort((a, b) => score(b) - score(a) || a.last_name.localeCompare(b.last_name) || a.given_name.localeCompare(b.given_name)).slice(0, 20));
        } else {
          setReconcileResults([...results.values()]);
        }
      } catch (error) {
        if (active) {
          setReconcileResults([]);
          toast.error(error instanceof Error ? error.message : "Unable to search the masterlist.");
        }
      } finally {
        if (active) setIsReconcileSearching(false);
      }
    }, 300);
    return () => { active = false; window.clearTimeout(timeout); };
  }, [reconcileTarget, reconcileSearch]);

  const acceptedFileTypes = getAcceptedAttendanceFileTypes();
  const collegeReviewFile = files.find(
    (file) => getAttendanceUploadFileKey(file) === collegeReviewFileKey,
  );
  const collegeReviewDetails = collegeReviewFileKey
    ? fileDetails[collegeReviewFileKey]
    : undefined;
  const eventReviewDetails = eventReviewFileKey ? fileDetails[eventReviewFileKey] : undefined;
  const eventReviewGroups = getAttendanceRowEventGroups(eventReviewDetails?.previewRows ?? []);
  const eventReviewRows = (eventReviewDetails?.previewRows ?? []).filter((row) => {
    const search = eventReviewSearch.trim().toLowerCase();
    const assignment = eventReviewDetails?.rowEventOverrides[String(row.rowNumber)];
    return !search || `${row.rowNumber} ${row.studentId} ${row.name} ${row.eventName ?? ""} ${assignment?.eventName ?? ""}`.toLowerCase().includes(search);
  });
  const eventReviewAssignedCount = eventReviewDetails?.previewRows.filter((row) => {
    const assigned = eventReviewDetails?.rowEventOverrides[String(row.rowNumber)];
    return Boolean(assigned?.eventId || assigned?.eventName?.trim());
  }).length ?? 0;
  const collegeReviewInvalidNumbers = new Set(
    collegeReviewDetails?.invalidCollegeRows.map((row) => row.rowNumber) ?? [],
  );
  const collegeReviewRows = collegeReviewDetails?.previewRows.filter((row) => {
    const override = collegeReviewDetails.rowCollegeOverrides[String(row.rowNumber)];
    const effectiveCollege = getEffectivePreviewCollege(row, override, uploadForm.college);
    const isDifferent =
      normalizeCollegeKey(effectiveCollege) !== normalizeCollegeKey(uploadForm.college);
    const isUnrecognised = collegeReviewInvalidNumbers.has(row.rowNumber);
    if (collegeReviewFilter === "different" && !isDifferent && !isUnrecognised) return false;
    if (collegeReviewFilter === "unrecognised" && !isUnrecognised) return false;
    if (collegeReviewFilter === "assigned" && !override) return false;
    const search = collegeReviewDetails.rowSearch.trim().toLowerCase();
    return !search || `${row.rowNumber} ${row.name} ${row.studentId} ${row.college ?? ""} ${effectiveCollege}`.toLowerCase().includes(search);
  }) ?? [];
  const shownCollegeReviewRows = collegeReviewRows.slice(0, 200);
  const collegeReviewSelectedNumbers = new Set(
    collegeReviewDetails?.selectedRowNumbers ?? [],
  );
  const mergeDialogFileIndex = files.findIndex(
    (file) => getAttendanceUploadFileKey(file) === mergeDialogFileKey,
  );
  const mergeDialogFile =
    mergeDialogFileIndex >= 0 ? files[mergeDialogFileIndex] : null;
  const mergeDialogDetails = mergeDialogFileKey
    ? fileDetails[mergeDialogFileKey]
    : undefined;
  const mergeDialogCandidates = (mergeDialogDetails?.mergeCandidates ?? []).filter(
    (candidate) =>
      candidate.confidence !== "low" &&
      (candidate.source === "existing" ||
        (candidate.batchFileIndex !== null &&
          candidate.batchFileIndex < mergeDialogFileIndex)),
  );
  const selectedMergeCandidate =
    mergeDialogCandidates[mergeDialogCandidateIndex] ?? null;

  const selectedSchoolYearLabel = useMemo(() => {
    return getSchoolYearLabel(schoolYears, selectedSchoolYearId);
  }, [schoolYears, selectedSchoolYearId]);

  const uploadSchoolYearLabel = useMemo(() => {
    return getSchoolYearBadgeLabel(
      schoolYears,
      uploadForm.schoolYearId || selectedSchoolYearId,
    );
  }, [schoolYears, uploadForm.schoolYearId, selectedSchoolYearId]);

  const collegeOptions = useMemo(() => {
    const colleges = finalResults
      .map((row) => String(row.college ?? "").trim())
      .filter(Boolean);

    return Array.from(new Set(colleges)).sort((left, right) =>
      left.localeCompare(right),
    );
  }, [finalResults]);

  const displayedFinalResults = useMemo(() => {
    const normalizedSearch = studentSearch.trim().toLowerCase();
    const studentNumberKey = normalizeStudentNumberKey(studentSearch);

    const filtered = finalResults.filter((row) => {
      const matchesCollege =
        collegeFilter === "__all_colleges__" ||
        String(row.college ?? "").trim() === collegeFilter;
      const matchesDate = matchesDateRange(
        row.latest_scanned_at ?? row.updated_at,
        fromDate,
        toDate,
      );
      const matchesStudent =
        !normalizedSearch ||
        String(row.student_id ?? "").toLowerCase().includes(normalizedSearch) ||
        (!!studentNumberKey && normalizeStudentNumberKey(row.student_id).includes(studentNumberKey)) ||
        String(row.name ?? "").toLowerCase().includes(normalizedSearch);

      return matchesCollege && matchesDate && matchesStudent;
    });

    return sortByDate(
      filtered,
      (row) => row.latest_scanned_at ?? row.created_at,
      sortOrder,
    );
  }, [finalResults, collegeFilter, fromDate, toDate, studentSearch, sortOrder]);


  const sortedImports = useMemo(
    () => sortByDate(imports, (item) => item.created_at, importsSortOrder),
    [imports, importsSortOrder],
  );

  const finalResultsTotalPages = useMemo(() => {
    if (rowsPerPage === "all") return 1;
    return Math.max(1, Math.ceil(displayedFinalResults.length / Number(rowsPerPage)));
  }, [displayedFinalResults.length, rowsPerPage]);

  useEffect(() => {
    setCurrentPage(1);
  }, [collegeFilter, fromDate, toDate, studentSearch, sortOrder, rowsPerPage]);

  useEffect(() => {
    setCurrentPage((page) => Math.min(page, finalResultsTotalPages));
  }, [finalResultsTotalPages]);

  const paginatedFinalResults = useMemo(() => {
    if (rowsPerPage === "all") return displayedFinalResults;

    const pageSize = Number(rowsPerPage);
    const startIndex = (currentPage - 1) * pageSize;
    return displayedFinalResults.slice(startIndex, startIndex + pageSize);
  }, [displayedFinalResults, currentPage, rowsPerPage]);

  const displayedFinalResultIds = useMemo(
    () => paginatedFinalResults.map((result) => result.id),
    [paginatedFinalResults],
  );

  const finalResultsRangeStart = displayedFinalResults.length
    ? rowsPerPage === "all"
      ? 1
      : (currentPage - 1) * Number(rowsPerPage) + 1
    : 0;
  const finalResultsRangeEnd = rowsPerPage === "all"
    ? displayedFinalResults.length
    : Math.min(currentPage * Number(rowsPerPage), displayedFinalResults.length);

  const allDisplayedFinalResultsSelected = useMemo(() => {
    if (!displayedFinalResultIds.length) return false;

    const selectedIds = new Set(selectedFinalResultIds);
    return displayedFinalResultIds.every((id) => selectedIds.has(id));
  }, [displayedFinalResultIds, selectedFinalResultIds]);

  const summary = useMemo(() => {
    const totalStudents = displayedFinalResults.length;
    const studentsWithAbsences = displayedFinalResults.filter(
      (row) => row.total_absences > 0,
    ).length;
    const totalAbsences = displayedFinalResults.reduce(
      (total, row) => total + Number(row.total_absences || 0),
      0,
    );
    const perfectAttendance = displayedFinalResults.filter(
      (row) =>
        row.attendance_status !== "unresolved_college" &&
        row.expected_events > 0 &&
        row.attended_events >= row.expected_events &&
        row.total_absences <= 0,
    ).length;

    return {
      totalStudents,
      studentsWithAbsences,
      totalAbsences,
      perfectAttendance,
    };
  }, [displayedFinalResults]);

  const eventsDialogSummaries = useMemo(() => {
    return (eventsDialogResult?.event_details ?? [])
      .filter((event) => event.attended)
      .map((event) => ({
        key: `${event.source ?? "attendance"}-${event.record_id ?? event.id}`,
        eventId: event.id,
        eventName: event.name,
        scannedAt: event.scanned_at,
        source: event.source ?? "Uploaded",
        recordId: event.record_id ?? event.id,
        remarks: event.remarks,
      }));
  }, [eventsDialogResult]);

  const missedEventsDialogSummaries = useMemo(() => {
    return (eventsDialogResult?.event_details ?? []).filter(
      (event) => !event.attended,
    );
  }, [eventsDialogResult]);

  const selectedAddCount = Object.values(selectedEventChanges).filter(Boolean).length;
  const selectedSubtractCount = Object.values(selectedEventChanges).filter((attended) => !attended).length;
  const selectedEventChangeCount = selectedAddCount + selectedSubtractCount;
  const isEventAdjustmentBusy = Boolean(savingEventId) || isLoadingEventsDialogDetails || Boolean(eventsDialogLoadError) || Boolean(eventsDialogJob) || eventsDialogJobChecking;

  function toggleEventChange(eventId: string, attended: boolean, checked: boolean) {
    setSelectedEventChanges((current) => {
      const next = { ...current };
      if (checked) next[eventId] = attended;
      else delete next[eventId];
      return next;
    });
  }

  function selectEventChanges(events: StudentEventAttendanceChange[], checked: boolean) {
    setSelectedEventChanges((current) => {
      const next = { ...current };
      for (const event of events) {
        if (checked) next[event.eventId] = event.attended;
        else delete next[event.eventId];
      }
      return next;
    });
  }

  const expectedMissedEventCount = Math.max(
    0,
    Number(eventsDialogResult?.expected_events ?? 0) -
      Number(eventsDialogResult?.attended_events ?? 0),
  );
  const unresolvedMissedEventCount = Math.max(
    0,
    expectedMissedEventCount - missedEventsDialogSummaries.length,
  );

  function updatePageLoadStep(
    label: string,
    status: LoadingStatusStep["status"],
    detail: string,
    progress: number,
    overallDetail: string,
  ) {
    setPageLoadProgress((current) => {
      if (!current) return current;

      return {
        ...current,
        progress: Math.max(current.progress, progress),
        detail: overallDetail,
        steps: current.steps.map((step) =>
          step.label === label ? { ...step, status, detail } : step,
        ),
      };
    });
  }

  async function loadPageData(nextSchoolYearId = selectedSchoolYearId) {
    const requestId = loadRequestIdRef.current + 1;
    loadRequestIdRef.current = requestId;
    const isCurrentRequest = () => loadRequestIdRef.current === requestId;

    setIsLoading(true);
    setIsLoadingImports(true);
    setImportsLoadError("");
    setDatabaseBusy(false);
    setSelectedFinalResultIds([]);
    setPageLoadProgress({
      progress: 5,
      detail: "Checking the active school year before loading attendance data.",
      steps: [
        { label: "School year", status: "loading", detail: "Checking active scope" },
        { label: "Final results", status: "pending", detail: "Waiting" },
        { label: "Events", status: "pending", detail: "Waiting" },
        { label: "Recent files", status: "pending", detail: "Waiting" },
      ],
    });

    try {
      const schoolYearRows = await listSchoolYears({ activeOnly: true });
      if (!isCurrentRequest()) return;

      const activeSchoolYearId = getActiveSchoolYearId(schoolYearRows);
      const fallbackSchoolYearId =
        nextSchoolYearId &&
        nextSchoolYearId !== ALL_YEARS_VALUE &&
        schoolYearRows.some((schoolYear) => schoolYear.id === nextSchoolYearId)
          ? nextSchoolYearId
          : activeSchoolYearId;

      setSchoolYears(schoolYearRows);
      setSelectedSchoolYearId(fallbackSchoolYearId || ALL_YEARS_VALUE);
      setUploadForm((current) => ({
        ...current,
        schoolYearId:
          current.schoolYearId &&
          schoolYearRows.some(
            (schoolYear) => schoolYear.id === current.schoolYearId,
          )
            ? current.schoolYearId
            : activeSchoolYearId,
      }));
      updatePageLoadStep(
        "School year",
        "done",
        fallbackSchoolYearId ? "Active school year ready" : "No active school year",
        18,
        fallbackSchoolYearId
          ? "School year is ready. Loading final results first so rows can appear immediately."
          : "No active school year was found.",
      );

      if (!fallbackSchoolYearId) {
        setAttendanceEvents([]);
        setImports([]);
        setIsLoadingImports(false);
        setFinalResults([]);
        setPageLoadProgress((current) =>
          current
            ? {
                ...current,
                progress: 100,
                detail: "Nothing to load because there is no active school year.",
                steps: current.steps.map((step) =>
                  step.status === "done"
                    ? step
                    : { ...step, status: "done", detail: "No data requested" },
                ),
              }
            : current,
        );
        return;
      }

      updatePageLoadStep(
        "Final results",
        "loading",
        "Requesting the first result page",
        24,
        "Loading final attendance results. The first rows will be shown before the remaining pages finish.",
      );
      updatePageLoadStep(
        "Events",
        "loading",
        "Loading event list",
        24,
        "Loading final attendance results and supporting lists in parallel.",
      );
      updatePageLoadStep(
        "Recent files",
        "loading",
        "Loading recent uploads",
        24,
        "Loading final attendance results and supporting lists in parallel.",
      );

      const eventsPromise = listAttendanceEvents({
        schoolYearId: fallbackSchoolYearId,
        limit: 500,
        offset: 0,
      }).then((eventRows) => {
        if (!isCurrentRequest()) return eventRows;
        setAttendanceEvents(sortByBackendEventOrder(eventRows));
        updatePageLoadStep(
          "Events",
          "done",
          `${eventRows.length.toLocaleString()} event/s ready`,
          48,
          "Event list loaded. Final result pages are still being streamed in.",
        );
        return eventRows;
      });

      const importsPromise = listAllActiveAttendanceImports().then((importRows) => {
        if (!isCurrentRequest()) return importRows;
        // Recent uploads are ordered by actual upload time, not event order.
        setImports(importRows);
        setIsLoadingImports(false);
        updatePageLoadStep(
          "Recent files",
          "done",
          `${importRows.length.toLocaleString()} recent file/s ready`,
          52,
          "Recent uploads are ready. Final result pages are still being streamed in.",
        );
        return importRows;
      }).catch((error) => {
        if (isCurrentRequest()) {
          if (isDatabaseBusy(error)) setDatabaseBusy(true);
          else setImportsLoadError(error instanceof Error ? error.message : "Unable to load uploaded files.");
          setIsLoadingImports(false);
        }
        throw error;
      });

      const resultsPromise = listAllAttendanceFinalResults({
        schoolYearId: fallbackSchoolYearId,
        pageSize: 200,
        includeMissedEvents: false,
        onPage: ({ rows, page, hasMore }) => {
          if (!isCurrentRequest()) return;
          setFinalResults(sortByBackendEventOrder(rows));

          const isLastPage = !hasMore;
          updatePageLoadStep(
            "Final results",
            isLastPage ? "done" : "loading",
            isLastPage
              ? `${rows.length.toLocaleString()} result/s loaded`
              : `${rows.length.toLocaleString()} result/s loaded so far`,
            isLastPage ? 92 : Math.min(86, 38 + page * 8),
            isLastPage
              ? "All final attendance results are loaded."
              : `Showing ${rows.length.toLocaleString()} result/s now while the next page loads in the background.`,
          );
        },
      });

      const [, , resultRows] = await Promise.all([
        eventsPromise,
        importsPromise,
        resultsPromise,
      ]);
      if (!isCurrentRequest()) return;

      setFinalResults(sortByBackendEventOrder(resultRows));
      setPageLoadProgress((current) =>
        current
          ? {
              ...current,
              progress: 100,
              detail: `Ready. Loaded ${resultRows.length.toLocaleString()} final attendance result/s without downloading every raw attendance row.`,
              steps: current.steps.map((step) => ({
                ...step,
                status: "done",
              })),
            }
          : current,
      );
    } catch (error) {
      if (!isCurrentRequest()) return;
      setIsLoadingImports(false);
      if (isDatabaseBusy(error)) setDatabaseBusy(true);
      else setImportsLoadError((current) => current || (error instanceof Error ? error.message : "Unable to load uploaded files."));
      setPageLoadProgress((current) =>
        current
          ? {
              ...current,
              detail:
                error instanceof Error
                  ? error.message
                  : "Unable to load attendance records.",
            }
          : current,
      );
      if (!isDatabaseBusy(error)) toast.error(
        error instanceof Error
          ? error.message
          : "Unable to load attendance records.",
      );
    } finally {
      if (isCurrentRequest()) {
        setIsLoading(false);
        window.setTimeout(() => {
          if (loadRequestIdRef.current === requestId) {
            setPageLoadProgress(null);
          }
        }, 1400);
      }
    }
  }

  useEffect(() => {
    if (!reviewOnly) {
      void loadPageData();
      return;
    }

    // A repository upload needs the same school-year and event choices as
    // Attendance, not the large final-results/report data used by that page.
    let active = true;
    void (async () => {
      try {
        const years = await listSchoolYears({ activeOnly: true });
        if (!active) return;
        const schoolYearId = getActiveSchoolYearId(years);
        setSchoolYears(years);
        setSelectedSchoolYearId(schoolYearId || ALL_YEARS_VALUE);
        setUploadForm((current) => ({ ...current, schoolYearId }));
        if (schoolYearId) {
          const events = await listAttendanceEvents({
            schoolYearId,
            limit: 500,
            offset: 0,
          });
          if (!active) return;
          setAttendanceEvents(sortByBackendEventOrder(events));
        }
      } catch (error) {
        if (active) toast.error(error instanceof Error ? error.message : "Unable to load attendance review options.");
      } finally {
        if (active) setIsLoading(false);
      }
    })();
    return () => { active = false; };
  }, [reviewOnly]);

  async function selectAttendanceFiles(nextFiles: File[], defaultCollege = uploadForm.college) {
    if (isSaving || isCheckingUploadFiles) return;
    const requestId = ++fileSelectionRequestRef.current;
    if (!defaultCollege) {
      toast.error("Select a college before uploading.");
      return;
    }
    if (!nextFiles.length) {
      setFiles([]);
      setFileDetails({});
      return;
    }

    const acceptedFiles = nextFiles.filter((nextFile) =>
      isAcceptedAttendanceFile(nextFile, acceptedFileTypes),
    );
    const rejectedCount = nextFiles.length - acceptedFiles.length;

    if (rejectedCount > 0) {
      toast.error("Unsupported file. Please upload an .xlsx or .csv file.");
    }

    if (!acceptedFiles.length) return;
    if (acceptedFiles.length > MAX_ATTENDANCE_IMPORT_FILES) {
      toast.error(`Select at most ${MAX_ATTENDANCE_IMPORT_FILES} attendance files per import.`);
      return;
    }
    const invalidFile = acceptedFiles.find((file) => file.size > MAX_ATTENDANCE_IMPORT_FILE_BYTES || file.name.length > 180);
    if (invalidFile) {
      toast.error(`${invalidFile.name}: Files must be at most 5 MB and filenames at most 180 characters.`);
      return;
    }

    setIsCheckingUploadFiles(true);
    let filesToPreview: File[] = [];
    try {
      const existingNames = masterlistActive ? new Set<string>() : await getExistingAttendanceUploadNames();
      if (fileSelectionRequestRef.current !== requestId) return;

      const seenNames = new Set<string>();
      const duplicates: string[] = [];
      filesToPreview = acceptedFiles.filter((file) => {
        const nameKey = masterlistActive ? getAttendanceUploadFileKey(file) : getAttendanceUploadFilenameKey(file.name);
        if (existingNames.has(nameKey) || seenNames.has(nameKey)) {
          duplicates.push(file.name);
          return false;
        }
        seenNames.add(nameKey);
        return true;
      });

      if (duplicates.length) {
        toast.error(
          duplicates.length === 1
            ? `File already uploaded or selected: ${duplicates[0]}. Upload blocked.`
            : `${duplicates.length} duplicate files skipped. Files already uploaded cannot be uploaded again.`,
        );
      }
      setFiles(filesToPreview);
      setFileDetails({});
      if (!filesToPreview.length) return;

    const fallbackSchoolYearId = uploadForm.schoolYearId || selectedSchoolYearId;
    const defaultEventOptions = sortByBackendEventOrder(attendanceEvents);
    const failedPreviewDetails = (message: string): AttendanceUploadFileDetails => ({
      metadata: {},
      eventOptions: defaultEventOptions,
      matchedEventId: "",
      schoolYearId: fallbackSchoolYearId,
      eventId: "",
      eventName: "",
      eventStartAt: "",
      eventEndAt: "",
      previewError: message,
      rowsTotal: 0,
      collegeLabels: [],
      previewRows: [],
      rowCollegeOverrides: {},
      rowMasterlistOverrides: {},
      reconciledRowSnapshots: {},
      rowEventOverrides: {},
      rowEventsReviewed: false,
      selectedRowNumbers: [],
      assignmentCollege: "",
      rowSearch: "",
      collegeMismatchRows: [],
      invalidCollegeRows: [],
      yearLevelScopes: [],
      mergeCandidates: [],
      mergeDecisionConfirmed: true,
      mergeIntoEventId: "",
      mergeIntoBatchIndex: null,
      forceCreateEvent: false,
      keepEventName: "existing",
      keepEventSchedule: "existing",
    });

    try {
      const previews = await previewAttendanceFile(filesToPreview, defaultCollege, fallbackSchoolYearId);
      const detailsEntries = await Promise.all(
        filesToPreview.map(async (nextFile, index) => {
          const fileKey = getAttendanceUploadFileKey(nextFile);
          const preview = previews[index];
          if (!preview) throw new Error(`No preview returned for ${nextFile.name}.`);
          if (preview.previewError) return [fileKey, failedPreviewDetails(preview.previewError)] as const;

          const metadata = extractAttendancePreviewMetadata(
            preview.detectedEvent ?? {},
            schoolYears,
          );
          const metadataSchoolYearId = metadata.schoolYearId || fallbackSchoolYearId;
          const eventRowsForUpload =
            metadataSchoolYearId && metadataSchoolYearId !== selectedSchoolYearId
              ? await listAttendanceEvents({
                  schoolYearId: metadataSchoolYearId,
                  limit: 500,
                  offset: 0,
                })
              : attendanceEvents;
          const eventOptions = sortByBackendEventOrder(eventRowsForUpload);
          const mergeCandidates = (preview.detectedEvent?.mergeCandidates ?? []).filter(
            (candidate) =>
              candidate.source === "existing" ||
              candidate.batchFileIndex === null ||
              candidate.batchFileIndex < index,
          );
          const topExistingCandidate = mergeCandidates.find(
            (candidate) => candidate.source === "existing" && candidate.eventId,
          );
          const details: AttendanceUploadFileDetails = {
            metadata,
            eventOptions,
            matchedEventId: topExistingCandidate?.eventId ?? "",
            schoolYearId: metadataSchoolYearId,
            eventId: "",
            eventName: metadata.eventName ?? "",
            eventStartAt: metadata.eventStartAt ?? "",
            eventEndAt: metadata.eventEndAt ?? "",
            previewError: "",
            rowsTotal: preview.rowsTotal,
            previewRows: preview.rows,
            rowCollegeOverrides: {},
            rowMasterlistOverrides: {},
            reconciledRowSnapshots: {},
            rowEventOverrides: {},
            rowEventsReviewed: false,
            selectedRowNumbers: [],
            assignmentCollege: "",
            rowSearch: "",
            ...getAttendanceCollegeSummary(preview.rows, {}, defaultCollege),
            mergeCandidates,
            mergeDecisionConfirmed: !mergeCandidates.some(
              (candidate) => candidate.confidence !== "low",
            ),
            mergeIntoEventId: "",
            mergeIntoBatchIndex: null,
            forceCreateEvent: false,
            keepEventName: "existing",
            keepEventSchedule: "existing",
          };

          return [fileKey, details] as const;
        }),
      );

      setFileDetails(Object.fromEntries(detailsEntries));
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unable to preview attendance files.";
      toast.error(message);
      setFileDetails(Object.fromEntries(
        filesToPreview.map((file) => [getAttendanceUploadFileKey(file), failedPreviewDetails(message)]),
      ));
    }
    } catch (error) {
      if (fileSelectionRequestRef.current === requestId) {
        setFiles([]);
        setFileDetails({});
        toast.error(
          error instanceof Error
            ? `Cannot verify previously uploaded files: ${error.message}`
            : "Cannot verify previously uploaded files. Please try again.",
        );
      }
    } finally {
      if (fileSelectionRequestRef.current === requestId) setIsCheckingUploadFiles(false);
    }
  }

  // Both entry points mount this exact review wizard. Repository Sync supplies
  // its in-memory files without navigating away or invoking the save endpoint.
  useEffect(() => {
    if (isLoading || !initialRepositoryReview) return;
    repositoryReviewRef.current = initialRepositoryReview;
    setRepositoryReviewCount(initialRepositoryReview.workbooks.length);
    setUploadForm((current) => ({ ...current, college: initialRepositoryReview.college }));
    setUploadDialogOpen(true);
    void selectAttendanceFiles(
      initialRepositoryReview.workbooks.map((entry) => entry.file),
      initialRepositoryReview.college,
    );
  }, [isLoading, initialRepositoryReview]);

  function openAttendanceCollegeReviewDialog(
    fileKey: string,
    filter: "different" | "unrecognised" | "all" | "assigned" = "different",
  ) {
    setCollegeReviewFilter(filter);
    setFileDetails((current) => {
      const details = current[fileKey];
      return details
        ? {
            ...current,
            [fileKey]: {
              ...details,
              rowSearch: "",
              selectedRowNumbers: [],
              assignmentCollege: "",
            },
          }
        : current;
    });
    setCollegeReviewFileKey(fileKey);
  }

  function assignAttendanceRowEvents(
    fileKey: string,
    rowNumbers: number[],
    assignment: AttendanceRowEventAssignment,
  ) {
    setFileDetails((current) => {
      const details = current[fileKey];
      if (!details) return current;
      const overrides = { ...details.rowEventOverrides };
      rowNumbers.forEach((rowNumber) => { overrides[String(rowNumber)] = { ...assignment }; });
      return { ...current, [fileKey]: {
        ...details, rowEventOverrides: overrides, rowEventsReviewed: false,
      } };
    });
  }

  function assignAttendanceEventGroup(
    fileKey: string,
    group: AttendanceRowEventGroup,
    selectedValue: string,
  ) {
    if (!selectedValue) return;
    if (selectedValue === "__create_event__") {
      const eventName = (eventReviewGroupNames[group.key] ?? group.eventName).trim();
      if (!eventName) {
        toast.error("Enter an event name before assigning these rows to a new event.");
        return;
      }
      const dates = eventReviewGroupDates[group.key];
      assignAttendanceRowEvents(fileKey, group.rows.map((row) => row.rowNumber), {
        eventName,
        eventStartAt: dates?.start || undefined,
        eventEndAt: dates?.end || undefined,
        forceCreateEvent: true,
      });
    } else {
      assignAttendanceRowEvents(fileKey, group.rows.map((row) => row.rowNumber), {
        eventId: selectedValue,
      });
    }
  }

  function openAttendanceEventRowReview(fileKey: string) {
    const details = fileDetails[fileKey];
    if (!details) return;
    setEventReviewSearch("");
    const groups = getAttendanceRowEventGroups(details.previewRows);
    setEventReviewGroupNames(Object.fromEntries(
      groups.map((group) => [group.key, group.eventName]),
    ));
    setEventReviewGroupDates(Object.fromEntries(groups.map((group) => [group.key, {
      start: formatDateTimeInputValue(group.eventStartAt),
      end: formatDateTimeInputValue(group.eventEndAt),
    }])));
    setEventReviewFileKey(fileKey);
  }

  function confirmAttendanceEventRowReview(fileKey: string) {
    const details = fileDetails[fileKey];
    if (!details) return;
    const unassigned = details.previewRows.filter((row) => {
      const assignment = details.rowEventOverrides[String(row.rowNumber)];
      return !assignment || !(assignment.eventId || assignment.eventName?.trim());
    });
    if (unassigned.length) {
      toast.error(`${unassigned.length} row(s) still need an explicit event assignment.`);
      return;
    }
    setFileDetails((current) => current[fileKey] ? {
      ...current,
      [fileKey]: { ...current[fileKey], rowEventsReviewed: true },
    } : current);
    setEventReviewFileKey("");
    toast.success("Row event assignments confirmed. You can now save the reviewed workbook.");
  }

  function updateAttendanceRowCollege(
    fileKey: string,
    rowNumber: number,
    college: string | null,
  ) {
    setFileDetails((current) => {
      const details = current[fileKey];
      if (!details || details.previewRows.some(row => row.rowNumber === rowNumber && hasMasterlistMatch(row))) return current;
      const overrides = { ...details.rowCollegeOverrides };
      if (college === null) delete overrides[String(rowNumber)];
      else overrides[String(rowNumber)] = college;
      return {
        ...current,
        [fileKey]: {
          ...details,
          rowCollegeOverrides: overrides,
          ...getAttendanceCollegeSummary(details.previewRows, overrides, uploadForm.college),
        },
      };
    });
  }

  function openMasterlistReconcileDialog(fileKey: string, row: ParsedAttendanceRow) {
    setReconcileResults([]);
    setReconcileSelectedId("");
    setIsReconcileSearching(true);
    const originalId = (row.masterlist_original?.studentId || row.studentId).trim();
    const originalName = (row.masterlist_original?.name || row.name).trim();
    setReconcileSearch(isPlaceholderStudentNumber(originalId) ? originalName : originalId);
    setReconcileTarget({ fileKey, row });
  }

  function confirmMasterlistReconciliation() {
    const selected = reconcileResults.find(student => student.id === reconcileSelectedId);
    if (!reconcileTarget || !selected || isSaving || isReconcileSearching) return;
    const { fileKey, row: targetRow } = reconcileTarget;
    const rowNumber = String(targetRow.rowNumber);
    setFileDetails((current) => {
      const details = current[fileKey];
      const row = details?.previewRows.find(item => item.rowNumber === targetRow.rowNumber);
      if (!details || !row) return current;
      const newCollegeOverrides = { ...details.rowCollegeOverrides };
      delete newCollegeOverrides[rowNumber];
      const newPreviewRows = details.previewRows.map((item): ParsedAttendanceRow => item.rowNumber === row.rowNumber ? {
        ...row,
        studentId: selected.student_number,
        name: `${selected.given_name}${selected.middle_initial ? " " + selected.middle_initial + "." : ""} ${selected.last_name}`,
        college: selected.college ?? undefined,
        program: selected.program ?? undefined,
        yearLevel: selected.year_level ?? undefined,
        masterlist_status: "matched_by_id",
        masterlist_original: {
          ...(row.masterlist_original ?? { studentId: row.studentId, name: row.name, college: row.college, program: row.program, yearLevel: row.yearLevel }),
          reconciledStudentNumber: selected.student_number,
        },
        warnings: (row.warnings ?? []).filter(w => !w.startsWith("Masterlist: ")),
        errors: row.errors.filter(e => !e.includes(": unrecognised college ")),
      } : item);
      return {
        ...current,
        [fileKey]: {
          ...details,
          previewRows: newPreviewRows,
          rowCollegeOverrides: newCollegeOverrides,
          rowMasterlistOverrides: { ...details.rowMasterlistOverrides, [rowNumber]: selected.student_number },
          reconciledRowSnapshots: { ...details.reconciledRowSnapshots, [rowNumber]: details.reconciledRowSnapshots[rowNumber] ?? row },
          ...getAttendanceCollegeSummary(newPreviewRows, newCollegeOverrides, uploadForm.college),
        },
      };
    });
    setReconcileTarget(null);
    toast.success(`Row ${targetRow.rowNumber} reconciled to ${selected.student_number}.`);
  }

  function undoMasterlistReconciliation(fileKey: string, rowNumber: number) {
    setFileDetails((current) => {
      const details = current[fileKey];
      const key = String(rowNumber);
      const snapshot = details?.reconciledRowSnapshots[key];
      if (!details || !snapshot) return current;
      const overrides = { ...details.rowMasterlistOverrides };
      const snapshots = { ...details.reconciledRowSnapshots };
      delete overrides[key];
      delete snapshots[key];
      const previewRows = details.previewRows.map(row => row.rowNumber === rowNumber ? snapshot : row);
      return {
        ...current,
        [fileKey]: {
          ...details,
          previewRows,
          rowMasterlistOverrides: overrides,
          reconciledRowSnapshots: snapshots,
          ...getAttendanceCollegeSummary(previewRows, details.rowCollegeOverrides, uploadForm.college),
        },
      };
    });
  }

  function updateAttendanceRowSelection(fileKey: string, rows: number[]) {
    setFileDetails((current) => {
      const details = current[fileKey];
      return details ? {
        ...current,
        [fileKey]: { ...details, selectedRowNumbers: rows },
      } : current;
    });
  }

  function updateAttendanceAssignmentCollege(fileKey: string, college: string) {
    setFileDetails((current) => {
      const details = current[fileKey];
      return details ? {
        ...current,
        [fileKey]: { ...details, assignmentCollege: college },
      } : current;
    });
  }

  function updateAttendanceRowSearch(fileKey: string, search: string) {
    setFileDetails((current) => {
      const details = current[fileKey];
      return details ? {
        ...current,
        [fileKey]: { ...details, rowSearch: search },
      } : current;
    });
  }

  function applyAttendanceCollegeAssignments(fileKey: string, clear = false) {
    setFileDetails((current) => {
      const details = current[fileKey];
      if (!details || !details.selectedRowNumbers.length || (!clear && !details.assignmentCollege)) {
        return current;
      }
      const overrides = { ...details.rowCollegeOverrides };
      details.selectedRowNumbers.forEach((rowNumber) => {
        if (details.previewRows.some(row => row.rowNumber === rowNumber && hasMasterlistMatch(row))) return;
        if (clear) delete overrides[String(rowNumber)];
        else overrides[String(rowNumber)] = details.assignmentCollege;
      });
      return {
        ...current,
        [fileKey]: {
          ...details,
          ...getAttendanceCollegeSummary(details.previewRows, overrides, uploadForm.college),
          rowCollegeOverrides: overrides,
          selectedRowNumbers: [],
        },
      };
    });
    toast.success(clear ? "Selected college assignments reset." : "College assigned to selected records.");
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    void selectAttendanceFiles(Array.from(event.target.files ?? []));
    event.target.value = "";
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDraggingFile(true);
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDraggingFile(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDraggingFile(false);
    void selectAttendanceFiles(Array.from(event.dataTransfer.files));
  }

  function removeAttendanceFile(fileKey: string) {
    setFiles((current) =>
      current.filter((currentFile) => getAttendanceUploadFileKey(currentFile) !== fileKey),
    );
    setFileDetails((current) => {
      const next = { ...current };
      delete next[fileKey];
      return next;
    });
  }

  function handleUploadEventSelect(fileKey: string, value: string) {
    // A manual selection supersedes an inferred match from the workbook name.
    // A previous exempt-only error belongs to the earlier assignment, not the
    // newly chosen event; the next save will validate exemptions for that event.
    const changedFile = files.find((file) => getAttendanceUploadFileKey(file) === fileKey);
    if (changedFile) {
      setSkippedExemptFiles((current) => current.filter((message) =>
        !message.includes(`"${changedFile.name}"`) && !message.includes(`${changedFile.name}:`),
      ));
    }
    setFileDetails((current) => {
      const details = current[fileKey];
      if (!details) return current;

      if (value === FILE_UPLOAD_EVENT_VALUE) {
        const detectedEvent = getDetectedAttendanceFileEvent(
          details.metadata,
          details.schoolYearId || selectedSchoolYearId,
        );
        if (!detectedEvent) return current;

        return {
          ...current,
          [fileKey]: {
            ...details,
            schoolYearId: detectedEvent.schoolYearId || details.schoolYearId,
            eventId: "",
            eventName: detectedEvent.eventName,
            eventStartAt: detectedEvent.eventStartAt,
            eventEndAt: detectedEvent.eventEndAt,
            mergeDecisionConfirmed: true,
            mergeIntoEventId: "",
            mergeIntoBatchIndex: null,
            forceCreateEvent: true,
            rowEventOverrides: {},
            rowEventsReviewed: false,
          },
        };
      }

      if (value === CUSTOM_UPLOAD_EVENT_VALUE) {
        return {
          ...current,
          [fileKey]: {
            ...details,
            eventId: "",
            eventName: "",
            eventStartAt: "",
            eventEndAt: "",
            mergeDecisionConfirmed: true,
            mergeIntoEventId: "",
            mergeIntoBatchIndex: null,
            forceCreateEvent: true,
            rowEventOverrides: {},
            rowEventsReviewed: false,
          },
        };
      }

      const selectedEvent = details.eventOptions.find(
        (attendanceEvent) => attendanceEvent.id === value,
      );
      if (!selectedEvent) return current;

      return {
        ...current,
        [fileKey]: {
          ...details,
          schoolYearId: selectedEvent.school_year_id || details.schoolYearId,
          eventId: selectedEvent.id,
          eventName: selectedEvent.name,
          eventStartAt: formatDateTimeInputValue(selectedEvent.event_start_at),
          eventEndAt: formatDateTimeInputValue(selectedEvent.event_end_at),
          mergeDecisionConfirmed: true,
          mergeIntoEventId: selectedEvent.id,
          mergeIntoBatchIndex: null,
          forceCreateEvent: false,
          keepEventName: "existing",
          keepEventSchedule: "existing",
          rowEventOverrides: {},
          rowEventsReviewed: false,
        },
      };
    });
  }

  function handleUploadFieldChange(
    fileKey: string,
    field: "eventName" | "eventStartAt" | "eventEndAt",
    value: string,
  ) {
    setFileDetails((current) => {
      const details = current[fileKey];
      if (!details) return current;

      return {
        ...current,
        [fileKey]: {
          ...details,
          [field]: value,
          eventId: "",
          mergeDecisionConfirmed: true,
          mergeIntoEventId: "",
          mergeIntoBatchIndex: null,
          forceCreateEvent: true,
        },
      };
    });
  }

  function openMergeDecisionDialog(fileKey: string) {
    const details = fileDetails[fileKey];
    if (!details) return;

    const fileIndex = files.findIndex(
      (file) => getAttendanceUploadFileKey(file) === fileKey,
    );
    const actionableCandidates = details.mergeCandidates.filter(
      (candidate) =>
        candidate.confidence !== "low" &&
        (candidate.source === "existing" ||
          (candidate.batchFileIndex !== null &&
            candidate.batchFileIndex < fileIndex)),
    );
    if (!actionableCandidates.length) return;

    setMergeDialogCandidateIndex(0);
    setMergeKeepEventName("existing");
    setMergeKeepEventSchedule("existing");
    setMergeDialogFileKey(fileKey);
  }

  function handleConfirmMergeDecision() {
    const details = fileDetails[mergeDialogFileKey];
    if (!details) return;
    const fileIndex = files.findIndex(
      (file) => getAttendanceUploadFileKey(file) === mergeDialogFileKey,
    );
    const candidates = details.mergeCandidates.filter(
      (candidate) =>
        candidate.confidence !== "low" &&
        (candidate.source === "existing" ||
          (candidate.batchFileIndex !== null && candidate.batchFileIndex < fileIndex)),
    );
    const candidate = candidates[mergeDialogCandidateIndex];
    if (!candidate) return;

    setFileDetails((current) => ({
      ...current,
      [mergeDialogFileKey]: {
        ...details,
        eventId: "",
        mergeDecisionConfirmed: true,
        mergeIntoEventId: candidate.source === "existing" ? candidate.eventId ?? "" : "",
        mergeIntoBatchIndex:
          candidate.source === "batch" ? candidate.batchFileIndex : null,
        forceCreateEvent: false,
        keepEventName: mergeKeepEventName,
        keepEventSchedule: mergeKeepEventSchedule,
      },
    }));
    setMergeDialogFileKey("");
  }

  function handleCreateSeparateEventDecision() {
    const details = fileDetails[mergeDialogFileKey];
    if (!details) return;

    setFileDetails((current) => ({
      ...current,
      [mergeDialogFileKey]: {
        ...details,
        eventId: "",
        mergeDecisionConfirmed: true,
        mergeIntoEventId: "",
        mergeIntoBatchIndex: null,
        forceCreateEvent: true,
        keepEventName: "incoming",
        keepEventSchedule: "incoming",
      },
    }));
    setMergeDialogFileKey("");
  }

  async function handleSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!uploadForm.college) {
      toast.error("Select a college before uploading.");
      return;
    }

    if (!files.length) {
      toast.error("Please choose at least one attendance file first.");
      return;
    }

    if (isSaving || isCheckingUploadFiles || saveDuplicateCheckRef.current) return;
    if (repositoryReviewRef.current && progress?.stage === "cancelled") return;
    saveDuplicateCheckRef.current = true;
    setIsCheckingUploadFiles(true);
    try {
      const existingNames = masterlistActive ? new Set<string>() : await getExistingAttendanceUploadNames();
      const duplicates = files.filter((file) =>
        existingNames.has(getAttendanceUploadFilenameKey(file.name)),
      );
      if (duplicates.length) {
        toast.error(
          duplicates.length === 1
            ? `Already uploaded: ${duplicates[0].name}. Remove it before saving.`
            : `${duplicates.length} file/s are already uploaded. Remove them before saving.`,
        );
        return;
      }
    } catch (error) {
      toast.error(
        error instanceof Error
          ? `Cannot verify previously uploaded files: ${error.message}`
          : "Cannot verify previously uploaded files. Please try again.",
      );
      return;
    } finally {
      saveDuplicateCheckRef.current = false;
      setIsCheckingUploadFiles(false);
    }

    const unreviewedFile = files.find((file) => {
      const details = fileDetails[getAttendanceUploadFileKey(file)];
      return !details || Boolean(details.previewError);
    });
    if (unreviewedFile) {
      toast.error(`Complete the upload preview for ${unreviewedFile.name} before saving.`);
      return;
    }

    const invalidCollegeFile = files.find(
      (file) => (fileDetails[getAttendanceUploadFileKey(file)]?.invalidCollegeRows.length ?? 0) > 0,
    );
    if (invalidCollegeFile) {
      toast.error(`Correct the unrecognised college names in ${invalidCollegeFile.name} before saving.`);
      openAttendanceCollegeReviewDialog(getAttendanceUploadFileKey(invalidCollegeFile), "unrecognised");
      return;
    }

    const unresolvedRowEvents = files.find((attendanceFile) => {
      const details = fileDetails[getAttendanceUploadFileKey(attendanceFile)];
      if (!details) return false;
      const groups = getAttendanceRowEventGroups(details.previewRows);
      return (groups.length > 1 || Object.keys(details.rowEventOverrides).length > 0) &&
        (!details.rowEventsReviewed || details.previewRows.some((row) => {
          const assignment = details.rowEventOverrides[String(row.rowNumber)];
          return !assignment || !(assignment.eventId || assignment.eventName?.trim());
        }));
    });
    if (unresolvedRowEvents) {
      toast.error(`Review and confirm every row event in ${unresolvedRowEvents.name} before saving.`);
      openAttendanceEventRowReview(getAttendanceUploadFileKey(unresolvedRowEvents));
      return;
    }

    // Never silently resolve an unconfirmed file event from its filename.
    // This caused a September workbook to match an October event with different
    // college exemptions. Each single-event workbook must have an intentional
    // existing-event choice or a confirmed create/merge decision.
    const missingEventChoice = files.find((attendanceFile) => {
      const details = fileDetails[getAttendanceUploadFileKey(attendanceFile)];
      return details && !details.rowEventsReviewed &&
        !details.eventId && !details.mergeIntoEventId &&
        details.mergeIntoBatchIndex === null && !details.forceCreateEvent;
    });
    if (missingEventChoice) {
      toast.error(`Select the event to import into for ${missingEventChoice.name} before saving.`);
      return;
    }

    const unresolvedFile = files.find((attendanceFile, index) => {
      const details = fileDetails[getAttendanceUploadFileKey(attendanceFile)];
      if (!details || details.rowEventsReviewed || details.mergeDecisionConfirmed) return false;

      return details.mergeCandidates.some(
        (candidate) =>
          candidate.confidence !== "low" &&
          (candidate.source === "existing" ||
            (candidate.batchFileIndex !== null &&
              candidate.batchFileIndex < index)),
      );
    });

    if (unresolvedFile) {
      openMergeDecisionDialog(getAttendanceUploadFileKey(unresolvedFile));
      return;
    }

    setIsSaving(true);
    let completedRepositorySyncErrors: string[] = [];
    setReconciliationReports([]);
    setProgress({
      stage: "preparing",
      percent: 1,
      message: "Preparing attendance upload batch...",
      processedRows: 0,
      totalRows: 0,
      savedRecords: 0,
      createdFines: 0,
    });

    try {
      setSkippedExemptFiles([]);
      const fileOptions = files.map((attendanceFile, index) => {
        const details = fileDetails[getAttendanceUploadFileKey(attendanceFile)];

        return {
          index,
          college: uploadForm.college,
          rowCollegeOverrides: details?.rowCollegeOverrides ?? {},
          rowMasterlistOverrides: details?.rowMasterlistOverrides ?? {},
          rowEventOverrides: details?.rowEventsReviewed ? details.rowEventOverrides : undefined,
          rowEventsReviewed: details?.rowEventsReviewed || undefined,
          fileName: attendanceFile.name,
          schoolYearId:
            details?.schoolYearId || uploadForm.schoolYearId || undefined,
          eventId: details?.eventId || undefined,
          eventName: details?.eventName.trim() || undefined,
          eventStartAt: details?.eventStartAt || undefined,
          eventEndAt: details?.eventEndAt || undefined,
          mergeIntoEventId: details?.mergeIntoEventId || undefined,
          mergeIntoBatchIndex:
            details?.mergeIntoBatchIndex === null ||
            details?.mergeIntoBatchIndex === undefined
              ? undefined
              : details.mergeIntoBatchIndex,
          forceCreateEvent: details?.forceCreateEvent || undefined,
          keepEventName: details?.keepEventName,
          keepEventSchedule: details?.keepEventSchedule,
        };
      });

      const repositorySources = repositoryReviewRef.current ? files.map(file => {
        const source = repositoryReviewRef.current!.workbooks.find(item => item.file === file);
        if (!source) throw new Error("Repository source is missing. Reopen the review before saving.");
        return { uploadId: source.uploadId, updatedAt: source.updatedAt };
      }) : undefined;
      const controller = repositorySources ? new AbortController() : undefined;
      repositorySaveController.current = controller ?? null;
      const batchResult = await saveAttendanceFile(files, {
        fileOptions, repositorySources, signal: controller?.signal,
        // Backend completion means the rows are committed, not that the
        // Repository Sync status updates and page refresh have finished.
        onProgress: (next) => setProgress(next.stage === "completed"
          ? { ...next, stage: "syncing", percent: 99,
              message: "Attendance saved. Finishing repository status updates..." }
          : { ...next, percent: Math.min(99, next.percent) }),
      });
      const filesSaved = batchResult?.filesSaved ?? 0;
      const filesSkipped = batchResult?.filesSkipped ?? 0;
      const recordsSaved = batchResult?.recordsSaved ?? 0;
      const fullyExemptImports = batchResult?.files.filter((item) =>
        item.status === "saved" && item.result?.savedRecords.length === 0 && item.exemptedRows > 0,
      ).length ?? 0;
      if (!batchResult || filesSaved + filesSkipped !== files.length || batchResult.filesFailed) {
        throw new Error("The attendance batch result was incomplete. Repository statuses were not updated.");
      }
      const skipped = batchResult.files
        .filter((item) => item.status === "skipped_exempt")
        .map((item) => item.error || `${item.fileName}: all rows are event-exempted; no attendance was imported.`);
      setSkippedExemptFiles(skipped);
      if (filesSaved === 0) {
        // A save with zero eligible rows isn't complete: keep the review
        // editable rather than showing a misleading 100% success progress.
        setProgress(null);
        toast.warning("No attendance imported. Correct the selected event or review its college/year-level exemptions.");
        return;
      }
      setReconciliationReports(
        (batchResult?.files ?? [])
          .filter((item) => item.result?.reconciliation)
          .map((item) => ({
            fileName: item.fileName,
            reconciliation: item.result!.reconciliation,
          })),
      );

      setProgress((current) => ({
        stage: "syncing",
        percent: 99,
        message: "Attendance committed. Finalizing the import and Repository Sync statuses...",
        processedRows: current?.processedRows ?? recordsSaved,
        totalRows: current?.totalRows ?? recordsSaved,
        savedRecords: recordsSaved,
        createdFines: current?.createdFines ?? 0,
        stageCounts: current?.stageCounts,
      }));

      if (batchResult?.syncWarnings?.length) {
        toast.error(batchResult.syncWarnings.join(" "), { duration: 10000 });
      } else {
        toast.success(
          `${filesSaved.toLocaleString()} file/s imported, ${recordsSaved.toLocaleString()} attendance record/s saved.` +
          (fullyExemptImports ? ` ${fullyExemptImports} fully exempt workbook(s) imported with 0 attendance records; all exemptions remain active.` : "") +
          (filesSkipped ? ` ${filesSkipped} workbook(s) require review by an older backend.` : ""),
        );
      }

      // Only mark workbooks that actually went through this review and have a
      // confirmed import ID. Never mark an unsaved, removed, or replaced file.
      const repositoryReview = repositoryReviewRef.current;
      if (repositoryReview && batchResult.repositorySyncCompleted) {
        completedRepositorySyncErrors = batchResult.syncWarnings ?? [];
        setRepositorySyncFailures(completedRepositorySyncErrors);
      } else if (repositoryReview) {
        const repositoryIdsByFile = new Map(
          repositoryReview.workbooks.map((item) => [item.file, item.uploadId]),
        );
        const syncErrors: string[] = [];
        for (const [index, file] of files.entries()) {
          setProgress((current) => current ? {
            ...current, stage: "syncing", percent: 99,
            message: `Verifying Repository Sync status (${index + 1} of ${files.length})...`,
          } : current);
          const uploadId = repositoryIdsByFile.get(file);
          if (!uploadId) continue;
          // The save endpoint guarantees that result.files retains the request
          // order. Match by index, not filename: filename formatting can differ
          // between the browser's File and the uploaded multipart payload.
          const saved = batchResult.files[index];
          // An exempt-only workbook has no import ID. Keep it pending for
          // review; never restore or mark it uploaded.
          if (saved?.status === "skipped_exempt") continue;
          const confirmedImportId = saved?.status === "saved" ? saved.result?.importId : undefined;
          try {
            if (confirmedImportId) {
              await markRepositorySync(
                "uploaded", [uploadId], "Reviewed and imported from Repository sync", confirmedImportId,
              );
            } else {
              // Recovery only succeeds when the backend finds exactly one
              // existing saved import. Never re-upload attendance to fix metadata.
              await restoreRepositoryUploadedStatus(uploadId);
            }
          } catch (error) {
            if (error instanceof Error && error.message.startsWith("Penalyze backend is missing the repository restore endpoint")) {
              syncErrors.push(`${file.name}: ${error.message}`);
              continue;
            }
            try {
              // A saved import may already exist even if the repository status
              // update failed. The backend verifies the match before marking it.
              await restoreRepositoryUploadedStatus(uploadId);
            } catch (restoreError) {
              const reason = restoreError instanceof Error ? restoreError.message
                : error instanceof Error ? error.message : "Status recovery failed";
              syncErrors.push(`${file.name}: ${reason}`);
            }
          }
        }
        completedRepositorySyncErrors = syncErrors;
        setRepositorySyncFailures(syncErrors);
        if (syncErrors.length) {
          toast.error(`Attendance was saved, but ${syncErrors.length} repository status update(s) failed. Do not import again; mark these files uploaded manually in Repository Sync.`, { duration: 6000 });
        }
      }

      if (filesSkipped) {
        // Some files really saved and were marked uploaded. Keep ONLY the
        // skipped files in the same review dialog so the user can correct
        // their event assignments without accidentally reimporting the saved
        // workbooks or losing their chosen college/row corrections.
        const skippedFiles = files.filter((_, index) =>
          batchResult.files[index]?.status === "skipped_exempt");
        const skippedFileSet = new Set(skippedFiles);
        setFiles(skippedFiles);
        setFileDetails((current) => Object.fromEntries(
          skippedFiles.flatMap((file) => {
            const key = getAttendanceUploadFileKey(file);
            return current[key] ? [[key, current[key]]] : [];
          }),
        ));
        if (repositoryReview) {
          const remainingWorkbooks = repositoryReview.workbooks.filter((item) =>
            skippedFileSet.has(item.file));
          repositoryReviewRef.current = { ...repositoryReview, workbooks: remainingWorkbooks };
          setRepositoryReviewCount(remainingWorkbooks.length);
        }
        setProgress(null);
        toast.warning(`${filesSkipped} workbook(s) remain in review. Choose the correct event or review its exemptions, then save again.`, { duration: 9000 });
        return;
      }

      repositoryReviewRef.current = null;
      setRepositoryReviewCount(0);
      setFiles([]);
      setFileDetails({});
      setUploadForm((current) => ({
        ...current,
        eventId: "",
        eventName: "",
        eventStartAt: "",
        eventEndAt: "",
      }));
      // The repository page stays in place; its own list is refreshed by the
      // completion callback. Only the full Attendance page reloads results.
      if (!reviewOnly) await loadPageData(selectedSchoolYearId);
      setProgress((current) => ({
        stage: "completed",
        percent: 100,
        message: batchResult?.syncWarnings?.length
          ? batchResult.repositorySyncCompleted ? "Attendance synchronized. Some repository statuses require review." : "Attendance files saved. Final results and fines require a manual refresh."
          : "Attendance files and final results are fully saved and refreshed.",
        processedRows: current?.processedRows ?? recordsSaved,
        totalRows: current?.totalRows ?? recordsSaved,
        savedRecords: recordsSaved,
        createdFines: current?.createdFines ?? 0,
        stageCounts: current?.stageCounts,
      }));
      setUploadDialogOpen(false);
      setProgress(null);
      if (reviewOnly) onRepositoryReviewSaved?.(completedRepositorySyncErrors, skipped);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Unable to save attendance files.";
      setProgress((current) =>
        current
          ? {
              ...current,
              stage: "cancelled",
              message: `Saving stopped: ${message}`,
            }
          : current,
      );
      toast.error(message);
    } finally {
      repositorySaveController.current = null;
      setIsSaving(false);
    }
  }

  async function handleRefreshFinalResults() {
    setIsLoading(true);

    try {
      await refreshAttendanceFinalResults({
        schoolYearId:
          selectedSchoolYearId === ALL_YEARS_VALUE
            ? undefined
            : selectedSchoolYearId,
      });
      await loadPageData(selectedSchoolYearId);
      toast.success("Final attendance results refreshed.");
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Unable to refresh final results.",
      );
    } finally {
      setIsLoading(false);
    }
  }

  function handleFinalResultSelection(id: string, checked: boolean) {
    setSelectedFinalResultIds((currentIds) => {
      if (checked) return Array.from(new Set([...currentIds, id]));
      return currentIds.filter((currentId) => currentId !== id);
    });
  }

  function handleSelectAllFinalResults(checked: boolean) {
    setSelectedFinalResultIds((currentIds) => {
      const displayedIdSet = new Set(displayedFinalResultIds);

      if (!checked) {
        return currentIds.filter((id) => !displayedIdSet.has(id));
      }

      return Array.from(new Set([...currentIds, ...displayedFinalResultIds]));
    });
  }

  async function handleDeleteSelectedFinalResults() {
    if (!selectedFinalResultIds.length) {
      toast.error("Select final attendance results to delete.");
      return;
    }

    setIsDeletingFinalResults(true);

    try {
      await deleteAttendanceFinalResultsByIds(selectedFinalResultIds);
      await loadPageData(selectedSchoolYearId);
      toast.success("Selected final attendance results deleted.");
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Unable to delete selected final attendance results.",
      );
    } finally {
      setIsDeletingFinalResults(false);
    }
  }

  async function handleDeleteAllFinalResults() {
    if (!displayedFinalResults.length) {
      toast.error("No final attendance results to delete.");
      return;
    }

    setIsDeletingFinalResults(true);

    try {
      await deleteAttendanceFinalResultsByIds(
        displayedFinalResults.map((result) => result.id),
      );

      await loadPageData(selectedSchoolYearId);
      toast.success("All final attendance results deleted.");
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Unable to delete all final attendance results.",
      );
    } finally {
      setIsDeletingFinalResults(false);
    }
  }

  async function handleOpenDeleteAttendanceImport(item: AttendanceImportRecord) {
    setDeleteImportTarget(item);
    setDeleteImportImpact(null);
    setDeleteImportConfirmation("");
    setIsLoadingDeleteImportImpact(true);

    try {
      const impact = await getAttendanceImportDeleteImpact(item.id);
      setDeleteImportImpact(impact);
    } catch (error) {
      setDeleteImportTarget(null);
      toast.error(
        error instanceof Error
          ? error.message
          : "Unable to preview the delete impact.",
      );
    } finally {
      setIsLoadingDeleteImportImpact(false);
    }
  }

  async function handleDeleteAttendanceImport() {
    const item = deleteImportTarget;
    if (!item || deleteImportConfirmation !== item.file_name) return;

    setDeletingImportId(item.id);

    try {
      await deleteAttendanceImport(item.id);
      await loadPageData(selectedSchoolYearId);
      setDeleteImportTarget(null);
      setDeleteImportImpact(null);
      setDeleteImportConfirmation("");
      toast.success("Uploaded attendance file moved to Recently deleted.");
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Unable to delete uploaded attendance file.",
      );
    } finally {
      setDeletingImportId("");
    }
  }

  async function fetchStudentSourceRecordBundle(
    result: AttendanceFinalResultRecord,
  ): Promise<StudentSourceRecordBundle> {
    const studentId = result.student_id;
    const schoolYearId = result.school_year_id ?? "";
    const [uploaded, manual] = await Promise.all([
      listAllAttendanceRecords({
        studentId,
        schoolYearId: schoolYearId || undefined,
        pageSize: 250,
        maxPages: 40,
      }),
      listAllManualAttendanceRecords({
        studentId,
        schoolYearId: schoolYearId || undefined,
        pageSize: 250,
        maxPages: 40,
      }),
    ]);

    return { studentId, schoolYearId, uploaded, manual };
  }

  async function handleOpenEventsDialog(result: AttendanceFinalResultRecord, force = false) {
    setSelectedEventChanges({});
    if (canAdjustEventAttendance && eventsDialogResult?.id !== result.id) { setEventsDialogJob(null); setEventsDialogJobChecking(true); }
    const cacheKey = `${result.id}:${result.updated_at}`;
    const cachedResult = force ? undefined : eventsDialogCacheRef.current.get(cacheKey);
    eventsDialogAbortRef.current?.abort();
    let checkpoint = eventDetailsCheckpointRef.current;
    if (force || !checkpoint || checkpoint.result.id !== result.id || checkpoint.result.updated_at !== result.updated_at) checkpoint = null;
    if (force || (!checkpoint && !eventsDialogLoadError)) eventDetailsPageSizeRef.current = 8;
    eventDetailsCheckpointRef.current = checkpoint;
    setEventsDialogResult(checkpoint?.result ?? cachedResult ?? result);
    setEventsDialogLoadError("");
    setEventsDialogLoadProgress(checkpoint ? Math.min(99,100*checkpoint.scanned/Math.max(1,checkpoint.total)) : 0);
    setEventsDialogLoadMessage(checkpoint ? `Resuming after ${checkpoint.scanned} of ${checkpoint.total} event candidates.` : "Loading this student's expected events and attendance records in small pages.");

    const controller = new AbortController();
    eventsDialogAbortRef.current = controller;
    setIsLoadingEventsDialogDetails(true);
    let timedOut = false;
    let restarted = false;
    try {
      while (!controller.signal.aborted) {
        const timer = window.setTimeout(() => { timedOut = true; controller.abort(); }, 45000);
        let rows: AttendanceFinalResultRecord[];
        try {
          rows = await listAttendanceFinalResults({
            schoolYearId: result.school_year_id ?? undefined,
            studentId: result.student_id,
            limit: 1,
            offset: 0,
            consolidatedOnly: true,
            includeEventDetails: true,
            eventDetailsPageSize: eventDetailsPageSizeRef.current,
            eventDetailsCursor: checkpoint?.cursor,
            signal: controller.signal,
          });
        } finally { window.clearTimeout(timer); }
        if (controller.signal.aborted) return;
        const detailedResult = rows.find(row => row.id === result.id) ?? rows.find(row => row.import_id === null) ?? rows[0];
        if (!detailedResult || !Array.isArray(detailedResult.event_details)) throw new Error("The student's event details could not be loaded.");
        if (checkpoint && (checkpoint.result.id !== detailedResult.id || checkpoint.result.updated_at !== detailedResult.updated_at)) {
          eventDetailsCheckpointRef.current = checkpoint = null;
          if (restarted) throw new Error("Attendance changed during loading. Resume to fetch a consistent event list.");
          restarted = true;
          setEventsDialogLoadProgress(0);
          setEventsDialogLoadMessage("Attendance changed during loading. Fetching the latest version.");
          continue;
        }
        const details = [...new Map([...(checkpoint?.result.event_details ?? []), ...detailedResult.event_details].map(event => [event.id,event])).values()].sort((left,right) =>
          (left.event_order ?? Number.MAX_SAFE_INTEGER) - (right.event_order ?? Number.MAX_SAFE_INTEGER)
          || (left.event_start_at ?? left.event_end_at ?? "9999").localeCompare(right.event_start_at ?? right.event_end_at ?? "9999")
          || left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
        const merged = {...detailedResult,event_details:details};
        const page = detailedResult.event_details_page;
        const scanned = (checkpoint?.scanned ?? 0)+(page?.scanned ?? details.length);
        setEventsDialogResult(merged);
        if (page?.nextCursor) {
          if (!page.scanned || page.nextCursor === checkpoint?.cursor) throw new Error("The event details cursor did not advance. Resume loading.");
          checkpoint = {result:merged,cursor:page.nextCursor,scanned,total:page.total};
          eventDetailsCheckpointRef.current = checkpoint;
          setEventsDialogLoadProgress(Math.min(99,100*scanned/Math.max(1,page.total)));
          setEventsDialogLoadMessage(`Checked ${scanned} of ${page.total} event candidates; ${details.length} expected events loaded.`);
          continue;
        }
        eventDetailsCheckpointRef.current = null;
        const completed = {...merged,event_details_page:undefined};
        if (eventsDialogCacheRef.current.size >= 64) eventsDialogCacheRef.current.clear();
        eventsDialogCacheRef.current.set(`${completed.id}:${completed.updated_at}`, completed);
        setEventsDialogResult(completed);
        setFinalResults(current => current.map(row => row.id === completed.id ? completed : row));
        setEventsDialogLoadProgress(100);
        setEventsDialogLoadMessage(`Loaded ${details.length} expected event/s.`);
        break;
      }
    } catch (error) {
      if (eventsDialogAbortRef.current !== controller || (controller.signal.aborted && !timedOut)) return;
      if (timedOut || isDatabaseBusy(error)) eventDetailsPageSizeRef.current = Math.max(1,Math.floor(eventDetailsPageSizeRef.current/2));
      setEventsDialogLoadError(timedOut ? "The database is taking too long. Resume from the last loaded event page." : error instanceof Error ? error.message : "Unable to load event details.");
      setEventsDialogLoadMessage("Previously loaded event pages are retained.");
    } finally {
      if (eventsDialogAbortRef.current === controller) {
        eventsDialogAbortRef.current = null;
        setIsLoadingEventsDialogDetails(false);
      }
    }
  }

  function pauseEventDetails() {
    eventsDialogAbortRef.current?.abort();
    eventsDialogAbortRef.current = null;
    setIsLoadingEventsDialogDetails(false);
    setEventsDialogLoadError("Loading paused. Resume from the last loaded event page.");
  }

  function applySavedJobProgress(progress: MasterlistProgress) {
    const stage: StudentEventUpdateStage = progress.message.startsWith("Waiting for another") ? "waiting_for_lock"
      : progress.stage === "parsing" ? "validating"
      : progress.stage === "reconciling_records" || progress.stage === "syncing_absences" ? "saving_override"
      : progress.stage === "finalizing" ? "committing"
      : progress.stage === "refreshing_calculations" ? "refreshing_penalties" : progress.stage === "refreshing_final_results" || progress.stage === "refreshing_penalties" ? progress.stage : "validating";
    setSavingEventProgress(current => current ? {...current,stage,percent:Math.max(current.percent,Math.min(89,progress.percent)),message:progress.message} : current);
  }

  async function refreshAffectedFinalResults(result: AttendanceFinalResultRecord) {
    if (!result.school_year_id) return;
    const requestId=loadRequestIdRef.current;
    try {
      const rows=await listAllAttendanceFinalResults({schoolYearId:result.school_year_id,pageSize:200});
      if (loadRequestIdRef.current!==requestId) return;
      setFinalResults(current => sortByBackendEventOrder([...current.filter(row=>row.school_year_id!==result.school_year_id),...rows]));
    } catch (error) {
      toast.error("Other student totals may be out of date. Refresh attendance results to reload them.");
    }
  }

  async function resumeStudentEventJob(job: MaintenanceJob) {
    const result=eventsDialogResult;
    if (!result || savingEventInFlightRef.current || job.status === "running") return;
    const controller=new AbortController();
    eventSaveAbortRef.current=controller;
    savingEventInFlightRef.current=true;
    setSavingEventId("__batch__");
    setSavingEventElapsedSeconds(0);
    setSavingEventProgress({stage:"validating",percent:Math.min(89,job.percent),message:job.message??"Resuming saved attendance adjustments.",eventName:result.name,action:"Updating"});
    try {
      const completed=await runMaintenanceJob(job.id,applySavedJobProgress,controller.signal);
      if(completed.status!=="completed") throw new Error("Operation paused. Resume from the saved checkpoint.");
      setEventsDialogJob(null);
      eventsDialogCacheRef.current.clear();

      await handleOpenEventsDialog(result,true);
      if ((completed.result as {requiresTableRefresh?:boolean} | null)?.requiresTableRefresh) void refreshAffectedFinalResults(result);
      toast.success("Saved attendance adjustments completed.");
    } catch(error) {
      if(!controller.signal.aborted) toast.error(error instanceof Error?error.message:"Unable to resume attendance adjustments.");
    } finally {
      eventSaveAbortRef.current=null;
      savingEventInFlightRef.current=false;
      setSavingEventId(null);
      setSavingEventProgress(null);
      setEventsDialogJobRevision(value=>value+1);
    }
  }

  async function handleChangeStudentEventAttendance(eventId: string, attended: boolean) {
    await handleChangeStudentEventAttendances([{ eventId, attended }]);
  }

  async function handleChangeStudentEventAttendances(changes: StudentEventAttendanceChange[]) {
    const result = eventsDialogResult;
    if (!result || !canAdjustEventAttendance || savingEventInFlightRef.current || isEventAdjustmentBusy) return;

    // Keep one target status per event and exclude stale selections.
    const eligibleDetails = new Map((result.event_details ?? []).map((event) => [event.id, event]));
    const uniqueChanges = Array.from(
      new Map(changes.map((change) => [change.eventId, change])).values(),
    ).filter((change) => {
      const current = eligibleDetails.get(change.eventId);
      return current && current.attended !== change.attended;
    });
    if (!uniqueChanges.length) {
      toast.info("No attendance changes to save.");
      return;
    }
    if (uniqueChanges.length > 10000) {
      toast.error("Select no more than 10,000 events per update.");
      return;
    }

    const onlyChange = uniqueChanges.length === 1 ? uniqueChanges[0] : null;
    const eventName = onlyChange
      ? eligibleDetails.get(onlyChange.eventId)?.name ?? "selected event"
      : `${uniqueChanges.length} selected events`;
    const action = onlyChange
      ? onlyChange.attended ? "Adding" : "Removing"
      : "Updating";

    const controller = new AbortController();
    eventSaveAbortRef.current = controller;
    savingEventInFlightRef.current = true;
    setSavingEventId(onlyChange?.eventId ?? "__batch__");
    setSavingEventElapsedSeconds(0);
    setSavingEventProgress({
      stage: "validating",
      percent: 2,
      message: `Sending ${uniqueChanges.length} attendance adjustment${uniqueChanges.length === 1 ? "" : "s"} to the server in one batch.`,
      eventName,
      action,
    });

    let savedOnServer = false;
    try {
      const response = await updateStudentEventAttendancesWithProgress(
        result.id, uniqueChanges,
        (progress) => setSavingEventProgress(current => current ? {...current,...progress,percent:Math.max(current.percent,Math.min(89,progress.percent))} : current),
        controller.signal,
      );
      savedOnServer = true;
      setEventsDialogJob(null);
      setSavingEventProgress(current => current ? {...current,stage:"refreshing_student",percent:91,message:`${response.updatedCount} event correction(s) committed. Reloading only this student.`} : current);
      eventsDialogCacheRef.current.clear();
      await handleOpenEventsDialog(result,true);
      if (response.requiresTableRefresh) void refreshAffectedFinalResults(result);
      toast.success(`${response.updatedCount} of ${response.totalCount} event attendance statuses updated.`);
    } catch (error) {
      if (!controller.signal.aborted) toast.error(error instanceof Error ? error.message : "Unable to update event attendance.", savedOnServer ? {description:"Changes were saved. Resume loading event details."} : {description:"Check for a saved operation and use Resume instead of submitting the changes again."});
    } finally {
      eventSaveAbortRef.current=null;
      savingEventInFlightRef.current = false;
      setSavingEventId(null);
      setSavingEventProgress(null);
      setEventsDialogJobRevision(value=>value+1);
    }
  }

  function handleOpenEditFinalResult(result: AttendanceFinalResultRecord) {
    const nextForm: FinalResultFormState = {
      id: result.id,
      originalStudentId: result.student_id,
      schoolYearId: result.school_year_id ?? "",
      studentId: result.student_id,
      name: result.name,
      yearLevel: result.year_level ?? "",
      college: result.college ?? "",
      program: result.program ?? "",
      institution: result.institution ?? "",
      totalAbsences: String(result.total_absences ?? 0),
      latestScannedAt: formatDateTimeInputValue(result.latest_scanned_at),
      remarks: "",
    };
    setFinalResultForm(nextForm);
    setInitialFinalResultForm(nextForm);
    setSelectedFinalResultSaveFields([]);
    setSelectedFinalResultSourceRecordIds([]);
    setEditSourceRecords(emptyStudentSourceRecordBundle);
    setFinalResultDialogOpen(true);
    setIsLoadingEditSourceRecords(true);

    void fetchStudentSourceRecordBundle(result)
      .then((bundle) => setEditSourceRecords(bundle))
      .catch((error) => {
        toast.error(
          error instanceof Error
            ? error.message
            : "Unable to load the source records for editing.",
        );
      })
      .finally(() => setIsLoadingEditSourceRecords(false));
  }

  function handleFinalResultDialogOpenChange(open: boolean) {
    if (!open && isSavingFinalResult) return;

    setFinalResultDialogOpen(open);

    if (!open) {
      setFinalResultForm(emptyFinalResultForm);
      setInitialFinalResultForm(emptyFinalResultForm);
      setSelectedFinalResultSaveFields([]);
      setSelectedFinalResultSourceRecordIds([]);
      setEditSourceRecords(emptyStudentSourceRecordBundle);
      setIsLoadingEditSourceRecords(false);
      setFinalResultSaveProgress(null);
    }
  }

  function handleFinalResultFieldChange(
    field: keyof FinalResultFormState,
    value: string,
  ) {
    const nextForm = {
      ...finalResultForm,
      [field]: value,
    };
    setFinalResultForm(nextForm);

    const saveField = field as FinalResultSaveField;
    if (!(saveField in FINAL_RESULT_SAVE_FIELD_LABELS)) return;

    setSelectedFinalResultSaveFields((current) => {
      const hasChanged = hasFinalResultFieldChanged(
        saveField,
        nextForm,
        initialFinalResultForm,
      );
      if (hasChanged) return Array.from(new Set([...current, saveField]));
      return current.filter((item) => item !== saveField);
    });
  }

  function handleFinalResultSaveFieldSelection(
    field: FinalResultSaveField,
    checked: boolean,
  ) {
    setSelectedFinalResultSaveFields((current) => {
      if (checked) return Array.from(new Set([...current, field]));
      return current.filter((item) => item !== field);
    });
  }

  function handleFinalResultSourceRecordSelection(id: string, checked: boolean) {
    setSelectedFinalResultSourceRecordIds((current) => {
      if (checked) return Array.from(new Set([...current, id]));
      return current.filter((item) => item !== id);
    });
  }

  function getFinalResultSourceRecordExemptionReason(
    record: AttendanceRecord | ManualAttendanceRecord,
  ) {
    if (!record.event_id) return "";
    const attendanceEvent = attendanceEvents.find(
      (item) => item.id === record.event_id,
    );
    if (!attendanceEvent) return "";

    const college = record.college ?? "";
    const yearLevel = record.year_level ?? "";

    if (isCollegeExemptFromEvent(attendanceEvent, college)) {
      return `${college || "This college"} is exempted from ${attendanceEvent.name}.`;
    }

    if (isYearLevelExemptFromEvent(attendanceEvent, yearLevel, college)) {
      return `${yearLevel || "This year level"} is exempted from ${attendanceEvent.name}.`;
    }

    return "";
  }

  async function handleSaveFinalResult(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();

    const originalResult = finalResults.find(
      (result) => result.id === finalResultForm.id,
    );

    if (!originalResult) {
      toast.error("Final result record was not found.");
      return;
    }

    const changedFields = (
      Object.keys(FINAL_RESULT_SAVE_FIELD_LABELS) as FinalResultSaveField[]
    ).filter((field) =>
      hasFinalResultFieldChanged(
        field,
        finalResultForm,
        initialFinalResultForm,
      ),
    );
    const changedFieldSet = new Set(changedFields);
    const fieldsToSave = selectedFinalResultSaveFields.filter((field) =>
      changedFieldSet.has(field),
    );
    const profileFields = fieldsToSave.filter(
      (field): field is AttendanceFinalResultProfileField =>
        FINAL_RESULT_PROFILE_SAVE_FIELDS.includes(
          field as AttendanceFinalResultProfileField,
        ),
    );
    const sourceFields = fieldsToSave.filter((field) =>
      FINAL_RESULT_SOURCE_SAVE_FIELDS.includes(field),
    );
    const sourceFieldSet = new Set(sourceFields);

    if (!fieldsToSave.length) {
      toast.error("Choose at least one changed field to save.");
      return;
    }

    if (
      profileFields.includes("studentId") &&
      !finalResultForm.studentId.trim()
    ) {
      toast.error("Student ID is required.");
      return;
    }

    if (profileFields.includes("name") && !finalResultForm.name.trim()) {
      toast.error("Name is required.");
      return;
    }

    const totalAbsences = Number(finalResultForm.totalAbsences);
    if (
      sourceFieldSet.has("totalAbsences") &&
      (!Number.isInteger(totalAbsences) || totalAbsences < 0)
    ) {
      toast.error("Total absences must be a whole number.");
      return;
    }

    let selectedSourceRecords: Array<AttendanceRecord | ManualAttendanceRecord> = [];

    if (sourceFields.length) {
      const sourceResult = {
        ...originalResult,
        student_id: finalResultForm.originalStudentId,
      };
      const hasMatchingSourceBundle =
        normalizeStudentId(editSourceRecords.studentId) ===
          normalizeStudentId(finalResultForm.originalStudentId) &&
        editSourceRecords.schoolYearId === (originalResult.school_year_id ?? "");
      let sourceBundle = editSourceRecords;
      try {
        sourceBundle = hasMatchingSourceBundle
          ? editSourceRecords
          : await fetchStudentSourceRecordBundle(sourceResult);
      } catch (error) {
        toast.error(
          error instanceof Error
            ? error.message
            : "Unable to load the selected source attendance records.",
        );
        return;
      }

      if (!hasMatchingSourceBundle) {
        setEditSourceRecords(sourceBundle);
      }

      const sourceRecords = getStudentSourceRecords(
        sourceResult,
        sourceBundle.uploaded,
        sourceBundle.manual,
      );
      const selectedSourceIdSet = new Set(selectedFinalResultSourceRecordIds);
      selectedSourceRecords = sourceRecords.filter((record) =>
        selectedSourceIdSet.has(record.id),
      );

      if (!selectedSourceRecords.length) {
        toast.error(
          "Choose at least one source attendance record for the attendance fields you selected.",
        );
        return;
      }

      const blockedRecords = selectedSourceRecords
        .map((record) => ({
          record,
          reason: getFinalResultSourceRecordExemptionReason(record),
        }))
        .filter((item) => item.reason);

      if (blockedRecords.length) {
        const first = blockedRecords[0];
        const eventName =
          first.record.event_name || "this exempted attendance event";
        const cleanupLocation =
          "attendance_type" in first.record
            ? "Manual Attendance"
            : "the uploaded attendance source";
        toast.error(
          `${first.reason} Unselect ${eventName} here. The exempted row is ignored by final attendance calculations and can be removed from ${cleanupLocation} if it should no longer exist.`,
        );
        return;
      }
    }

    const progressSteps: LoadingStatusStep[] = [
      {
        label: "Prepare changes",
        status: "loading",
        detail: `${fieldsToSave.length} selected field${fieldsToSave.length === 1 ? "" : "s"}`,
      },
      ...(selectedSourceRecords.length
        ? [
            {
              label: "Save source rows",
              status: "pending" as const,
              detail: `${selectedSourceRecords.length} selected record${selectedSourceRecords.length === 1 ? "" : "s"}`,
            },
          ]
        : []),
      ...(profileFields.length
        ? [
            {
              label: "Save student details",
              status: "pending" as const,
              detail: `${profileFields.length} selected detail${profileFields.length === 1 ? "" : "s"}`,
            },
          ]
        : []),
      { label: "Refresh page", status: "pending", detail: "Waiting" },
    ];
    const totalWorkUnits =
      1 + selectedSourceRecords.length + (profileFields.length ? 1 : 0) + 1;
    let completedWorkUnits = 1;
    const getSaveProgress = () =>
      Math.min(100, Math.round((completedWorkUnits / totalWorkUnits) * 100));

    setIsSavingFinalResult(true);
    setFinalResultSaveProgress({
      title: "Saving selected attendance changes",
      progress: getSaveProgress(),
      detail:
        selectedSourceRecords.length > 0
          ? "Only the checked source records and selected fields will be changed."
          : "Only the selected student details will be changed. Attendance source rows will not be rewritten.",
      steps: progressSteps.map((step) =>
        step.label === "Prepare changes"
          ? { ...step, status: "done", detail: "Selected changes are ready" }
          : step,
      ),
    });

    try {
      let savedSourceRecords = 0;
      let mergedIntoExistingStudent = false;

      for (const [recordIndex, record] of selectedSourceRecords.entries()) {
        const recordNumber = recordIndex + 1;
        const recordLabel = record.event_name || `source record ${recordNumber}`;

        setFinalResultSaveProgress((current) =>
          current
            ? {
                ...current,
                detail: `Saving selected source record ${recordNumber} of ${selectedSourceRecords.length}: ${recordLabel}.`,
                steps: current.steps.map((step) =>
                  step.label === "Save source rows"
                    ? {
                        ...step,
                        status: "loading",
                        detail: `${savedSourceRecords} of ${selectedSourceRecords.length} saved`,
                      }
                    : step,
                ),
              }
            : current,
        );

        const payload: ManualAttendanceInput = {
          schoolYearId: record.school_year_id ?? undefined,
          eventId: record.event_id ?? undefined,
          eventName: record.event_name ?? undefined,
          scannedAt: sourceFieldSet.has("latestScannedAt")
            ? finalResultForm.latestScannedAt || undefined
            : record.scanned_at || undefined,
          studentId: record.student_id,
          name: record.name,
          yearLevel: record.year_level ?? "",
          college: record.college ?? "",
          program: record.program ?? "",
          institution: record.institution ?? "",
          noOfAbsences: sourceFieldSet.has("totalAbsences")
            ? totalAbsences
            : Number(record.no_of_absences ?? 0),
          remarks: sourceFieldSet.has("remarks")
            ? finalResultForm.remarks.trim()
            : record.remarks ?? undefined,
          attendanceType:
            "attendance_type" in record ? record.attendance_type : undefined,
        };

        await updateAttendanceRecord(record.id, payload);
        savedSourceRecords += 1;
        completedWorkUnits += 1;

        setFinalResultSaveProgress((current) =>
          current
            ? {
                ...current,
                progress: getSaveProgress(),
                detail: `Saved ${savedSourceRecords} of ${selectedSourceRecords.length} selected source record${selectedSourceRecords.length === 1 ? "" : "s"}.`,
                steps: current.steps.map((step) =>
                  step.label === "Save source rows"
                    ? {
                        ...step,
                        status:
                          savedSourceRecords === selectedSourceRecords.length
                            ? "done"
                            : "loading",
                        detail: `${savedSourceRecords} of ${selectedSourceRecords.length} saved`,
                      }
                    : step,
                ),
              }
            : current,
        );
      }

      if (profileFields.length) {
        setFinalResultSaveProgress((current) =>
          current
            ? {
                ...current,
                detail:
                  "Saving the selected student details in one operation without resaving attendance events.",
                steps: current.steps.map((step) =>
                  step.label === "Save student details"
                    ? {
                        ...step,
                        status: "loading",
                        detail: "Updating canonical student profile",
                      }
                    : step,
                ),
              }
            : current,
        );

        const savedProfile = await updateAttendanceFinalResultProfile(originalResult.id, {
          fields: profileFields,
          studentId: finalResultForm.studentId.trim(),
          name: finalResultForm.name.trim(),
          yearLevel: finalResultForm.yearLevel.trim(),
          college: finalResultForm.college.trim(),
          program: finalResultForm.program.trim(),
          institution: finalResultForm.institution.trim(),
        }, (profileProgress) => {
          setFinalResultSaveProgress((current) => current ? {
            ...current,
            progress: Math.min(99, Math.round((completedWorkUnits + Math.min(100, Math.max(0, profileProgress.percent)) / 100) / totalWorkUnits * 100)),
            detail: profileProgress.message,
            steps: current.steps.map((step) => step.label === "Save student details"
              ? { ...step, status: "loading", detail: profileProgress.message }
              : step),
          } : current);
        });
        mergedIntoExistingStudent = savedProfile.mergedIntoExistingStudent;
        completedWorkUnits += 1;

        setFinalResultSaveProgress((current) =>
          current
            ? {
                ...current,
                progress: getSaveProgress(),
                detail: "Selected student details saved. Refreshing the page.",
                steps: current.steps.map((step) =>
                  step.label === "Save student details"
                    ? { ...step, status: "done", detail: "Student details saved" }
                    : step,
                ),
              }
            : current,
        );
      }

      setFinalResultSaveProgress((current) =>
        current
          ? {
              ...current,
              detail: "Loading the updated attendance results.",
              steps: current.steps.map((step) =>
                step.label === "Refresh page"
                  ? { ...step, status: "loading", detail: "Loading updated results" }
                  : step,
              ),
            }
          : current,
      );

      await loadPageData(selectedSchoolYearId);
      completedWorkUnits += 1;

      setFinalResultSaveProgress((current) =>
        current
          ? {
              ...current,
              progress: getSaveProgress(),
              detail: "All selected changes were saved successfully.",
              steps: current.steps.map((step) =>
                step.label === "Refresh page"
                  ? { ...step, status: "done", detail: "Updated results loaded" }
                  : step,
              ),
            }
          : current,
      );

      setFinalResultDialogOpen(false);
      setFinalResultForm(emptyFinalResultForm);
      setInitialFinalResultForm(emptyFinalResultForm);
      setSelectedFinalResultSaveFields([]);
      setSelectedFinalResultSourceRecordIds([]);
      setEditSourceRecords(emptyStudentSourceRecordBundle);
      setIsLoadingEditSourceRecords(false);
      setFinalResultSaveProgress(null);
      toast.success(
        mergedIntoExistingStudent
          ? "Student IDs merged. Existing attendance and corrections were combined."
          : "Selected attendance changes saved.",
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Unable to update final attendance result.";

      setFinalResultSaveProgress((current) =>
        current
          ? {
              ...current,
              detail: `Saving stopped: ${message}`,
              steps: current.steps.map((step) =>
                step.status === "loading"
                  ? { ...step, status: "pending", detail: "Stopped before completion" }
                  : step,
              ),
            }
          : current,
      );
      toast.error(message);
    } finally {
      setIsSavingFinalResult(false);
    }
  }

  const changedFinalResultSaveFields = (
    Object.keys(FINAL_RESULT_SAVE_FIELD_LABELS) as FinalResultSaveField[]
  ).filter((field) =>
    hasFinalResultFieldChanged(
      field,
      finalResultForm,
      initialFinalResultForm,
    ),
  );
  const selectedChangedFinalResultSaveFields =
    selectedFinalResultSaveFields.filter((field) =>
      changedFinalResultSaveFields.includes(field),
    );
  const selectedFinalResultSourceFields =
    selectedChangedFinalResultSaveFields.filter((field) =>
      FINAL_RESULT_SOURCE_SAVE_FIELDS.includes(field),
    );
  const editFinalResult = finalResults.find(
    (result) => result.id === finalResultForm.id,
  );
  const loadedEditSourceRecords = editFinalResult
    ? getStudentSourceRecords(
        {
          ...editFinalResult,
          student_id: finalResultForm.originalStudentId,
        },
        editSourceRecords.uploaded,
        editSourceRecords.manual,
      )
    : [];
  const eligibleEditSourceRecordIds = loadedEditSourceRecords
    .filter((record) => !getFinalResultSourceRecordExemptionReason(record))
    .map((record) => record.id);

  return (
    <main className={reviewOnly ? "contents" : "min-h-svh w-full min-w-0 max-w-full px-4 py-5 text-foreground sm:px-6 lg:px-8"}>
      {/* Review dialogs portal to document.body, so the repository page stays
          visible while the Attendance page's unrelated tables stay hidden. */}
      <div className={reviewOnly ? "hidden" : "mx-auto flex max-w-400 flex-col gap-5"}>
        <section className="rounded-2xl border bg-card p-5 shadow-sm">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div>
              <p className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                Attendance
              </p>
              <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
                File-upload attendance records
              </h1>
              <p className="mt-3 max-w-3xl text-sm leading-6 text-muted-foreground">
                Upload attendance files, finalize merged results, and review all
                uploaded and manual attendance records by Student ID.
              </p>
            </div>

            <div className="w-full max-w-64 lg:text-right">
              <SchoolYearBadge
                label={selectedSchoolYearLabel}
                className="w-full justify-center lg:w-auto"
              />
            </div>
          </div>
        </section>

        <section className="grid gap-4 md:grid-cols-4">
          <div className="rounded-2xl border bg-card p-5">
            <p className="text-sm font-bold text-muted-foreground">
              School Year / Semester
            </p>
            <p className="mt-2 text-2xl font-semibold">
              {selectedSchoolYearLabel}
            </p>
          </div>
          <div className="rounded-2xl border bg-card p-5">
            <p className="text-sm font-bold text-muted-foreground">
              Final Results
            </p>
            <p className="mt-2 text-2xl font-semibold">
              {formatNumber(summary.totalStudents)}
            </p>
          </div>
          <div className="rounded-2xl border bg-card p-5">
            <p className="text-sm font-bold text-muted-foreground">
              Perfect Attendance
            </p>
            <p className="mt-2 text-2xl font-semibold">
              {formatNumber(summary.perfectAttendance)}
            </p>
          </div>
          <div className="rounded-2xl border bg-card p-5">
            <p className="text-sm font-bold text-muted-foreground">
              Total Absences
            </p>
            <p className="mt-2 text-2xl font-semibold">
              {formatNumber(summary.totalAbsences)}
            </p>
          </div>
        </section>

        <section className="rounded-2xl border bg-card p-5 shadow-sm">
          <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h2 className="text-lg font-semibold">Upload attendance file</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Drag and drop or choose one or more .xlsx or .csv files.
              </p>
            </div>
            <div className="flex min-w-0 flex-col flex-wrap gap-3 sm:flex-row">
              <Button
                type="button"
                onClick={() => {
                  setProgress(null);
                  setUploadCollegeDialogOpen(true);
                }}
                className="min-h-10 h-auto w-full min-w-0 whitespace-normal rounded-xl px-4 font-semibold sm:w-auto sm:px-6"
              >
                Upload Attendance File
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={handleRefreshFinalResults}
                disabled={isSaving || isLoading}
                className="min-h-10 h-auto w-full min-w-0 whitespace-normal rounded-xl px-4 font-semibold sm:w-auto sm:px-5"
              >
                Refresh Final Results
              </Button>
            </div>
          </div>
          {progress ? (
            <div className="mt-5 rounded-2xl border bg-background p-4">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 text-sm font-bold">
                <span className="min-w-0 flex-1 wrap-anywhere">{progress.message}</span>
                <span className="shrink-0">{progress.percent}%</span>
              </div>
              <Progress value={progress.percent} className="mt-3 h-3" />
              <p className="mt-2 text-xs font-semibold text-muted-foreground wrap-anywhere">
                {progress.stageCounts
                  ? `parsed ${formatNumber(progress.stageCounts.parsed)} → normalized ${formatNumber(progress.stageCounts.normalized)} → valid ${formatNumber(progress.stageCounts.valid)} → merged ${formatNumber(progress.stageCounts.merged)} → saved ${formatNumber(progress.stageCounts.saved)} → distinct final results ${formatNumber(progress.stageCounts.distinctFinalResults)}`
                  : `${formatNumber(progress.savedRecords)} saved record/s from ${formatNumber(progress.totalRows)} row/s`}
              </p>
            </div>
          ) : null}
          {skippedExemptFiles.length > 0 && (
            <div role="alert" className="mt-4 rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 text-sm">
              <p className="font-semibold">Fully exempt workbooks were not imported</p>
              <p className="mt-1">No attendance was saved for these files. Verify the selected event and its college/year-level exemptions in Events. Repository workbooks remain pending.</p>
              <ul className="mt-2 list-disc pl-5">{skippedExemptFiles.map((message, index) => <li key={index} className="wrap-break-word">{message}</li>)}</ul>
            </div>
          )}
          {repositorySyncFailures.length > 0 && (
            <div role="alert" className="mt-4 rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 text-sm">
              <p className="font-semibold">Attendance saved, but {repositorySyncFailures.length} repository status update(s) need attention.</p>
              <p className="mt-1">Do not reimport these workbooks. Mark their existing imports uploaded manually in Repository Sync.</p>
              <ul className="mt-2 list-disc pl-5">{repositorySyncFailures.map((error, index) => <li key={index} className="wrap-break-word">{error}</li>)}</ul>
            </div>
          )}
          {reconciliationReports.map(({ fileName, reconciliation }) => {
            const mergedCount = reconciliation.rowsMerged.reduce(
              (total, item) => total + Math.max(0, item.sourceRowNumbers.length - 1),
              0,
            );
            const hasWarning =
              reconciliation.rowsSaved !== reconciliation.rowsInSource ||
              reconciliation.rowsInvalid.length > 0 ||
              reconciliation.rowsMerged.length > 0 ||
              (reconciliation.rowsExempted?.length ?? 0) > 0;
            if (!hasWarning) return null;

            return (
              <details key={fileName} className="mt-4 rounded-2xl border bg-background p-4">
                <summary className="cursor-pointer text-sm font-semibold wrap-anywhere">
                  {fileName}: {reconciliation.rowsInSource.toLocaleString()} rows in file, {reconciliation.rowsSaved.toLocaleString()} saved
                  {mergedCount ? ` — ${mergedCount} row/s merged` : ""}
                  {reconciliation.rowsInvalid.length ? ` — ${reconciliation.rowsInvalid.length} invalid row/s` : ""}
                  {reconciliation.rowsExempted?.length ? ` — ${reconciliation.rowsExempted.length} exempted row/s excluded` : ""}
                </summary>
                <div className="mt-3 min-w-0 space-y-2 text-xs text-muted-foreground wrap-anywhere">
                  <p>
                    parsed {reconciliation.stageCounts.parsed} → normalized {reconciliation.stageCounts.normalized} → valid {reconciliation.stageCounts.valid} → merged {reconciliation.stageCounts.merged} → saved {reconciliation.stageCounts.saved} → distinct final results {reconciliation.stageCounts.distinctFinalResults}
                  </p>
                  {(reconciliation.rowsExempted ?? []).map((item) => (
                    <p key={`exempted-${item.rowNumber}-${item.studentId}-${item.eventName}`}>
                      Row {item.rowNumber}{item.studentId ? ` (${item.studentId})` : ""}: excluded from {item.eventName} — {item.reason}. No attendance saved for this event.
                    </p>
                  ))}
                  {reconciliation.rowsMerged.map((item) => {
                    const hasNameMismatch = item.names.length > 1;

                    return (
                      <p key={`${item.mergeKey}-${item.sourceRowNumbers.join("-")}`}>
                        {hasNameMismatch
                          ? `Name mismatch warning: Student ID ${item.studentId || "—"} on rows ${item.sourceRowNumbers.join(" and ")} used different names (${item.names.join(" / ")}); merged as one attendee because Student ID is the source of truth.`
                          : `Merged duplicate: Student ID ${item.studentId || "—"} on rows ${item.sourceRowNumbers.join(" and ")}${item.names.length ? ` (${item.names.join(" / ")})` : ""}.`}
                      </p>
                    );
                  })}
                  {reconciliation.rowsInvalid.map((item) => (
                    <p key={`invalid-${item.rowNumber}-${item.studentId}`}>
                      Row {item.rowNumber}{item.studentId ? ` (${item.studentId})` : ""}: {item.errors.join(" ")}
                    </p>
                  ))}
                </div>
              </details>
            );
          })}
        </section>

        <CollegeSelectDialog
          open={uploadCollegeDialogOpen}
          onOpenChange={setUploadCollegeDialogOpen}
          title="Which college is this upload for?"
          description="Choose the default college for blank rows. You can assign other colleges to individual records before saving."
          confirmLabel="Continue"
          initialCollege={uploadForm.college}
          onConfirm={(college) => {
            setUploadForm((current) => ({ ...current, college }));
            setFiles([]);
            setFileDetails({});
            setUploadDialogOpen(true);
          }}
        />

        <Dialog
          open={uploadDialogOpen}
          onOpenChange={(open) => {
            if (!open && isSaving) return;
            setUploadDialogOpen(open);
            if (!open) {
              repositoryReviewRef.current = null;
              setRepositoryReviewCount(0);
              fileSelectionRequestRef.current += 1;
              setIsCheckingUploadFiles(false);
              setCollegeReviewFileKey("");
              setEventReviewFileKey("");
              setProgress(null);
              setUploadForm((current) => ({ ...current, college: "" }));
              setFiles([]);
              setFileDetails({});
              if (reviewOnly) onRepositoryReviewClose?.();
            }
          }}
        >
          <DialogContent
            className="attendance-upload-dialog min-w-0 max-w-full overflow-y-auto sm:max-w-4xl"
            onCloseAutoFocus={() => {
              setUploadForm((current) => ({ ...current, college: "" }));
            }}
          >
            <DialogHeader>
              <DialogTitle>{repositoryReviewCount ? "Review repository attendance files" : "Upload attendance file"}</DialogTitle>
              <DialogDescription>
                {repositoryReviewCount
                  ? skippedExemptFiles.length
                    ? `${repositoryReviewCount} exempt-only workbook(s) remain. Already-saved workbooks were removed from this review; correct the event assignments before retrying.`
                    : progress ? `${repositoryReviewCount} workbook(s) in the current import. Do not reimport while synchronization is unfinished.` : `${repositoryReviewCount} workbook(s) came from Repository Sync. Review individual college assignments and event merges, then save only when everything is correct. No files have been imported yet.`
                  : "Select attendance files and review detected event details before importing."}
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={handleSubmit} className="grid min-w-0 grid-cols-1 gap-4 [&>*]:min-w-0 lg:grid-cols-5">
              {skippedExemptFiles.length > 0 && (
                <div role="alert" className="lg:col-span-5 rounded-xl border border-amber-500/50 bg-amber-500/5 p-3 text-sm">
                  <p className="font-semibold">No attendance was saved for these exempted files:</p>
                  <ul className="mt-2 list-disc pl-5">{skippedExemptFiles.map((message, index) => <li key={index} className="wrap-break-word">{message}</li>)}</ul>
                  <p className="mt-2">Choose the intended event for each workbook below before retrying. Your selection overrides the workbook's detected name/date; exemptions are checked against the chosen event only. If that event itself exempts the college or year level, review its exemptions in Events.</p>
                </div>
              )}
              {progress ? (
                <LoadingStatus
                  title={
                    progress.stage === "cancelled"
                      ? "Attendance save stopped"
                      : "Saving attendance files"
                  }
                  detail={getAttendanceImportProgressDetail(progress)}
                  progress={progress.percent}
                  steps={getAttendanceImportProgressSteps(progress)}
                  className="lg:col-span-5"
                />
              ) : null}
              {repositoryReviewCount > 0 && isSaving && progress?.stage === "syncing" && repositorySaveController.current && (
                <Button type="button" variant="outline" className="lg:col-span-5" onClick={() => repositorySaveController.current?.abort()}>Pause after checkpoint</Button>
              )}
              {repositoryReviewCount > 0 && progress?.stage === "cancelled" && (
                <div className="lg:col-span-5 rounded-xl border p-3 text-sm space-y-2">
                  <p>Do not submit the files again. Return to Repository Sync to resume the saved operation. If no job exists, verify the workbook status before reopening the review.</p>
                  <Button type="button" variant="outline" onClick={() => { setUploadDialogOpen(false); onRepositoryReviewClose?.(); }}>Return to Repository Sync</Button>
                </div>
              )}
              <div
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                className={`flex min-h-40 min-w-0 flex-col items-center justify-center rounded-2xl border border-dashed bg-background p-4 text-center sm:p-6 transition lg:col-span-5 ${
                  isDraggingFile ? "border-primary bg-primary/10" : ""
                }`}
              >
                <span className="max-w-full break-all text-base font-semibold">
                  {files.length
                    ? `${files.length.toLocaleString()} attendance file/s selected`
                    : "Drop attendance files here"}
                </span>
                <span className="mt-2 max-w-full wrap-break-word text-sm font-semibold text-muted-foreground">
                  Only .xlsx and .csv files are supported.
                </span>
                {files.length ? (
                  <div className="mt-4 w-full space-y-2 text-left">
                    {files.map((attendanceFile) => {
                      const fileKey = getAttendanceUploadFileKey(attendanceFile);

                      return (
                        <div
                          key={fileKey}
                          className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-3 py-2"
                        >
                          <span className="min-w-0 flex-1 break-all text-xs font-bold">
                            {attendanceFile.name}
                          </span>
                          <ActionMenu
                            ariaLabel={`Actions for selected file ${attendanceFile.name}`}
                            actions={[
                              {
                                label: "Remove",
                                disabled: isSaving,
                                onSelect: () => removeAttendanceFile(fileKey),
                              },
                            ]}
                          />
                        </div>
                      );
                    })}
                  </div>
                ) : null}
                <FilePicker
                  accept={acceptedFileTypes}
                  multiple
                  onChange={handleFileChange}
                  disabled={isSaving || isCheckingUploadFiles}
                  buttonLabel={
                    isCheckingUploadFiles
                      ? "Checking existing uploads..."
                      : files.length ? "Choose different files" : "Choose attendance files"
                  }
                  className="mt-4"
                />
              </div>

              <div className="flex min-w-0 max-w-full flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end lg:col-span-5">
                <div className="min-w-0 flex-1 space-y-2">
                  <span className="text-sm font-bold">Default school year / semester</span>
                  <SchoolYearBadge label={uploadSchoolYearLabel} className="w-full justify-center" />
                </div>
                <div className="min-w-0 flex-1 space-y-2">
                  <span className="text-sm font-bold">College</span>
                  <SchoolYearBadge label={uploadForm.college} className="w-full justify-center" />
                </div>
                <Button type="button" variant="outline" disabled={isSaving}
                  onClick={() => setUploadCollegeDialogOpen(true)} className="h-auto w-full whitespace-normal sm:w-auto">
                  Change college
                </Button>
              </div>

              {files.length ? (
                <div className="min-w-0 space-y-3 lg:col-span-5">
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
                    <span className="text-sm font-semibold">Selected files</span>
                    <span className="rounded-full border px-3 py-1 text-xs font-semibold">
                      {files.length.toLocaleString()} total
                    </span>
                  </div>

                  {files.map((attendanceFile) => {
                    const fileKey = getAttendanceUploadFileKey(attendanceFile);
                    const details = fileDetails[fileKey];
                    const hasDetectedMetadata = details
                      ? hasAttendanceFileMetadata(details.metadata)
                      : false;
                    const detectedEvent = details
                      ? getDetectedAttendanceFileEvent(
                          details.metadata,
                          details.schoolYearId || selectedSchoolYearId,
                        )
                      : null;
                    // A detected event is only a suggestion. The dropdown
                    // stays unselected until the user confirms an event; the
                    // saved ID (not the filename) then controls exemptions.
                    const selectedEventValue =
                      details?.mergeIntoEventId ||
                      details?.eventId ||
                      (details?.forceCreateEvent
                        ? detectedEvent ? FILE_UPLOAD_EVENT_VALUE : CUSTOM_UPLOAD_EVENT_VALUE
                        : "");
                    const matchedExistingEvent = Boolean(
                      details?.mergeDecisionConfirmed &&
                        details.mergeIntoEventId &&
                        details.mergeIntoEventId === details.matchedEventId,
                    );
                    const suggestedExistingEvent = details?.matchedEventId
                      ? details.eventOptions.find(
                          (attendanceEvent) =>
                            attendanceEvent.id === details.matchedEventId,
                        ) ?? null
                      : null;
                    const exemptedEventOptions = details
                      ? details.eventOptions.filter((attendanceEvent) =>
                          Boolean(
                            getEventExemptedPreviewColleges(
                              attendanceEvent,
                              details.collegeLabels,
                            ).length ||
                              getEventExemptedPreviewYearLevels(
                                attendanceEvent,
                                details.yearLevelScopes,
                              ).length,
                          ),
                        )
                      : [];
                    const eventGroups = getAttendanceRowEventGroups(details?.previewRows ?? []);
                    const hasMultipleRowEvents = eventGroups.length > 1;
                    const needEventRowReview = hasMultipleRowEvents || Boolean(details?.rowEventsReviewed) ||
                      Boolean(Object.keys(details?.rowEventOverrides ?? {}).length);
                    const excludedRows = details
                      ? getAttendanceUploadExemptedRows(details, uploadForm.college)
                      : [];

                    return (
                      <div
                        key={fileKey}
                        className="min-w-0 rounded-2xl border bg-background p-4"
                      >
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                          <div className="min-w-0">
                            <p className="break-all text-sm font-semibold">
                              {attendanceFile.name}
                            </p>
                            <p className="mt-1 text-xs font-semibold text-muted-foreground">
                              {details
                                ? getSchoolYearBadgeLabel(
                                    schoolYears,
                                    details.schoolYearId,
                                  )
                                : "Reading workbook metadata..."}
                            </p>
                            {details ? (
                              <>
                                <p className="mt-1 text-xs font-semibold text-muted-foreground">
                                  {details.previewError ? "Preview unavailable" : `${details.rowsTotal.toLocaleString()} incoming row/s`}
                                </p>
                                <p className="mt-1 text-xs font-semibold text-muted-foreground wrap-anywhere">
                                  Colleges in file: {getAttendancePreviewCollegeLabels(details.previewRows).join(", ") || "None"}
                                </p>
                                <p className="mt-1 text-xs font-semibold text-muted-foreground wrap-anywhere">
                                  Colleges after assignments: {details.collegeLabels.join(", ") || uploadForm.college}
                                </p>
                                {details.collegeMismatchRows.length ? (
                                  <div className="mt-2 min-w-0 rounded-xl border border-amber-500/50 bg-amber-500/5 p-3 text-xs wrap-anywhere" role="status">
                                    <p className="font-bold">{details.collegeMismatchRows.length} record(s) belong to a different college than the upload default ({uploadForm.college}). Valid colleges are allowed; open the college review dialog if any record needs correcting.</p>
                                  </div>
                                ) : null}
                                {details.invalidCollegeRows.length ? (
                                  <div className="mt-2 min-w-0 rounded-xl border border-destructive p-3 text-xs text-destructive wrap-anywhere" role="alert">
                                    <p className="font-bold">{details.invalidCollegeRows.length} unrecognised college row(s) must be corrected before saving:</p>
                                    {details.invalidCollegeRows.slice(0, 10).map((row) => (
                                      <p key={`${row.rowNumber}-${row.studentId}`} className="mt-1 wrap-anywhere">
                                        Row {row.rowNumber} — {row.name || row.studentId || "Unknown student"} ({row.studentId || "no ID"}): {row.college}
                                      </p>
                                    ))}
                                    {details.invalidCollegeRows.length > 10 ? <p className="mt-1">And {details.invalidCollegeRows.length - 10} more — open college review to correct them.</p> : null}
                                  </div>
                                ) : null}
                              </>
                            ) : null}
                          </div>
                          {matchedExistingEvent ? (
                            <span className="rounded-full border px-3 py-1 text-xs font-semibold">
                              Existing event matched
                            </span>
                          ) : null}
                        </div>

                        {details && (details.previewRows.some(row => row.masterlist_status === "unmatched") || Object.keys(details.rowMasterlistOverrides).length > 0) ? (
                          <div className="mt-4 rounded-xl border p-3 text-sm">
                            {details.previewRows.some(row => row.masterlist_status === "unmatched") && (
                              <>
                                <p className="font-semibold">Unmatched or ambiguous students — correct the source file or reconcile with the masterlist before saving to count their attendance.</p>
                                <div className="mt-2 max-h-60 space-y-2 overflow-auto">
                                  {details.previewRows.filter(row => row.masterlist_status === "unmatched").map(row => (
                                    <div key={row.rowNumber} className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b pb-2">
                                      <div className="min-w-0 flex-1 wrap-break-word">
                                        <p>Row {row.rowNumber}: {row.studentId || "No ID"} · {row.name || "No name"} · {row.eventName || "No event in source — review assignment"}</p>
                                        <MasterlistRowBadge row={row} />
                                      </div>
                                      <Button type="button" size="sm" variant="outline" disabled={isSaving} onClick={() => openMasterlistReconcileDialog(fileKey, row)}>Reconcile</Button>
                                    </div>
                                  ))}
                                </div>
                              </>
                            )}
                            {Object.keys(details.rowMasterlistOverrides).length > 0 && (
                              <div className="mt-2">
                                <p className="font-semibold">Reconciled rows</p>
                                <div className="mt-2 max-h-60 space-y-2 overflow-auto">
                                  {details.previewRows.filter(row => Boolean(details.rowMasterlistOverrides[String(row.rowNumber)])).map(row => {
                                    const snapshot = details.reconciledRowSnapshots[String(row.rowNumber)];
                                    const original = snapshot?.masterlist_original ?? snapshot ?? row.masterlist_original;
                                    return (
                                      <div key={row.rowNumber} className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b pb-2">
                                        <div className="min-w-0 flex-1 wrap-break-word">
                                          <p>Row {row.rowNumber}: {original?.studentId || "No ID"} · {original?.name || "No name"} → {row.studentId} · {row.name}</p>
                                          <MasterlistRowBadge row={row} />
                                        </div>
                                        <Button type="button" size="sm" variant="outline" disabled={isSaving} onClick={() => undoMasterlistReconciliation(fileKey, row.rowNumber)}>Undo</Button>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                          </div>
                        ) : null}
                        {details?.previewRows.length ? (
                          <div className="mt-4 flex min-w-0 flex-col gap-2 rounded-xl border bg-muted/15 p-3 sm:flex-row sm:flex-wrap sm:items-center">
                            <p className="min-w-0 flex-1 text-xs text-muted-foreground">
                              Review college names or correct specific student records before uploading.
                              {details.invalidCollegeRows.length > 0
                                ? ` ${details.invalidCollegeRows.length} unrecognised row(s) need correction.`
                                : ""}
                            </p>
                            <Button
                              type="button"
                              size="sm"
                              variant={details.invalidCollegeRows.length ? "destructive" : "outline"}
                              disabled={isSaving}
                              className="h-auto w-full min-w-0 whitespace-normal py-2 wrap-anywhere sm:w-auto"
                              onClick={() => openAttendanceCollegeReviewDialog(fileKey, "different")}
                            >
                              Select different / unrecognised ({new Set([
                                ...details.collegeMismatchRows.map((row) => row.rowNumber),
                                ...details.invalidCollegeRows.map((row) => row.rowNumber),
                              ]).size})
                            </Button>
                            <Button type="button" size="sm" variant="outline" disabled={isSaving}
                              className="h-auto w-full min-w-0 whitespace-normal py-2 wrap-anywhere sm:w-auto"
                              onClick={() => openAttendanceCollegeReviewDialog(fileKey, "all")}
                            >
                              Review all records ({details.previewRows.length})
                            </Button>
                          </div>
                        ) : null}

                        {details?.previewRows.length ? (
                          <div className={`mt-3 flex min-w-0 flex-wrap items-center gap-3 rounded-xl border p-3 ${hasMultipleRowEvents && !details.rowEventsReviewed ? "border-amber-500/70 bg-amber-500/10" : "bg-muted/15"}`}>
                            <div className="min-w-0 flex-1 text-xs">
                              <p className="font-bold">{eventGroups.length} event group(s) found in this workbook</p>
                              <p className="mt-1 text-muted-foreground">
                                {hasMultipleRowEvents
                                  ? "This file contains multiple events. Assign each event group or individual row to an existing or new event, then confirm before saving."
                                  : "Review individual row events or correct event assignments before saving."}
                              </p>
                              {needEventRowReview && (
                                <p className="mt-1 font-semibold">
                                  {details.rowEventsReviewed ? "Row event assignments confirmed ✓" : "Event review required before saving"}
                                </p>
                              )}
                            </div>
                            <Button type="button" size="sm" variant={hasMultipleRowEvents && !details.rowEventsReviewed ? "default" : "outline"}
                              disabled={isSaving} onClick={() => openAttendanceEventRowReview(fileKey)}>
                              Review row events ({details.previewRows.length})
                            </Button>
                          </div>
                        ) : null}

                        {excludedRows.length > 0 ? (
                          <p className="mt-3 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-xs font-semibold">
                            {excludedRows.length === details.previewRows.length
                              ? `All ${excludedRows.length} attendee rows are exempt from the selected event(s). You can still import this workbook; it will be marked uploaded with zero attendance records. The event exemptions will remain active.`
                              : `${excludedRows.length} event-exempted attendee row(s) will not create attendance records (e.g. row ${excludedRows[0].rowNumber}, ${excludedRows[0].eventName}). Other eligible rows will be saved and the workbook marked uploaded.`}
                          </p>
                        ) : null}
                        <div className="mt-4 grid min-w-0 grid-cols-1 gap-3 [&>*]:min-w-0 sm:grid-cols-2 lg:grid-cols-3">
                          <div>
                            <p className="text-xs font-bold text-muted-foreground">
                              Detected event
                            </p>
                            <p className="mt-1 text-sm font-semibold wrap-anywhere">
                              {hasMultipleRowEvents
                                ? `${eventGroups.length} separate events detected in the rows`
                                : details?.metadata.eventName || "—"}
                            </p>
                          </div>
                          <div>
                            <p className="text-xs font-bold text-muted-foreground">
                              Start
                            </p>
                            <p className="mt-1 text-sm font-semibold">
                              {hasMultipleRowEvents ? "See row event review" : formatDateTime(details?.metadata.eventStartAt) || "—"}
                            </p>
                          </div>
                          <div>
                            <p className="text-xs font-bold text-muted-foreground">
                              End
                            </p>
                            <p className="mt-1 text-sm font-semibold">
                              {hasMultipleRowEvents ? "See row event review" : formatDateTime(details?.metadata.eventEndAt) || "—"}
                            </p>
                          </div>
                        </div>

                        {details?.previewError ? (
                          <p className="mt-3 text-xs font-semibold text-destructive wrap-anywhere">
                            {details.previewError}
                          </p>
                        ) : null}

                        {details && !hasMultipleRowEvents && !details.rowEventsReviewed ? (
                          <div className="mt-4 space-y-3">
                            {suggestedExistingEvent ? (
                              <div className="flex flex-col gap-3 rounded-xl border bg-muted/30 p-3 sm:flex-row sm:items-center sm:justify-between">
                                <div className="min-w-0 wrap-anywhere">
                                  <p className="text-xs font-semibold">
                                    This looks like {suggestedExistingEvent.name} — attach to it?
                                  </p>
                                  <p className="mt-1 text-xs font-semibold text-muted-foreground">
                                    {getAttendanceEventSelectLabel(
                                      suggestedExistingEvent.name,
                                      suggestedExistingEvent.event_start_at,
                                      suggestedExistingEvent.event_end_at,
                                    )}
                                  </p>
                                </div>
                                <Button
                                  type="button"
                                  variant={matchedExistingEvent ? "default" : "outline"}
                                  disabled={isSaving || matchedExistingEvent}
                                  onClick={() => openMergeDecisionDialog(fileKey)}
                                  className="h-auto w-full whitespace-normal wrap-break-word rounded-xl text-xs font-semibold sm:w-auto"
                                >
                                  {matchedExistingEvent ? "Merge confirmed" : "Review merge"}
                                </Button>
                              </div>
                            ) : null}

                            <div className="min-w-0 space-y-2">
                              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                                <span className="text-xs font-bold">Event selection</span>
                                {exemptedEventOptions.length ? (
                                  <span className="text-xs text-muted-foreground">
                                    Exemptions apply only to the event you select.
                                  </span>
                                ) : null}
                              </div>
                              <Select
                                value={selectedEventValue}
                                onValueChange={(value) =>
                                  handleUploadEventSelect(fileKey, value)
                                }
                                disabled={isSaving}
                              >
                                <SelectTrigger className="min-h-11 h-auto w-full min-w-0 rounded-xl">
                                  <SelectValue placeholder="Choose event for this workbook (required)" />
                                </SelectTrigger>
                                <SelectContent>
                                  {details.eventOptions.map((attendanceEvent) => {
                                    const exemptedColleges =
                                      getEventExemptedPreviewColleges(
                                        attendanceEvent,
                                        details.collegeLabels,
                                      );
                                    const exemptedYearLevels =
                                      getEventExemptedPreviewYearLevels(
                                        attendanceEvent,
                                        details.yearLevelScopes,
                                      );
                                    const exemptedLabels = [
                                      ...exemptedColleges,
                                      ...exemptedYearLevels,
                                    ];

                                    return (
                                      <SelectItem
                                        key={attendanceEvent.id}
                                        value={attendanceEvent.id}
                                      >
                                        {`Use existing event: ${getAttendanceEventSelectLabel(
                                          attendanceEvent.name,
                                          attendanceEvent.event_start_at,
                                          attendanceEvent.event_end_at,
                                        )}${
                                          exemptedLabels.length
                                            ? ` — exempted for ${exemptedLabels.join(", ")}`
                                            : ""
                                        }`}
                                      </SelectItem>
                                    );
                                  })}
                                  {detectedEvent ? (
                                    <SelectItem value={FILE_UPLOAD_EVENT_VALUE}>
                                      {`Create a separate new event from file: ${getAttendanceEventSelectLabel(
                                        detectedEvent.eventName,
                                        detectedEvent.eventStartAt,
                                        detectedEvent.eventEndAt,
                                      )}`}
                                    </SelectItem>
                                  ) : null}
                                  {!hasDetectedMetadata ? (
                                    <SelectItem value={CUSTOM_UPLOAD_EVENT_VALUE}>
                                      New blank event / manual input
                                    </SelectItem>
                                  ) : null}
                                </SelectContent>
                              </Select>
                              <p className="text-xs text-muted-foreground">
                                Choose the event explicitly. Its ID overrides event names and dates
                                detected in the workbook; only that event's exemptions apply.
                              </p>
                            </div>

                            {!hasDetectedMetadata ? (
                              <div className="grid min-w-0 grid-cols-1 gap-3 [&>*]:min-w-0 md:grid-cols-3">
                                <label className="space-y-2 md:col-span-3">
                                  <span className="text-xs font-bold">Event name override</span>
                                  <Input
                                    value={details.eventName}
                                    onChange={(event) =>
                                      handleUploadFieldChange(
                                        fileKey,
                                        "eventName",
                                        event.target.value,
                                      )
                                    }
                                    placeholder="Optional event name"
                                    disabled={isSaving}
                                    className="min-h-11 w-full min-w-0 rounded-xl"
                                  />
                                </label>
                                <label className="space-y-2">
                                  <span className="text-xs font-bold">Start override</span>
                                  <DateTimePicker
                                    value={details.eventStartAt}
                                    onValueChange={(value) =>
                                      handleUploadFieldChange(
                                        fileKey,
                                        "eventStartAt",
                                        value,
                                      )
                                    }
                                    disabled={isSaving}
                                    className="min-h-11 w-full min-w-0 rounded-xl"
                                  />
                                </label>
                                <label className="space-y-2 md:col-span-2">
                                  <span className="text-xs font-bold">End override</span>
                                  <DateTimePicker
                                    value={details.eventEndAt}
                                    onValueChange={(value) =>
                                      handleUploadFieldChange(
                                        fileKey,
                                        "eventEndAt",
                                        value,
                                      )
                                    }
                                    disabled={isSaving}
                                    className="min-h-11 w-full min-w-0 rounded-xl"
                                  />
                                </label>
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}

              <div className="flex items-end lg:col-span-5">
                <Button
                  type="submit"
                  disabled={isSaving || isCheckingUploadFiles || !files.length || (repositoryReviewCount > 0 && progress?.stage === "cancelled")}
                  className="min-h-12 w-full rounded-2xl font-semibold"
                >
                  {isSaving
                    ? `Saving ${Math.round(progress?.percent ?? 0)}%...`
                    : isCheckingUploadFiles
                      ? "Checking existing uploads..."
                      : "Save Files"}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>

        <Dialog open={Boolean(reconcileTarget)} onOpenChange={(open) => { if (!open) setReconcileTarget(null); }}>
          <DialogContent className="flex min-w-0 w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] max-h-[calc(100dvh-1rem)] flex-col gap-3 overflow-y-auto sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>Reconcile with masterlist</DialogTitle>
              <DialogDescription>Search the masterlist and select the correct student for this attendance row.</DialogDescription>
            </DialogHeader>
            {reconcileTarget && (
              <div className="rounded-xl border p-3 text-sm">
                <p className="font-semibold">Row {reconcileTarget.row.rowNumber}</p>
                <p className="wrap-break-word">{reconcileTarget.row.masterlist_original?.studentId || reconcileTarget.row.studentId || "No ID"} · {reconcileTarget.row.masterlist_original?.name || reconcileTarget.row.name || "No name"}</p>
                {isPlaceholderStudentNumber(reconcileTarget.row.masterlist_original?.studentId || reconcileTarget.row.studentId) && (
                  <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">Placeholder ID — searching by student name instead. Confirm the correct student before reconciling.</p>
                )}
                {reconcileTarget.row.warnings?.filter(warning => warning.startsWith("Masterlist: ")).map((warning, index) => (
                  <p key={index} className="mt-1 wrap-break-word text-xs text-amber-700 dark:text-amber-300">{warning}</p>
                ))}
              </div>
            )}
            <Input aria-label="Search masterlist" placeholder="Search by student number or name" value={reconcileSearch} onChange={(event) => {
              setReconcileSearch(event.target.value);
              setReconcileResults([]);
              setReconcileSelectedId("");
              setIsReconcileSearching(true);
            }} />
            <div className="max-h-[45dvh] min-h-0 space-y-2 overflow-y-auto" aria-busy={isReconcileSearching}>
              {isReconcileSearching ? (
                <p className="flex items-center gap-2 p-3 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Searching masterlist...</p>
              ) : reconcileResults.length ? (
                reconcileResults.map(student => (
                  <button key={student.id} type="button" aria-pressed={reconcileSelectedId === student.id}
                    className={`w-full min-w-0 rounded-xl border p-3 text-left text-sm wrap-break-word ${reconcileSelectedId === student.id ? "border-primary bg-primary/10" : "hover:bg-muted/50"}`}
                    onClick={() => setReconcileSelectedId(student.id)}>
                    <p className="font-semibold">{student.student_number} · {student.last_name}, {student.given_name}{student.middle_initial ? ` ${student.middle_initial}.` : ""}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{student.program || "No program"} · {student.year_level || "No year level"} · {student.college || "No college"}</p>
                  </button>
                ))
              ) : <p className="p-3 text-sm text-muted-foreground">No masterlist students found.</p>}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setReconcileTarget(null)}>Cancel</Button>
              <Button type="button" disabled={isSaving || isReconcileSearching || !reconcileResults.some(student => student.id === reconcileSelectedId)} onClick={confirmMasterlistReconciliation}>Reconcile row</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog
          open={Boolean(eventReviewFileKey && eventReviewDetails)}
          onOpenChange={(open) => { if (!open) setEventReviewFileKey(""); }}
        >
          <DialogContent className="flex min-w-0 w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] max-h-[calc(100dvh-1rem)] flex-col gap-3 overflow-x-clip overflow-y-auto overscroll-y-contain sm:h-[min(90dvh,52rem)] sm:max-w-5xl sm:overflow-hidden">
            <DialogHeader>
              <DialogTitle>Review event assignments by row</DialogTitle>
              <DialogDescription>
                Each row may belong to a different event. Select an existing event or create a separate event for each group. College and year-level-exempted attendees are automatically skipped only for their assigned event. No attendance is saved until you confirm and click Save Files.
              </DialogDescription>
            </DialogHeader>
            <p className="break-all text-xs font-semibold">{files.find((file) => getAttendanceUploadFileKey(file) === eventReviewFileKey)?.name}</p>
            <p className="text-xs font-semibold">
              {eventReviewGroups.length} detected groups · {eventReviewAssignedCount} / {eventReviewDetails?.previewRows.length ?? 0} rows assigned
              {eventReviewDetails?.rowEventsReviewed ? " · Confirmed" : " · Not yet confirmed"}
            </p>
            <div className="min-w-0 w-full max-w-full space-y-4 sm:min-h-0 sm:flex-1 sm:overflow-y-auto sm:overscroll-contain">
              <div className="space-y-3 rounded-xl border bg-muted/10 p-3">
                <p className="text-sm font-bold">Assign detected event groups</p>
                {eventReviewGroups.map((group) => {
                  const assignments = group.rows.map((row) => eventReviewDetails?.rowEventOverrides[String(row.rowNumber)]);
                  const selectedValues = new Set(assignments.map((item) => getRowEventAssignmentValue(item)));
                  const selectedValue = selectedValues.size === 1 ? [...selectedValues][0] : "";
                  return (
                    <div key={group.key} className="space-y-2 rounded-xl border bg-background p-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <p className="min-w-0 flex-1 wrap-break-word text-sm font-semibold">
                          {group.eventName || "Unnamed event — enter a name"}
                          <span className="ml-2 text-xs text-muted-foreground">({group.rows.length} rows)</span>
                        </p>
                        <span className="text-xs text-muted-foreground">
                          {group.eventStartAt ? `Start: ${formatDateTime(group.eventStartAt)}` : ""}
                          {group.eventEndAt ? ` · End: ${formatDateTime(group.eventEndAt)}` : ""}
                        </span>
                      </div>
                      <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                        <Input aria-label="New event name" placeholder="Name for new event"
                          value={eventReviewGroupNames[group.key] ?? group.eventName}
                          onChange={(e) => setEventReviewGroupNames((current) => ({ ...current, [group.key]: e.target.value }))}
                          disabled={isSaving} />
                        <Select value={selectedValue} disabled={isSaving}
                          onValueChange={(value) => assignAttendanceEventGroup(eventReviewFileKey, group, value)}>
                          <SelectTrigger className="min-w-0"><SelectValue placeholder="Choose event for these rows" /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__create_event__">Create separate new event with this name</SelectItem>
                            {(eventReviewDetails?.eventOptions ?? []).map((event) => (
                              <SelectItem key={event.id} value={event.id}>
                                {`Existing: ${getAttendanceEventSelectLabel(event.name, event.event_start_at, event.event_end_at)}`}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <label className="space-y-1 text-xs font-semibold">New event start
                          <DateTimePicker disabled={isSaving} value={eventReviewGroupDates[group.key]?.start ?? ""}
                            onValueChange={(value) => setEventReviewGroupDates((current) => ({
                              ...current, [group.key]: { start: value, end: current[group.key]?.end ?? "" },
                            }))} />
                        </label>
                        <label className="space-y-1 text-xs font-semibold">New event end
                          <DateTimePicker disabled={isSaving} value={eventReviewGroupDates[group.key]?.end ?? ""}
                            onValueChange={(value) => setEventReviewGroupDates((current) => ({
                              ...current, [group.key]: { start: current[group.key]?.start ?? "", end: value },
                            }))} />
                        </label>
                      </div>
                      <Button type="button" size="sm" variant="outline" disabled={isSaving || !(eventReviewGroupNames[group.key] ?? group.eventName).trim()}
                        className="h-auto w-full min-w-0 whitespace-normal wrap-break-word py-2 sm:w-auto"
                        onClick={() => assignAttendanceEventGroup(eventReviewFileKey, group, "__create_event__")}>
                        Apply new event name to this group
                      </Button>
                    </div>
                  );
                })}
              </div>
              <div className="space-y-3 rounded-xl border p-3">
                <p className="text-sm font-bold">Review individual rows</p>
                <Input placeholder="Search by row, student ID, name or event" value={eventReviewSearch}
                  className="w-full min-w-0"
                  onChange={(e) => setEventReviewSearch(e.target.value)} />
                <p className="text-xs text-muted-foreground">Showing {Math.min(150, eventReviewRows.length)} of {eventReviewRows.length} matching rows. Search for any row to edit its event individually.</p>
                <div className="min-w-0 space-y-2">
                  {eventReviewRows.slice(0, 150).map((row) => {
                    const assignment = eventReviewDetails?.rowEventOverrides[String(row.rowNumber)];
                    return (
                      <div key={row.rowNumber} className="grid min-w-0 w-full grid-cols-1 gap-2 rounded-lg border p-2 sm:grid-cols-2">
                        <div className="min-w-0 text-xs">
                          <p className="wrap-break-word font-semibold">Row {row.rowNumber} · {row.name} ({row.studentId})</p>
                          <MasterlistRowBadge row={row} />
                          <p className="wrap-break-word text-muted-foreground">In file: {row.eventName || "No event name"}</p>
                        </div>
                        <Select disabled={isSaving} value={getRowEventAssignmentValue(assignment)}
                          onValueChange={(value) => {
                            if (value === "__create_event__") {
                              const name = assignment?.eventName || row.eventName || eventReviewGroupNames[
                                getAttendanceRowEventGroups([row])[0].key
                              ];
                              if (!name?.trim()) {
                                toast.error(`Enter a new event name for row ${row.rowNumber} using the group editor above.`);
                                return;
                              }
                              assignAttendanceRowEvents(eventReviewFileKey, [row.rowNumber], {
                                eventName: name.trim(), eventStartAt: row.eventStartAt,
                                eventEndAt: row.eventEndAt, forceCreateEvent: true,
                              });
                            } else {
                              assignAttendanceRowEvents(eventReviewFileKey, [row.rowNumber], { eventId: value });
                            }
                          }}>
                          <SelectTrigger className="w-full min-w-0"><SelectValue placeholder="Unassigned — choose event" /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__create_event__">New event from row</SelectItem>
                            {(eventReviewDetails?.eventOptions ?? []).map((event) => (
                              <SelectItem key={event.id} value={event.id}>Existing: {event.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {assignment?.eventName !== undefined && !assignment.eventId && (
                          <div className="grid min-w-0 grid-cols-1 gap-2 sm:col-span-2 sm:grid-cols-3">
                            <Input aria-label={`New event name for row ${row.rowNumber}`}
                              value={assignment?.eventName ?? ""}
                              onChange={(e) => assignAttendanceRowEvents(eventReviewFileKey, [row.rowNumber], {
                                ...(assignment ?? {}), eventName: e.target.value, forceCreateEvent: true,
                              })} />
                            <DateTimePicker className="w-full min-w-0" disabled={isSaving} value={formatDateTimeInputValue(assignment?.eventStartAt)}
                              onValueChange={(value) => assignAttendanceRowEvents(eventReviewFileKey, [row.rowNumber], {
                                ...(assignment ?? {}), eventStartAt: value, forceCreateEvent: true,
                              })} />
                            <DateTimePicker className="w-full min-w-0" disabled={isSaving} value={formatDateTimeInputValue(assignment?.eventEndAt)}
                              onValueChange={(value) => assignAttendanceRowEvents(eventReviewFileKey, [row.rowNumber], {
                                ...(assignment ?? {}), eventEndAt: value, forceCreateEvent: true,
                              })} />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEventReviewFileKey("")}>Back to upload review</Button>
              <Button type="button" disabled={isSaving || !eventReviewDetails?.previewRows.length || eventReviewAssignedCount !== (eventReviewDetails?.previewRows.length ?? 0)}
                onClick={() => confirmAttendanceEventRowReview(eventReviewFileKey)}>
                Confirm all row events ({eventReviewAssignedCount})
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog
          open={Boolean(collegeReviewFileKey && collegeReviewDetails)}
          onOpenChange={(open) => {
            if (!open) setCollegeReviewFileKey("");
          }}
        >
          <DialogContent className="flex min-w-0 w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] max-h-[calc(100dvh-1rem)] flex-col gap-3 overflow-x-clip overflow-y-auto overscroll-y-contain sm:h-[min(90dvh,52rem)] sm:max-w-5xl sm:overflow-hidden">
            <DialogHeader>
              <DialogTitle>Review attendance colleges</DialogTitle>
              <DialogDescription>
                Correct unrecognised or misspelled colleges one student at a time, or select
                multiple records to assign the same college. Changes are kept in the upload preview.
              </DialogDescription>
            </DialogHeader>
            <p className="break-all text-xs font-semibold">{collegeReviewFile?.name}</p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground" role="status">
              <span>Upload default: <strong className="text-foreground">{uploadForm.college}</strong></span>
              <span>{collegeReviewDetails?.invalidCollegeRows.length ?? 0} unrecognised</span>
              <span>{collegeReviewDetails?.collegeMismatchRows.length ?? 0} different from default</span>
              <span>{collegeReviewDetails?.selectedRowNumbers.length ?? 0} selected</span>
            </div>
            <div className="grid min-w-0 grid-cols-1 gap-2 [&>*]:min-w-0 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
              <div>
                <label htmlFor="college-review-filter" className="mb-1 block text-xs font-bold">Show records</label>
                <Select value={collegeReviewFilter}
                  onValueChange={(value) => setCollegeReviewFilter(value as typeof collegeReviewFilter)}>
                  <SelectTrigger id="college-review-filter" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="different">Different / unrecognised</SelectItem>
                    <SelectItem value="unrecognised">Unrecognised only</SelectItem>
                    <SelectItem value="all">All records</SelectItem>
                    <SelectItem value="assigned">Manually assigned</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label htmlFor="college-review-search" className="mb-1 block text-xs font-bold">Find a student or college</label>
                <Input id="college-review-search" value={collegeReviewDetails?.rowSearch ?? ""}
                  onChange={(event) => updateAttendanceRowSearch(collegeReviewFileKey, event.target.value)}
                  placeholder="Search student name, ID, row number, original or assigned college"
                  disabled={isSaving} />
              </div>
            </div>
            <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
              <Button type="button" size="sm" variant="outline" disabled={isSaving || !collegeReviewRows.length}
                className="h-auto w-full whitespace-normal py-2 sm:w-auto"
                onClick={() => updateAttendanceRowSelection(collegeReviewFileKey, collegeReviewRows.map((row) => row.rowNumber))}>
                Select filtered ({collegeReviewRows.length})
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={isSaving || !collegeReviewDetails?.previewRows.length}
                className="h-auto w-full whitespace-normal py-2 sm:w-auto"
                onClick={() => updateAttendanceRowSelection(collegeReviewFileKey, collegeReviewDetails?.previewRows.map((row) => row.rowNumber) ?? [])}>
                Select all
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={isSaving || !collegeReviewDetails?.selectedRowNumbers.length}
                className="h-auto w-full whitespace-normal py-2 sm:w-auto"
                onClick={() => updateAttendanceRowSelection(collegeReviewFileKey, [])}>
                Clear selection
              </Button>
              <span className="text-xs text-muted-foreground">
                Showing {shownCollegeReviewRows.length} of {collegeReviewRows.length} matching rows
              </span>
            </div>
            <div className="min-w-0 w-full max-w-full rounded-xl border bg-background sm:min-h-0 sm:flex-1 sm:overflow-y-auto sm:overscroll-contain" aria-label="Attendance college review records">
              {shownCollegeReviewRows.length ? shownCollegeReviewRows.map((row) => {
                const originalCollege = String(row.college ?? "").trim();
                const override = collegeReviewDetails?.rowCollegeOverrides[String(row.rowNumber)];
                const effectiveCollege = getEffectivePreviewCollege(row, override, uploadForm.college);
                const validCollege = QR_CODE_COLLEGE_OPTIONS.find(
                  (college) => normalizeCollegeKey(college) === normalizeCollegeKey(effectiveCollege),
                );
                const isInvalid = collegeReviewInvalidNumbers.has(row.rowNumber);
                const isDifferent = normalizeCollegeKey(effectiveCollege) !== normalizeCollegeKey(uploadForm.college);
                return (
                  <div key={row.rowNumber} className={`grid min-w-0 w-full grid-cols-1 gap-2 border-b p-3 last:border-b-0 sm:grid-cols-2 sm:items-center ${isInvalid ? "bg-destructive/5" : ""}`}>
                    <div className="flex min-w-0 items-start gap-3">
                      <Checkbox
                        checked={collegeReviewSelectedNumbers.has(row.rowNumber) && !hasMasterlistMatch(row)}
                        disabled={isSaving || hasMasterlistMatch(row)}
                        onCheckedChange={(checked) => updateAttendanceRowSelection(
                          collegeReviewFileKey,
                          checked === true
                            ? [...(collegeReviewDetails?.selectedRowNumbers ?? []), row.rowNumber]
                            : (collegeReviewDetails?.selectedRowNumbers ?? []).filter((value) => value !== row.rowNumber),
                        )}
                        className="shrink-0"
                        aria-label={`Select row ${row.rowNumber}, ${row.name || row.studentId || "unnamed student"}`}
                      />
                      <div className="min-w-0 flex-1 space-y-1 wrap-anywhere">
                        <p className="wrap-break-word text-xs font-semibold">Row {row.rowNumber} — {row.name || "Unnamed student"}</p>
                        <p className="wrap-break-word text-xs text-muted-foreground">ID: {row.studentId || "Not provided"}</p>
                        <MasterlistRowBadge row={row} />
                        <p className={`wrap-break-word text-xs ${isInvalid ? "font-semibold text-destructive" : "text-muted-foreground"}`}>
                          {hasMasterlistMatch(row) ? `Masterlist college: ${originalCollege || "Unmapped program (college not assigned)"}` : `In file: ${originalCollege || "Blank (uses upload default)"}`}
                        </p>
                        <p className="text-xs">
                          {hasMasterlistMatch(row) ? "Masterlist profile takes precedence" : isInvalid ? "Unrecognised — choose a college" : override ? "Manually corrected" : isDifferent ? "Different valid college" : "Matches upload default"}
                        </p>
                      </div>
                    </div>
                    <div className="flex min-w-0 flex-col items-stretch gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                      <Select
                        value={validCollege ?? ""}
                        disabled={isSaving || hasMasterlistMatch(row)}
                        onValueChange={(college) => updateAttendanceRowCollege(collegeReviewFileKey, row.rowNumber, college)}>
                        <SelectTrigger className={`w-full min-w-0 sm:flex-1 sm:basis-36 ${isInvalid ? "border-destructive" : ""}`}
                          aria-label={`College for row ${row.rowNumber}`}>
                          <SelectValue placeholder={hasMasterlistMatch(row) ? "Unmapped masterlist program" : "Choose the correct college"} />
                        </SelectTrigger>
                        <SelectContent>
                          {QR_CODE_COLLEGE_OPTIONS.map((college) => (
                            <SelectItem key={college} value={college}>{college}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {override ? (
                        <Button type="button" size="sm" variant="outline" disabled={isSaving}
                          onClick={() => updateAttendanceRowCollege(collegeReviewFileKey, row.rowNumber, null)}
                          className="h-auto w-full shrink-0 whitespace-normal sm:w-auto"
                          aria-label={`Reset college for row ${row.rowNumber}`}>
                          Reset
                        </Button>
                      ) : null}
                    </div>
                  </div>
                );
              }) : (
                <p className="p-5 text-center text-xs text-muted-foreground">
                  No records match this filter. Choose “All records” to review the complete file.
                </p>
              )}
            </div>
            {collegeReviewRows.length > shownCollegeReviewRows.length ? (
              <p className="text-xs text-muted-foreground">
                Showing the first 200 matches. Refine your search to view more; “Select filtered” covers every match.
              </p>
            ) : null}
            <div className="grid min-w-0 grid-cols-1 gap-2 border-t pt-3 [&>*]:min-w-0 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-end">
              <div>
                <label className="mb-1 block text-xs font-bold">Assign college to selected records</label>
                <Select value={collegeReviewDetails?.assignmentCollege ?? ""}
                  disabled={isSaving}
                  onValueChange={(college) => updateAttendanceAssignmentCollege(collegeReviewFileKey, college)}>
                  <SelectTrigger className="w-full"><SelectValue placeholder="Choose college for bulk assignment" /></SelectTrigger>
                  <SelectContent>
                    {QR_CODE_COLLEGE_OPTIONS.map((college) => (
                      <SelectItem key={college} value={college}>{college}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button type="button" size="sm" disabled={isSaving || !collegeReviewDetails?.selectedRowNumbers.length || !collegeReviewDetails?.assignmentCollege}
                className="h-auto w-full min-w-0 whitespace-normal wrap-break-word py-2 sm:w-auto"
                onClick={() => applyAttendanceCollegeAssignments(collegeReviewFileKey)}>
                Apply to selected ({collegeReviewDetails?.selectedRowNumbers.length ?? 0})
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={isSaving || !collegeReviewDetails?.selectedRowNumbers.length}
                className="h-auto w-full min-w-0 whitespace-normal wrap-break-word py-2 sm:w-auto"
                onClick={() => applyAttendanceCollegeAssignments(collegeReviewFileKey, true)}>
                Reset selected
              </Button>
            </div>
            <DialogFooter>
              <p className="min-w-0 flex-1 self-center text-xs text-muted-foreground">
                {collegeReviewDetails?.invalidCollegeRows.length
                  ? `${collegeReviewDetails.invalidCollegeRows.length} unrecognised row(s) still require a recognised college before saving.`
                  : "All colleges are recognised. You can continue with the upload."}
              </p>
              <Button type="button" className="h-auto w-full whitespace-normal sm:w-auto" onClick={() => setCollegeReviewFileKey("")}>Done reviewing</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog
          open={Boolean(mergeDialogFileKey)}
          onOpenChange={(open) => {
            if (!open) setMergeDialogFileKey("");
          }}
        >
          <DialogContent className="min-w-0 max-w-full overflow-y-auto sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle>Confirm attendance event merge</DialogTitle>
              <DialogDescription>
                Compare the incoming file with a matching event and choose whether to merge or keep it separate.
              </DialogDescription>
            </DialogHeader>

            <div className="min-w-0 space-y-4 wrap-anywhere">
              <div className="rounded-2xl border bg-muted/30 p-4">
                <p className="text-xs font-bold uppercase text-muted-foreground">Incoming file</p>
                <p className="mt-1 break-all font-semibold">{mergeDialogFile?.name}</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {(mergeDialogDetails?.rowsTotal ?? 0).toLocaleString()} row/s • {mergeDialogDetails?.metadata.eventName || "Unnamed event"}
                </p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {getAttendanceEventScheduleLabel(
                    mergeDialogDetails?.metadata.eventStartAt,
                    mergeDialogDetails?.metadata.eventEndAt,
                  ) || "No detected schedule"}
                </p>
              </div>

              <div className="space-y-2">
                <p className="text-sm font-bold">Possible matching event</p>
                {mergeDialogCandidates.map((candidate, index) => (
                  <button
                    key={`${candidate.source}-${candidate.eventId ?? candidate.batchFileIndex}-${index}`}
                    type="button"
                    onClick={() => setMergeDialogCandidateIndex(index)}
                    className={`min-w-0 w-full wrap-break-word wrap-anywhere rounded-2xl border p-4 text-left transition ${
                      index === mergeDialogCandidateIndex
                        ? "border-primary ring-2 ring-primary/20"
                        : "hover:bg-muted/40"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="min-w-0 flex-1 font-semibold wrap-anywhere">{candidate.eventName}</p>
                      <span className="rounded-full border px-2.5 py-1 text-xs font-bold">
                        {Math.round(candidate.score * 100)}% {candidate.confidence}
                      </span>
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {getAttendanceEventScheduleLabel(
                        candidate.eventStartAt,
                        candidate.eventEndAt,
                      ) || "No saved schedule"}
                    </p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {candidate.source === "existing"
                        ? `${candidate.attendeesCount.toLocaleString()} current attendee/s`
                        : `Earlier file in this batch${
                            candidate.batchFileIndex === null
                              ? ""
                              : ` (#${candidate.batchFileIndex + 1})`
                          }`}
                    </p>
                    {candidate.reasons.length ? (
                      <p className="mt-2 text-xs font-semibold text-muted-foreground">
                        {candidate.reasons.join(" • ")}
                      </p>
                    ) : null}
                  </button>
                ))}
              </div>

              {selectedMergeCandidate ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-2 text-sm font-bold">
                    <span>Name to keep</span>
                    <Select
                      value={mergeKeepEventName}
                      onValueChange={(value) =>
                        setMergeKeepEventName(value as "existing" | "incoming")
                      }
                    >
                      <SelectTrigger className="min-h-11 h-auto w-full min-w-0 rounded-xl">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="existing">
                          Existing: {selectedMergeCandidate.eventName}
                        </SelectItem>
                        <SelectItem value="incoming">
                          Incoming: {mergeDialogDetails?.metadata.eventName || "Unnamed event"}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </label>

                  <label className="space-y-2 text-sm font-bold">
                    <span>Start/end time to keep</span>
                    <Select
                      value={mergeKeepEventSchedule}
                      onValueChange={(value) =>
                        setMergeKeepEventSchedule(
                          value as "existing" | "incoming",
                        )
                      }
                    >
                      <SelectTrigger className="min-h-11 h-auto w-full min-w-0 rounded-xl">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="existing">Existing event times</SelectItem>
                        <SelectItem value="incoming">Incoming file times</SelectItem>
                      </SelectContent>
                    </Select>
                  </label>
                </div>
              ) : null}

              <div className="flex min-w-0 flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setMergeDialogFileKey("")}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleCreateSeparateEventDecision}
                >
                  Create as a separate event
                </Button>
                <Button
                  type="button"
                  disabled={!selectedMergeCandidate}
                  onClick={handleConfirmMergeDecision}
                >
                  Merge into this event
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        <Dialog
          open={Boolean(eventsDialogResult)}
          onOpenChange={(open) => {
            if (!open && !savingEventId) {
              eventsDialogAbortRef.current?.abort();
              eventsDialogAbortRef.current = null;
              setEventsDialogResult(null);
              setSelectedEventChanges({});
              setEventsDialogLoadMessage("");
              setEventsDialogLoadError("");
              setEventsDialogJob(null);
              setIsLoadingEventsDialogDetails(false);
            }
          }}
        >
          <DialogContent className="min-w-0 max-w-full overflow-y-auto sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle>
                Event attendance for{" "}
                {eventsDialogResult?.name || eventsDialogResult?.student_id}
              </DialogTitle>
              <DialogDescription>
                Review this student's attended and missed events for the selected school year.{canAdjustEventAttendance ? " Click + next to a missed event or − next to an attended event. Tick several events and use Add selected / Subtract selected, or Add all / Subtract all. Totals and Fines update automatically. Uploaded files are never changed." : ""}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-5">
              {savingEventProgress ? (
                <div className="space-y-2" aria-busy="true">
                  <LoadingStatus
                    title={`${savingEventProgress.action} attendance: ${savingEventProgress.eventName}`}
                    detail={
                      savingEventProgress.message +
                      (savingEventProgress.stage === "refreshing_page" && pageLoadProgress
                        ? ` ${pageLoadProgress.detail}`
                        : "")
                    }
                    progress={
                      savingEventProgress.stage === "refreshing_page" && pageLoadProgress
                        ? Math.max(savingEventProgress.percent, Math.min(99, 94 + pageLoadProgress.progress * 0.05))
                        : savingEventProgress.percent
                    }
                    steps={getStudentEventUpdateSteps(savingEventProgress.stage)}
                  />
                  <p className="text-xs font-semibold text-muted-foreground" role="timer">
                    Elapsed: {savingEventElapsedSeconds}s. The current step stays visible while the server finishes its work.
                  </p>
                </div>
              ) : null}
              {isLoadingEventsDialogDetails ? (
                <div className="space-y-2 rounded-2xl border p-4" role="status" aria-live="polite">
                  <p className="flex items-center gap-2 text-sm font-semibold"><Loader2 className="size-4 animate-spin" /> Loading event details</p>
                  <p className="text-xs text-muted-foreground">{eventsDialogLoadMessage}</p>
                  <Progress value={eventsDialogLoadProgress}/>
                  <Button type="button" variant="outline" size="sm" disabled={Boolean(savingEventId)} onClick={pauseEventDetails}>Pause loading</Button>
                </div>
              ) : null}
              {eventsDialogLoadError && (
                <div className="space-y-2 rounded-2xl border p-3" role="alert">
                  <p className="text-sm text-muted-foreground">{eventsDialogLoadError}</p>
                  <Progress value={eventsDialogLoadProgress}/>
                  <Button type="button" size="sm" disabled={Boolean(savingEventId)} onClick={()=>eventsDialogResult && void handleOpenEventsDialog(eventsDialogResult)}>Resume loading</Button>
                </div>
              )}
              {savingEventId && !isLoadingEventsDialogDetails && (
                <Button type="button" size="sm" variant="outline" onClick={()=>eventSaveAbortRef.current?.abort()}>Pause adjustment</Button>
              )}
              {eventsDialogJobChecking && !savingEventId && <p className="text-xs text-muted-foreground">Checking for saved attendance adjustments…</p>}
              {eventsDialogJob && !savingEventId && (
                <div className="space-y-2 rounded-2xl border p-3">
                  <LoadingStatus title={`Saved attendance adjustment · ${eventsDialogJob.status}`} detail={eventsDialogJob.last_error??eventsDialogJob.message??eventsDialogJob.phase} progress={eventsDialogJob.percent}/>
                  <Button type="button" size="sm" disabled={eventsDialogJob.status==="running"} onClick={()=>void resumeStudentEventJob(eventsDialogJob)}>{eventsDialogJob.status==="running"?"Running in another tab":"Resume adjustment"}</Button>
                </div>
              )}
              {canAdjustEventAttendance ? (
                <div className="space-y-3 rounded-2xl border bg-muted/20 p-3">
                  <p className="text-sm font-bold">Bulk attendance adjustments</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isEventAdjustmentBusy || selectedAddCount === 0}
                      onClick={() => void handleChangeStudentEventAttendances(
                        Object.entries(selectedEventChanges)
                          .filter(([, attended]) => attended)
                          .map(([eventId]) => ({ eventId, attended: true })),
                      )}
                    >
                      <Plus aria-hidden="true" /> Add selected ({selectedAddCount})
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isEventAdjustmentBusy || selectedSubtractCount === 0}
                      onClick={() => void handleChangeStudentEventAttendances(
                        Object.entries(selectedEventChanges)
                          .filter(([, attended]) => !attended)
                          .map(([eventId]) => ({ eventId, attended: false })),
                      )}
                    >
                      <Minus aria-hidden="true" /> Subtract selected ({selectedSubtractCount})
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={isEventAdjustmentBusy || selectedEventChangeCount === 0}
                      onClick={() => void handleChangeStudentEventAttendances(
                        Object.entries(selectedEventChanges)
                          .map(([eventId, attended]) => ({ eventId, attended })),
                      )}
                    >
                      Apply selected ({selectedEventChangeCount})
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isEventAdjustmentBusy || missedEventsDialogSummaries.length === 0}
                      onClick={() => void handleChangeStudentEventAttendances(
                        missedEventsDialogSummaries.map((event) => ({ eventId: event.id, attended: true })),
                      )}
                    >
                      <Plus aria-hidden="true" /> Add all ({missedEventsDialogSummaries.length})
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isEventAdjustmentBusy || eventsDialogSummaries.length === 0}
                      onClick={() => void handleChangeStudentEventAttendances(
                        eventsDialogSummaries.map((event) => ({ eventId: event.eventId, attended: false })),
                      )}
                    >
                      <Minus aria-hidden="true" /> Subtract all ({eventsDialogSummaries.length})
                    </Button>
                    {selectedEventChangeCount > 0 ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={isEventAdjustmentBusy}
                        onClick={() => setSelectedEventChanges({})}
                      >
                        Clear selection
                      </Button>
                    ) : null}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Add selected and Subtract selected work separately. Apply selected saves both types of changes together, with one database recalculation.
                  </p>
                </div>
              ) : null}
              <section className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-bold">Missed events</p>
                    <p className="text-sm text-muted-foreground">
                      {eventsDialogResult?.attended_events ?? 0} attended of{" "}
                      {eventsDialogResult?.expected_events ?? 0} expected events
                    </p>
                  </div>
                  {canAdjustEventAttendance && missedEventsDialogSummaries.length > 0 ? (
                    <label className="flex items-center gap-2 text-xs font-semibold">
                      <Checkbox
                        checked={missedEventsDialogSummaries.every((event) => selectedEventChanges[event.id] === true)}
                        disabled={isEventAdjustmentBusy}
                        onCheckedChange={(checked) => selectEventChanges(
                          missedEventsDialogSummaries.map((event) => ({ eventId: event.id, attended: true })),
                          checked === true,
                        )}
                        aria-label="Select all missed events to add"
                      />
                      Select all missed
                    </label>
                  ) : null}
                </div>
                {missedEventsDialogSummaries.length ? (
                  missedEventsDialogSummaries.map((event, index) => (
                    <article
                      key={`missed-${event.id}`}
                      className="min-w-0 rounded-2xl border bg-background p-4"
                    >
                      <div className="flex gap-3">
                        {canAdjustEventAttendance ? (
                          <Checkbox
                            checked={selectedEventChanges[event.id] === true}
                            disabled={isEventAdjustmentBusy}
                            onCheckedChange={(checked) => toggleEventChange(event.id, true, checked === true)}
                            aria-label={`Select ${event.name} to add attendance`}
                            className="mt-2.5"
                          />
                        ) : null}
                        <span className="flex size-9 shrink-0 items-center justify-center rounded-full border bg-card text-sm font-semibold">
                          {index + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="wrap-break-word font-semibold">{event.name}</p>
                          <p className="mt-1 text-sm text-muted-foreground">
                            Missed • {formatDateTime(event.event_start_at ?? event.event_end_at)}
                          </p>
                        </div>
                        {canAdjustEventAttendance ? <Button
                          type="button"
                          size="icon"
                          variant="outline"
                          className="shrink-0 border-green-600 text-green-700 hover:bg-green-50 dark:text-green-400 dark:hover:bg-green-950"
                          aria-label={`Mark ${event.name} attended`}
                          title="Add event attendance"
                          disabled={isEventAdjustmentBusy}
                          onClick={() => void handleChangeStudentEventAttendance(event.id, true)}
                        >
                          {savingEventId === event.id ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Plus aria-hidden="true" />}
                        </Button> : null}
                      </div>
                    </article>
                  ))
                ) : (
                  <div className="rounded-2xl border border-dashed bg-background p-6 text-center text-sm font-semibold text-muted-foreground">
                    {isLoadingEventsDialogDetails
                      ? "Loading missed events..."
                      : eventsDialogLoadError ? "Event details are not loaded. Resume loading to continue."
                      : unresolvedMissedEventCount > 0
                        ? `${unresolvedMissedEventCount} missed event${
                            unresolvedMissedEventCount === 1 ? "" : "s"
                          } recorded, but the event details could not be resolved.`
                        : "No missed events found for this student."}
                  </div>
                )}
              </section>

              <section className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold">Attended events</p>
                  {canAdjustEventAttendance && eventsDialogSummaries.length > 0 ? (
                    <label className="flex items-center gap-2 text-xs font-semibold">
                      <Checkbox
                        checked={eventsDialogSummaries.every((event) => selectedEventChanges[event.eventId] === false)}
                        disabled={isEventAdjustmentBusy}
                        onCheckedChange={(checked) => selectEventChanges(
                          eventsDialogSummaries.map((event) => ({ eventId: event.eventId, attended: false })),
                          checked === true,
                        )}
                        aria-label="Select all attended events to subtract"
                      />
                      Select all attended
                    </label>
                  ) : null}
                </div>
                {eventsDialogSummaries.length ? (
                  eventsDialogSummaries.map((eventSummary, index) => (
                    <article
                      key={eventSummary.key}
                      className="min-w-0 rounded-2xl border bg-background p-4"
                    >
                      <div className="flex gap-3">
                        {canAdjustEventAttendance ? (
                          <Checkbox
                            checked={selectedEventChanges[eventSummary.eventId] === false}
                            disabled={isEventAdjustmentBusy}
                            onCheckedChange={(checked) => toggleEventChange(eventSummary.eventId, false, checked === true)}
                            aria-label={`Select ${eventSummary.eventName} to subtract attendance`}
                            className="mt-2.5"
                          />
                        ) : null}
                        <span className="flex size-9 shrink-0 items-center justify-center rounded-full border bg-card text-sm font-semibold">
                          {index + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="wrap-break-word font-semibold">
                            {eventSummary.eventName}
                          </p>
                          <p className="mt-1 text-sm text-muted-foreground">
                            {eventSummary.source} •{" "}
                            {formatDateTime(eventSummary.scannedAt)}
                          </p>
                          {eventSummary.remarks ? (
                            <p className="mt-2 text-sm text-muted-foreground">
                              {eventSummary.remarks}
                            </p>
                          ) : null}
                        </div>
                        {canAdjustEventAttendance ? <Button
                          type="button"
                          size="icon"
                          variant="outline"
                          className="shrink-0 border-destructive text-destructive hover:bg-destructive/10"
                          aria-label={`Mark ${eventSummary.eventName} missed`}
                          title="Remove event attendance"
                          disabled={isEventAdjustmentBusy}
                          onClick={() => void handleChangeStudentEventAttendance(eventSummary.eventId, false)}
                        >
                          {savingEventId === eventSummary.eventId ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Minus aria-hidden="true" />}
                        </Button> : null}
                      </div>
                    </article>
                  ))
                ) : (
                  <div className="rounded-2xl border border-dashed bg-background p-6 text-center text-sm font-semibold text-muted-foreground">
                    {isLoadingEventsDialogDetails
                      ? "Loading attended events..."
                      : eventsDialogLoadError ? "Event details are not loaded. Resume loading to continue."
                      : "No attended events found for this student."}
                  </div>
                )}
              </section>
            </div>
          </DialogContent>
        </Dialog>

        <Dialog
          open={finalResultDialogOpen}
          onOpenChange={handleFinalResultDialogOpenChange}
        >
          <DialogContent className="min-w-0 max-w-full overflow-y-auto sm:max-w-4xl">
            <DialogHeader>
              <DialogTitle>Edit final attendance result</DialogTitle>
              <DialogDescription>
                Edit the student details, then choose exactly which changed fields to save. Attendance source rows are never rewritten unless you explicitly select them.
              </DialogDescription>
            </DialogHeader>
            <form
              onSubmit={handleSaveFinalResult}
              className="grid min-w-0 grid-cols-1 gap-4 [&>*]:min-w-0 lg:grid-cols-4"
            >
              {isLoadingEditSourceRecords && selectedFinalResultSourceFields.length > 0 ? (
                <LoadingStatus
                  title="Preparing editable source records"
                  detail="Loading only this student's uploaded and manual source rows. The rest of the attendance database is not being downloaded."
                  progress={70}
                  className="lg:col-span-4"
                />
              ) : null}
              {finalResultSaveProgress ? (
                <LoadingStatus
                  title={finalResultSaveProgress.title}
                  detail={finalResultSaveProgress.detail}
                  progress={finalResultSaveProgress.progress}
                  steps={finalResultSaveProgress.steps}
                  className="lg:col-span-4"
                />
              ) : null}
              <label className="space-y-2">
                <span className="text-sm font-bold">Student ID</span>
                <Input
                  value={finalResultForm.studentId}
                  onChange={(event) =>
                    handleFinalResultFieldChange(
                      "studentId",
                      event.target.value,
                    )
                  }
                  className="min-h-10 rounded-xl"
                />
              </label>

              <label className="space-y-2">
                <span className="text-sm font-bold">Name</span>
                <Input
                  value={finalResultForm.name}
                  onChange={(event) =>
                    handleFinalResultFieldChange("name", event.target.value)
                  }
                  className="min-h-10 rounded-xl"
                />
              </label>

              <label className="space-y-2">
                <span className="text-sm font-bold">Year level</span>
                <Input
                  value={finalResultForm.yearLevel}
                  onChange={(event) =>
                    handleFinalResultFieldChange(
                      "yearLevel",
                      event.target.value,
                    )
                  }
                  className="min-h-10 rounded-xl"
                />
              </label>

              <label className="space-y-2">
                <span className="text-sm font-bold">Total absences</span>
                <Input
                  type="number"
                  min={0}
                  value={finalResultForm.totalAbsences}
                  onChange={(event) =>
                    handleFinalResultFieldChange(
                      "totalAbsences",
                      event.target.value,
                    )
                  }
                  className="min-h-10 rounded-xl"
                />
              </label>

              <label className="space-y-2">
                <span className="text-sm font-bold">College</span>
                <Input
                  value={finalResultForm.college}
                  onChange={(event) =>
                    handleFinalResultFieldChange("college", event.target.value)
                  }
                  className="min-h-10 rounded-xl"
                />
              </label>

              <label className="space-y-2">
                <span className="text-sm font-bold">Program</span>
                <Input
                  value={finalResultForm.program}
                  onChange={(event) =>
                    handleFinalResultFieldChange("program", event.target.value)
                  }
                  className="min-h-10 rounded-xl"
                />
              </label>

              <label className="space-y-2">
                <span className="text-sm font-bold">Date</span>
                <DateTimePicker
                  value={finalResultForm.latestScannedAt}
                  onValueChange={(value) =>
                    handleFinalResultFieldChange("latestScannedAt", value)
                  }
                  className="min-h-12 w-full min-w-0 rounded-2xl"
                />
              </label>

              <label className="space-y-2">
                <span className="text-sm font-bold">Institution</span>
                <Input
                  value={finalResultForm.institution}
                  onChange={(event) =>
                    handleFinalResultFieldChange(
                      "institution",
                      event.target.value,
                    )
                  }
                  className="min-h-10 rounded-xl"
                />
              </label>

              <label className="space-y-2 lg:col-span-4">
                <span className="text-sm font-bold">Remarks</span>
                <Textarea
                  value={finalResultForm.remarks}
                  onChange={(event) =>
                    handleFinalResultFieldChange("remarks", event.target.value)
                  }
                  className="min-h-24 rounded-2xl"
                />
              </label>

              <section className="space-y-4 rounded-2xl border bg-muted/20 p-4 lg:col-span-4">
                <div>
                  <p className="font-bold">Choose changes to save</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Student details are saved in one safe profile operation without resaving each attendance event. Total absences, date, and remarks are source-record values and are applied only to source rows you choose below.
                  </p>
                </div>

                {changedFinalResultSaveFields.length ? (
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {changedFinalResultSaveFields.map((field) => {
                      const isSourceField = FINAL_RESULT_SOURCE_SAVE_FIELDS.includes(field);
                      return (
                        <label
                          key={field}
                          className="flex min-h-12 items-center gap-3 rounded-xl border bg-background px-3 py-2 text-sm font-semibold"
                        >
                          <Checkbox
                            checked={selectedFinalResultSaveFields.includes(field)}
                            onCheckedChange={(checked) =>
                              handleFinalResultSaveFieldSelection(field, checked === true)
                            }
                            aria-label={`Save ${FINAL_RESULT_SAVE_FIELD_LABELS[field]}`}
                          />
                          <span className="min-w-0">
                            <span className="block">{FINAL_RESULT_SAVE_FIELD_LABELS[field]}</span>
                            <span className="block text-xs font-normal text-muted-foreground">
                              {isSourceField ? "Source attendance value" : "Student detail"}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                ) : (
                  <div className="rounded-xl border border-dashed bg-background px-4 py-3 text-sm text-muted-foreground">
                    Edit a field above. Only fields that actually changed will appear here.
                  </div>
                )}

                {selectedFinalResultSourceFields.length > 0 ? (
                  <div className="space-y-3 rounded-2xl border bg-background p-4">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <div>
                        <p className="font-bold">Choose source records to update</p>
                        <p className="mt-1 text-sm text-muted-foreground">
                          Only these checked records will receive the selected attendance-value changes.
                        </p>
                      </div>
                      <div className="flex gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isLoadingEditSourceRecords || !eligibleEditSourceRecordIds.length}
                          onClick={() =>
                            setSelectedFinalResultSourceRecordIds(eligibleEditSourceRecordIds)
                          }
                        >
                          Select eligible
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={!selectedFinalResultSourceRecordIds.length}
                          onClick={() => setSelectedFinalResultSourceRecordIds([])}
                        >
                          Clear
                        </Button>
                      </div>
                    </div>

                    {isLoadingEditSourceRecords ? (
                      <p className="text-sm text-muted-foreground">Loading this student's source records...</p>
                    ) : loadedEditSourceRecords.length ? (
                      <div className="grid min-w-0 gap-2 sm:grid-cols-2 lg:max-h-64 lg:overflow-y-auto lg:pr-1">
                        {loadedEditSourceRecords.map((record) => {
                          const exemptionReason = getFinalResultSourceRecordExemptionReason(record);
                          const sourceLabel =
                            "attendance_type" in record
                              ? record.attendance_type === "zero_attendance"
                                ? "Zero attendance"
                                : "Manual attendance"
                              : "Uploaded attendance";
                          const eventLabel = record.event_name || "No event";

                          return (
                            <label
                              key={record.id}
                              className={`flex items-start gap-3 rounded-xl border px-3 py-3 text-sm ${
                                exemptionReason
                                  ? "border-amber-300 bg-amber-50/70 dark:border-amber-900/60 dark:bg-amber-950/20"
                                  : "bg-muted/20"
                              }`}
                            >
                              <Checkbox
                                checked={selectedFinalResultSourceRecordIds.includes(record.id)}
                                disabled={Boolean(exemptionReason)}
                                onCheckedChange={(checked) =>
                                  handleFinalResultSourceRecordSelection(record.id, checked === true)
                                }
                                aria-label={`Select ${sourceLabel} ${eventLabel}`}
                              />
                              <span className="min-w-0">
                                <span className="block wrap-break-word font-semibold">{eventLabel}</span>
                                <span className="mt-0.5 block text-xs text-muted-foreground">{sourceLabel}</span>
                                {exemptionReason ? (
                                  <span className="mt-1 block text-xs font-semibold text-amber-700 dark:text-amber-300">
                                    {exemptionReason} This stale source row is blocked from editing here and is ignored by final attendance calculations. {"attendance_type" in record ? "Remove it from Manual Attendance" : "Remove or correct it in the uploaded attendance source"} if it should no longer exist.
                                  </span>
                                ) : null}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-sm text-muted-foreground">No source attendance records were found for this result.</p>
                    )}
                  </div>
                ) : null}
              </section>

              <div className="flex flex-wrap gap-3 lg:col-span-4">
                <Button
                  type="submit"
                  disabled={
                    isSavingFinalResult ||
                    selectedChangedFinalResultSaveFields.length === 0 ||
                    (selectedFinalResultSourceFields.length > 0 &&
                      (isLoadingEditSourceRecords ||
                        selectedFinalResultSourceRecordIds.length === 0))
                  }
                  className="min-h-10 rounded-xl px-6 font-semibold"
                >
                  {isSavingFinalResult
                    ? `Saving ${Math.round(finalResultSaveProgress?.progress ?? 0)}%...`
                    : selectedChangedFinalResultSaveFields.length
                      ? `Save ${selectedChangedFinalResultSaveFields.length} selected change${selectedChangedFinalResultSaveFields.length === 1 ? "" : "s"}`
                      : "Choose changes to save"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={isSavingFinalResult}
                  onClick={() => handleFinalResultDialogOpenChange(false)}
                  className="min-h-10 rounded-xl px-6 font-semibold"
                >
                  Cancel
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>

        {databaseBusy && <aside role="status" className="flex flex-wrap items-center gap-3 rounded-xl border bg-muted/30 p-3 text-sm">The database is busy. Previously loaded attendance data is retained. <Button variant="outline" disabled={isLoading} onClick={()=>void loadPageData()}>Retry</Button></aside>}
        {pageLoadProgress ? (
          <LoadingStatus
            title="Loading final attendance results"
            detail={pageLoadProgress.detail}
            progress={pageLoadProgress.progress}
            steps={pageLoadProgress.steps}
          />
        ) : null}

        <section className="rounded-2xl border bg-card p-5 shadow-sm">
          {masterlistActive && (
            <aside className="mb-4 space-y-2 rounded-2xl border border-primary/30 bg-primary/5 p-4 text-sm">
              <h3 className="font-bold">How to correct a student's attendance</h3>
              <ol className="list-decimal space-y-1 pl-5">
                <li>Search the student by <strong>name</strong> or <strong>Student ID</strong> in the search box.</li>
                <li>On the student's row, click <strong>Events (attended / expected)</strong>.</li>
                <li>Click <strong>+</strong> next to a missed event to mark it attended, or <strong>−</strong> next to an attended event to mark it missed.</li>
                <li>To change several events at once, tick them and click <strong>Add selected</strong> / <strong>Subtract selected</strong>, or use <strong>Add all</strong> / <strong>Subtract all</strong>.</li>
                <li>Totals and Fines update automatically. Uploaded files are never changed.</li>
              </ol>
              <p>Every student on the masterlist is listed here, including students with no scans yet. They start with all expected events marked absent.</p>
            </aside>
          )}
          <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <h2 className="text-lg font-semibold">Final attendance results</h2>
              {getStoredUser()?.role === "admin" && <CustomScopePreview schoolYearId={selectedSchoolYearId === ALL_YEARS_VALUE ? "" : selectedSchoolYearId} yearLabel={selectedSchoolYearLabel} imports={imports} />}
              <p className="text-sm text-muted-foreground">
                Uploaded and manual attendance are merged by Student ID.
              </p>
            </div>
            <div className="grid w-full gap-2 sm:grid-cols-2 lg:flex lg:w-auto lg:flex-wrap lg:items-center lg:justify-end">
              <Input
                type="search"
                aria-label="Search student by name or ID"
                placeholder="Search student name or ID..."
                value={studentSearch}
                onChange={(event) => setStudentSearch(event.target.value)}
                className="min-h-11 rounded-2xl lg:min-w-64"
              />
              <SortSelect
                value={sortOrder}
                onValueChange={setSortOrder}
                ariaLabel="Sort attendance results and imports"
                className="rounded-2xl lg:w-44"
              />
              <div className="grid grid-cols-2 gap-2">
                <Input
                  type="date"
                  aria-label="Attendance from date"
                  value={fromDate}
                  max={toDate || undefined}
                  onChange={(event) => setFromDate(event.target.value)}
                  className="min-h-11 rounded-2xl"
                />
                <Input
                  type="date"
                  aria-label="Attendance to date"
                  value={toDate}
                  min={fromDate || undefined}
                  onChange={(event) => setToDate(event.target.value)}
                  className="min-h-11 rounded-2xl"
                />
              </div>
              <Select value={collegeFilter} onValueChange={setCollegeFilter}>
                <SelectTrigger className="min-h-11 w-full min-w-0 max-w-none rounded-2xl lg:max-w-64">
                  <SelectValue placeholder="College" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all_colleges__">All colleges</SelectItem>
                  {collegeOptions.map((college) => (
                    <SelectItem key={college} value={college}>
                      {college}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-sm font-bold text-muted-foreground">
                {formatNumber(displayedFinalResults.length)} result/s
              </p>
              <ProtectedDeleteDialog
                trigger={
                  <Button
                    type="button"
                    variant="outline"
                    disabled={
                      isDeletingFinalResults || !selectedFinalResultIds.length
                    }
                    className="min-h-10 rounded-xl px-4 text-xs font-semibold"
                  >
                    Delete Selected
                  </Button>
                }
                title="Delete selected final attendance results?"
                description={
                  <>
                    This will permanently delete {formatNumber(
                      selectedFinalResultIds.length,
                    )} selected final attendance result/s. This action cannot
                    be undone.
                  </>
                }
                confirmationPhrase="DELETE SELECTED"
                confirmLabel="Delete Selected"
                isPending={isDeletingFinalResults}
                onConfirm={handleDeleteSelectedFinalResults}
              />
              <ProtectedDeleteDialog
                trigger={
                  <Button
                    type="button"
                    variant="outline"
                    disabled={
                      isDeletingFinalResults || !displayedFinalResults.length
                    }
                    className="min-h-10 rounded-xl px-4 text-xs font-semibold"
                  >
                    Delete All
                  </Button>
                }
                title="Delete all final attendance results?"
                description={
                  <>
                    This will permanently delete all {formatNumber(
                      displayedFinalResults.length,
                    )} displayed final attendance result/s. This action cannot
                    be undone.
                  </>
                }
                confirmationPhrase="DELETE ALL"
                confirmLabel="Delete All"
                isPending={isDeletingFinalResults}
                onConfirm={handleDeleteAllFinalResults}
              />
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2 lg:hidden">
            <label className="flex min-h-11 items-center gap-3 rounded-xl border bg-muted/20 px-3 py-2 text-sm font-semibold md:col-span-2">
              <Checkbox
                checked={allDisplayedFinalResultsSelected}
                onCheckedChange={(checked) => handleSelectAllFinalResults(checked === true)}
                aria-label="Select all final attendance results"
              />
              Select all displayed results
            </label>
            {paginatedFinalResults.length ? (
              paginatedFinalResults.map((result) => (
                <article key={result.id} className="min-w-0 rounded-2xl border bg-background p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="break-all font-black" title={result.student_id}>{result.student_id}</p>
                      <p className="mt-1 text-sm font-semibold wrap-anywhere" title={result.name}>{result.name}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Checkbox
                        checked={selectedFinalResultIds.includes(result.id)}
                        onCheckedChange={(checked) => handleFinalResultSelection(result.id, checked === true)}
                        aria-label={`Select final result for ${result.student_id}`}
                      />
                      <ActionMenu
                        ariaLabel={`Actions for ${result.student_id}`}
                        actions={[{ label: "Edit", onSelect: () => handleOpenEditFinalResult(result) }]}
                      />
                    </div>
                  </div>
                  <div className="mt-4 flex items-center justify-between gap-3">
                    <span className={`inline-flex rounded-full border px-3 py-1 text-xs font-semibold ${getResultBadgeClassName(result)}`}>
                      {getResultLabel(result, masterlistActive)}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void handleOpenEventsDialog(result)}
                      className="min-h-11 rounded-xl px-3 text-xs font-semibold"
                    >
                      Events ({result.attended_events} / {result.expected_events})
                    </Button>
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
                    <div className="min-w-0">
                      <p className="text-xs font-bold uppercase text-muted-foreground">College</p>
                      <p className="mt-1 truncate max-lg:overflow-visible max-lg:whitespace-normal max-lg:text-clip max-lg:wrap-anywhere font-semibold" title={result.college || "—"}>{result.college || "—"}</p>
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold uppercase text-muted-foreground">Program</p>
                      <p className="mt-1 truncate max-lg:overflow-visible max-lg:whitespace-normal max-lg:text-clip max-lg:wrap-anywhere font-semibold" title={result.program || "—"}>{result.program || "—"}</p>
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold uppercase text-muted-foreground">Date</p>
                      <p className="mt-1 text-xs font-semibold text-muted-foreground">{formatDateTime(result.latest_scanned_at)}</p>
                    </div>
                    <div className="flex items-end justify-end">
                      <span className="text-xs font-bold text-muted-foreground">{result.attended_events} attended</span>
                    </div>
                  </div>
                </article>
              ))
            ) : (
              <div className="rounded-2xl border border-dashed bg-background p-6 text-center text-sm font-semibold text-muted-foreground md:col-span-2">
                {isLoading ? "Loading final results..." : "No final attendance results found."}
              </div>
            )}
          </div>

          <div className="table-scroll-hint hidden min-w-0 max-w-full overscroll-x-contain overflow-x-auto rounded-2xl border bg-background lg:block">
            <table className="w-full min-w-262.5 text-left text-sm">
              <thead className="bg-muted/60 text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="sticky left-0 z-30 w-12 bg-muted/95 px-4 py-3">
                    <Checkbox
                      checked={allDisplayedFinalResultsSelected}
                      onCheckedChange={(checked) =>
                        handleSelectAllFinalResults(checked === true)
                      }
                      aria-label="Select all final attendance results"
                    />
                  </th>
                  <th className="sticky left-12 z-20 bg-muted/95 px-4 py-3">Student ID</th>
                  <th className="px-4 py-3">Name</th>
                  <th className="px-4 py-3">College</th>
                  <th className="px-4 py-3">Program</th>
                  <th className="px-4 py-3">Events</th>
                  <th className="px-4 py-3">Absences</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {paginatedFinalResults.length ? (
                  paginatedFinalResults.map((result) => {
                    return (
                      <tr key={result.id} className="border-t">
                        <td className="sticky left-0 z-20 bg-background px-4 py-3">
                          <Checkbox
                            checked={selectedFinalResultIds.includes(result.id)}
                            onCheckedChange={(checked) =>
                              handleFinalResultSelection(
                                result.id,
                                checked === true,
                              )
                            }
                            aria-label={`Select final result for ${result.student_id}`}
                          />
                        </td>
                        <td className="sticky left-12 z-10 bg-background px-4 py-3 wrap-break-word font-semibold">
                          {result.student_id}
                        </td>
                        <td className="px-4 py-3 wrap-break-word font-semibold">
                          {result.name}
                        </td>
                        <td className="px-4 py-3 wrap-break-word text-muted-foreground">
                          {result.college || "—"}
                        </td>
                        <td className="px-4 py-3 wrap-break-word text-muted-foreground">
                          {result.program || "—"}
                        </td>
                        <td className="px-4 py-3">
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => void handleOpenEventsDialog(result)}
                            className="min-h-10 rounded-xl px-4 py-2 text-xs font-semibold"
                          >
                            Events ({result.attended_events} / {result.expected_events})
                          </Button>
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex rounded-full border px-3 py-1 text-xs font-semibold ${getResultBadgeClassName(result)}`}
                          >
                            {getResultLabel(result, masterlistActive)}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">
                          {formatDateTime(result.latest_scanned_at)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <ActionMenu
                            ariaLabel={`Actions for ${result.student_id}`}
                            actions={[
                              {
                                label: "Edit",
                                onSelect: () => handleOpenEditFinalResult(result),
                              },
                            ]}
                          />
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td
                      colSpan={9}
                      className="px-4 py-10 text-center text-sm font-semibold text-muted-foreground"
                    >
                      {isLoading
                        ? "Loading final results..."
                        : "No final attendance results found."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="mt-4 flex flex-col gap-3 rounded-2xl border bg-muted/20 p-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm font-semibold text-muted-foreground">
              Showing {formatNumber(finalResultsRangeStart)}–{formatNumber(finalResultsRangeEnd)} of {formatNumber(displayedFinalResults.length)} result/s
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Show</span>
              <Select value={rowsPerPage} onValueChange={setRowsPerPage}>
                <SelectTrigger className="h-10 w-28 rounded-xl bg-background">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="10">10 rows</SelectItem>
                  <SelectItem value="50">50 rows</SelectItem>
                  <SelectItem value="100">100 rows</SelectItem>
                  <SelectItem value="all">All rows</SelectItem>
                </SelectContent>
              </Select>
              <Button
                type="button"
                variant="outline"
                disabled={currentPage <= 1 || rowsPerPage === "all"}
                onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
                className="h-10 rounded-xl px-4 text-xs font-bold"
              >
                Previous
              </Button>
              <span className="min-w-20 text-center text-xs font-bold text-muted-foreground">
                Page {currentPage} of {finalResultsTotalPages}
              </span>
              <Button
                type="button"
                variant="outline"
                disabled={currentPage >= finalResultsTotalPages || rowsPerPage === "all"}
                onClick={() => setCurrentPage((page) => Math.min(finalResultsTotalPages, page + 1))}
                className="h-10 rounded-xl px-4 text-xs font-bold"
              >
                Next
              </Button>
            </div>
          </div>
        </section>

        <section className="rounded-2xl border bg-card p-5 shadow-sm">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h2 className="text-lg font-semibold">Recent uploaded files</h2>
              <p className="text-xs text-muted-foreground">Across all school years · {imports.length.toLocaleString()} saved file/s{imports.length > 100 ? " · Showing first 100 for the selected sort" : ""}</p>
            </div>
            <SortSelect
              value={importsSortOrder}
              onValueChange={setImportsSortOrder}
              ariaLabel="Sort attendance imports"
              className="sm:w-44"
            />
          </div>
          <div className="mt-4 grid gap-3">
            {isLoadingImports ? (
              <p className="rounded-2xl border bg-background p-5 text-sm text-muted-foreground" role="status">
                Loading uploaded files...
              </p>
            ) : importsLoadError ? (
              <p className="rounded-2xl border border-destructive bg-background p-5 wrap-break-word text-sm text-destructive" role="alert">
                Unable to load uploaded files: {importsLoadError}
              </p>
            ) : imports.length ? (
              sortedImports.slice(0, 100).map((item) => (
                <article
                  key={item.id}
                  className="min-w-0 rounded-2xl border bg-background p-4"
                >
                  <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="break-all font-semibold">{item.file_name}</p>
                      <p className="mt-1 wrap-break-word text-sm text-muted-foreground">
                        {item.event_name || "Uploaded attendance"} •{" "}
                        {item.college_label || "College not recorded"} •{" "}
                        {formatDateTime(item.created_at)}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <p className="text-sm font-bold text-muted-foreground">
                        {formatNumber(item.rows_valid)} valid /{" "}
                        {formatNumber(item.rows_total)} total
                      </p>
                      <ActionMenu
                        ariaLabel={`Actions for uploaded file ${item.file_name}`}
                        actions={[
                          {
                            label: deletingImportId === item.id ? "Deleting..." : "Delete file",
                            disabled: Boolean(deletingImportId) || isSaving,
                            onSelect: () => void handleOpenDeleteAttendanceImport(item),
                          },
                        ]}
                      />
                    </div>
                  </div>
                </article>
              ))
            ) : (
              <div className="rounded-2xl border border-dashed bg-background p-6 text-center text-sm font-semibold text-muted-foreground">
                No uploaded attendance files found.
              </div>
            )}
          </div>
        </section>
      </div>

      <AlertDialog
        open={Boolean(deleteImportTarget)}
        onOpenChange={(open) => {
          if (open || deletingImportId) return;
          setDeleteImportTarget(null);
          setDeleteImportImpact(null);
          setDeleteImportConfirmation("");
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete uploaded attendance file?</AlertDialogTitle>
            <AlertDialogDescription>
              The file will be moved to Recently deleted and can be restored
              during the retention window.
            </AlertDialogDescription>
          </AlertDialogHeader>

          {deleteImportTarget ? (
            <div className="grid gap-4 text-sm">
              <div className="rounded-2xl border bg-muted/30 p-4">
                {isLoadingDeleteImportImpact ? (
                  <p className="font-semibold text-muted-foreground">
                    Calculating attendance and fine impact...
                  </p>
                ) : deleteImportImpact ? (
                  <div className="grid gap-2">
                    <p className="font-bold">
                      This file contains {formatNumber(deleteImportImpact.recordCount)} attendance
                      records for {formatNumber(deleteImportImpact.distinctStudentCount)} students
                      across {formatNumber(deleteImportImpact.affectedEvents.length)} event
                      {deleteImportImpact.affectedEvents.length === 1 ? "" : "s"}.
                    </p>
                    <p className="text-muted-foreground">
                      Deleting it will add absences for {formatNumber(deleteImportImpact.studentsGainingAbsence)} students
                      and create or change {formatNumber(deleteImportImpact.finesCreatedOrChanged)} fines.
                    </p>
                  </div>
                ) : null}
              </div>

              <label className="grid gap-2 font-semibold">
                <span>Type the file name exactly: {deleteImportTarget.file_name}</span>
                <Input
                  value={deleteImportConfirmation}
                  onChange={(event) => setDeleteImportConfirmation(event.target.value)}
                  disabled={Boolean(deletingImportId)}
                  autoComplete="off"
                  aria-label="Delete file confirmation"
                />
              </label>
            </div>
          ) : null}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(deletingImportId)}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void handleDeleteAttendanceImport()}
              disabled={
                Boolean(deletingImportId) ||
                isLoadingDeleteImportImpact ||
                !deleteImportImpact ||
                !deleteImportTarget ||
                deleteImportConfirmation !== deleteImportTarget.file_name
              }
              className="bg-destructive text-destructive-foreground hover:opacity-90"
            >
              {deletingImportId ? "Deleting..." : "Delete File"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}
