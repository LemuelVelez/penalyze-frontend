import { fetchWithRetry, responseError } from "./http";
import { checkUnauthorized } from "./auth";
import { readProgressStream } from "./progressStream";

export const CALCULATION_STATUS_UPDATED_EVENT = "calculation-status-updated";

// Attendance list endpoints return no more than 200 rows per request.
const ATTENDANCE_API_MAX_PAGE_SIZE = 200;

export function notifyCalculationStatusUpdated() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(CALCULATION_STATUS_UPDATED_EVENT));
  }
}

export type ImportStatus = "previewed" | "saved" | "failed";
export type AttendanceImportProgressStage =
  | "preparing"
  | "parsing"
  | "validating"
  | "saving"
  | "syncing"
  | "completed"
  | "cancelled";

export type EventCollegeCheckerRow = {
  event_id: string;
  event_name: string;
  college_key: string;
  college_label: string;
  record_count: number;
  uploaded_student_count: number;
  last_record_at: string | null;
  has_upload: boolean;
  is_exempt: boolean;
  exemption_id: string | null;
  status: "exempt" | "missing" | "uploaded";
};

export type EventCollegeExemption = {
  id: string;
  school_year_id: string | null;
  event_id: string;
  event_name: string;
  college_key: string;
  college_label: string;
  reason: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type EventYearLevelExemption = {
  id: string;
  school_year_id: string | null;
  event_id: string;
  event_name: string;
  year_level_key: string;
  year_level_label: string;
  college_key: string | null;
  college_label: string | null;
  reason: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type RemoveSelectedEventExemptionsProgress = {
  stage:
    | "validating"
    | "waiting_for_lock"
    | "removing_exemptions"
    | "syncing_absences"
    | "refreshing_final_results"
    | "refreshing_calculations"
    | "refreshing_penalties"
    | "finalizing";
  percent: number;
  message: string;
  completed?: number;
  total?: number;
};

export type SaveEventExemptionsProgress = {
  stage:
    | "validating"
    | "waiting_for_lock"
    | "saving_exemptions"
    | "collecting_students"
    | "syncing_absences"
    | "refreshing_final_results"
    | "refreshing_calculations"
    | "refreshing_penalties"
    | "finalizing";
  percent: number;
  message: string;
  completed?: number;
  total?: number;
};

export type RemoveSelectedEventExemptionsResult = {
  removedCollegeExemptions: EventCollegeExemption[];
  removedYearLevelExemptions: EventYearLevelExemption[];
};

export type EventExemptionImpact = {
  event_id: string;
  event_name: string;
  students_attended: number;
  students_losing_absence: number;
  penalties_before: number;
  penalties_after: number;
  already_exempted: boolean;
  in_roster_scope: boolean;
};

export type AttendanceCollege = { key: string; label: string };

export type AttendanceEvent = {
  id: string;
  school_year_id: string | null;
  name: string;
  event_start_at: string | null;
  event_end_at: string | null;
  description: string | null;
  attendees_count: number;
  event_order: number;
  created_at: string;
  updated_at: string;
  exempted_colleges: Array<{ id: string; college_key: string; college_label: string }>;
  exempted_year_levels: Array<{
    id: string;
    year_level_key: string;
    year_level_label: string;
    college_key: string | null;
    college_label: string | null;
  }>;
};

export type AttendanceRecord = {
  id: string;
  school_year_id: string | null;
  import_id: string | null;
  event_id: string | null;
  event_name: string | null;
  event_order?: number | null;
  event_start_at?: string | null;
  event_end_at?: string | null;
  student_id: string;
  name: string;
  year_level: string | null;
  college: string | null;
  program: string | null;
  institution: string | null;
  no_of_absences: number;
  remarks: string | null;
  scanned_at: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  delete_reason: string | null;
  created_at: string;
  updated_at: string;
  masterlist_status?: ParsedAttendanceRow["masterlist_status"] | null;
  masterlist_original?: ParsedAttendanceRow["masterlist_original"] | null;
};

export type ManualAttendanceType = "manual" | "zero_attendance";
export type CalculationSourceType = "imported" | "manual" | "zero_attendance";

export type ManualAttendanceRecord = {
  id: string;
  school_year_id: string | null;
  event_id: string | null;
  event_name?: string | null;
  event_order?: number | null;
  event_start_at?: string | null;
  event_end_at?: string | null;
  attendance_type: ManualAttendanceType;
  student_id: string;
  name: string;
  year_level: string | null;
  college: string | null;
  program: string | null;
  institution: string | null;
  no_of_absences: number;
  remarks: string | null;
  scanned_at: string | null;
  created_at: string;
  updated_at: string;
  masterlist_status?: ParsedAttendanceRow["masterlist_status"] | null;
  masterlist_original?: ParsedAttendanceRow["masterlist_original"] | null;
};

export type AttendanceFinalResultRecord = {
  id: string;
  school_year_id: string | null;
  import_id: string | null;
  student_id: string;
  name: string;
  year_level: string | null;
  college: string | null;
  program: string | null;
  institution: string | null;
  college_key: string | null;
  attended_events: number;
  expected_events: number;
  total_absences: number;
  absence_calculation_source: string;
  attendance_status: string;
  consistency_warning?: string | null;
  missed_events?: Array<{
    id: string;
    name: string;
    event_order: number | null;
    event_start_at: string | null;
    event_end_at: string | null;
  }>;
  event_details_page?: { nextCursor: string | null; scanned: number; total: number };
  event_details?: Array<{
    id: string;
    name: string;
    event_order: number | null;
    event_start_at: string | null;
    event_end_at: string | null;
    attended: boolean;
    source: "Uploaded" | "Manual" | null;
    record_id: string | null;
    scanned_at: string | null;
    remarks: string | null;
  }>;
  latest_scanned_at: string | null;
  source_updated_at: string | null;
  created_at: string;
  updated_at: string;
};

export type AttendanceFinalResultProfileField =
  | "studentId"
  | "name"
  | "yearLevel"
  | "college"
  | "program"
  | "institution";

export type AttendanceFinalResultProfileUpdateInput = {
  fields: AttendanceFinalResultProfileField[];
  studentId?: string;
  name?: string;
  yearLevel?: string;
  college?: string;
  program?: string;
  institution?: string;
};

export type AttendanceFinalResultProfileUpdateResult = {
  finalResult: AttendanceFinalResultRecord;
  updatedFields: AttendanceFinalResultProfileField[];
  mergedIntoExistingStudent: boolean;
};

export type CalculationPendingImport = {
  id: string;
  name: string;
};

export type CalculationPendingSummaryRecord = {
  needsCalculation: boolean;
  lastCalculatedAt: string | null;
  latestInputChangeAt: string | null;
  uncalculatedImports: CalculationPendingImport[];
  changedSourceTypes: CalculationSourceType[];
  dependencyChanges: string[];
};

export type CalculationStatusRecord = {
  calculationScopeKey: string;
  pending: boolean;
  hasSourceData: boolean;
  hasSavedResults: boolean;
  sourceRecordCount: number;
  savedSourceRecordCount: number;
  sourceStudentCount: number;
  savedResultCount: number;
  latestSourceUpdatedAt: string | null;
  lastCalculatedAt: string | null;
  revision: string;
  outsideSelection?: {
    pending: boolean;
    uncalculatedImports: CalculationPendingImport[];
    changedSourceTypes: CalculationSourceType[];
    dependencyChanges: string[];
  };
};

export type CalculationResultRecord = {
  id: string;
  school_year_id: string | null;
  calculation_scope_key: string;
  import_ids: string[];
  student_id: string;
  name: string;
  year_level: string | null;
  college: string | null;
  program: string | null;
  institution: string | null;
  college_key: string | null;
  attended_events: number;
  expected_events: number;
  imported_absences: number;
  manual_absences: number;
  total_absences: number;
  absence_calculation_source: string;
  attendance_status: string;
  consistency_warning?: string | null;
  penalty_id: string | null;
  prescribed_penalty: string | null;
  source_record_count: number;
  latest_scanned_at: string | null;
  source_updated_at: string | null;
  calculated_at: string;
  created_at: string;
  updated_at: string;
};

export type AttendanceImportRecord = {
  id: string;
  school_year_id: string | null;
  event_id: string | null;
  event_name: string | null;
  event_name_snapshot: string | null;
  college_key: string | null;
  college_label: string | null;
  needs_reattachment: boolean;
  uploaded_by: string | null;
  uploader_name?: string | null;
  uploader_email?: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  deleted_by_name?: string | null;
  deleted_by_email?: string | null;
  delete_reason: string | null;
  purge_after?: string | null;
  days_remaining?: number | null;
  file_name: string;
  file_type: string;
  rows_total: number;
  rows_valid: number;
  rows_invalid: number;
  status: ImportStatus;
  created_at: string;
};

export type AttendanceDashboardOverview = {
  attendanceRecordCount: number;
  recentAttendanceRecords: AttendanceRecord[];
  recentImports: AttendanceImportRecord[];
  attendanceTrend: Array<{ date: string; count: number }>;
  attendanceByCollege: Array<{ college: string; count: number }>;
  partial?: boolean;
  failedSections?: Array<"summary" | "recentRecords" | "recentImports">;
};

export type AttendanceImportDeleteImpact = {
  importId: string;
  fileName: string;
  uploadedAt: string;
  uploader: { id: string | null; name: string | null; email: string | null };
  recordCount: number;
  distinctStudentCount: number;
  affectedEvents: Array<{
    id: string | null;
    name: string;
    recordCount: number;
  }>;
  studentsGainingAbsence: number;
  finesCreatedOrChanged: number;
};

export type RestoredAttendanceImportResult = {
  import: AttendanceImportRecord;
  restored: boolean;
  reattachedEvent: AttendanceEvent | null;
  needsReattachment: boolean;
};

export type DeletedAttendanceImportsResult = {
  deletedCount: number;
  deletedImports: AttendanceImportRecord[];
};

export type DeletedAttendanceRecordsResult<TRecord> = {
  deletedCount: number;
  deletedRecords: TRecord[];
};

export type AttendanceImportInput = {
  schoolYearId?: string;
  eventId?: string;
  eventName?: string;
  eventStartAt?: string;
  eventEndAt?: string;
  scannedAt?: string | null;
  studentId: string;
  name: string;
  yearLevel?: string;
  college?: string;
  program?: string;
  institution?: string;
  noOfAbsences?: number;
  remarks?: string;
  attendanceType?: ManualAttendanceType;
};

export type ManualAttendanceInput = AttendanceImportInput;

export type AttendanceEventInput = {
  schoolYearId?: string;
  name: string;
  eventStartAt?: string;
  eventEndAt?: string;
  description?: string;
  eventOrder?: number;
};

export type ParsedAttendanceRow = AttendanceImportInput & {
  masterlist_status?: "matched_by_id" | "matched_by_partial_id" | "matched_by_name" | "id_name_mismatch" | "unmatched" | "no_masterlist";
  masterlist_original?: { studentId: string; name: string; college?: string; program?: string; yearLevel?: string; reconciledStudentNumber?: string };
  rowNumber: number;
  errors: string[];
  warnings?: string[];
  raw: Record<string, unknown>;
};

export type AttendanceEventMergeCandidate = {
  source: "existing" | "batch";
  eventId: string | null;
  batchFileIndex: number | null;
  eventName: string;
  eventStartAt: string | null;
  eventEndAt: string | null;
  attendeesCount: number;
  score: number;
  confidence: "high" | "medium" | "low";
  reasons: string[];
};

export type AttendanceDetectedEventMetadata = {
  eventName: string | null;
  eventStartAt: string | null;
  eventEndAt: string | null;
  schoolYearLabel: string | null;
  mergeCandidates?: AttendanceEventMergeCandidate[];
};

export type AttendancePreviewResult = {
  previewError?: string;
  fileName: string;
  fileType: string;
  rowsTotal: number;
  rowsValid: number;
  rowsInvalid: number;
  rows: ParsedAttendanceRow[];
  detectedEvent: AttendanceDetectedEventMetadata;
};

export type AttendanceImportStageCounts = {
  parsed: number;
  normalized: number;
  valid: number;
  merged: number;
  saved: number;
  distinctFinalResults: number;
};

export type AttendanceImportInvalidRow = {
  rowNumber: number;
  studentId: string;
  name: string;
  errors: string[];
};

export type AttendanceImportMergedRow = {
  mergeKey: string;
  studentId: string;
  names: string[];
  sourceRowNumbers: number[];
};

export type AttendanceImportReconciliation = {
  rowsInSource: number;
  rowsInvalid: AttendanceImportInvalidRow[];
  rowsMerged: AttendanceImportMergedRow[];
  rowsExempted: Array<{
    rowNumber: number;
    studentId: string;
    name: string;
    eventName: string;
    reason: string;
  }>;
  rowsSaved: number;
  stageCounts: AttendanceImportStageCounts;
};

export type AttendanceImportProgress = {
  stage: AttendanceImportProgressStage;
  percent: number;
  message: string;
  processedRows: number;
  totalRows: number;
  savedRecords: number;
  createdFines: number;
  stageCounts?: AttendanceImportStageCounts;
};

export type AttendanceImportProgressCallback = (
  progress: AttendanceImportProgress,
) => void;

export type AttendanceFineRecord = {
  id: string;
  school_year_id: string | null;
  attendance_record_id: string | null;
  penalty_id: string | null;
  student_id: string;
  name: string;
  no_of_absences: number;
  prescribed_penalty: string;
  status: string;
  attendance_event_id?: string | null;
  attendance_remarks?: string | null;
  created_at?: string;
  updated_at?: string;
};

export type SavedAttendanceImportResult = AttendancePreviewResult & {
  importId: string;
  event: AttendanceEvent | null;
  savedRecords: AttendanceRecord[];
  createdFines: AttendanceFineRecord[];
  reconciliation: AttendanceImportReconciliation;
};

export type AttendanceBatchFileSaveResult = {
  fileName: string;
  status: "saved" | "skipped_exempt";
  error: string | null;
  result: SavedAttendanceImportResult | null;
  exemptedRows: number;
};

export type AttendanceBatchSaveResult = {
  files: AttendanceBatchFileSaveResult[];
  filesSaved: number;
  filesSkipped: number;
  filesFailed: number;
  recordsSaved: number;
  finesCreated: number;
  syncWarnings?: string[];
  repositorySyncCompleted?: boolean;
};

export type ManualAttendanceSaveResult = {
  event: AttendanceEvent | null;
  record: AttendanceRecord;
  manualRecord?: ManualAttendanceRecord;
  records?: AttendanceRecord[];
  fine: SavedAttendanceImportResult["createdFines"][number] | null;
};

export type ManualAttendanceBulkSaveResult = {
  event: AttendanceEvent | null;
  records: AttendanceRecord[];
  updatedRecordIds: string[];
  fines: SavedAttendanceImportResult["createdFines"];
};

type ApiEnvelope<T> = {
  message?: string;
  data?: T;
};

type ListOptions = {
  schoolYearId?: string;
  studentId?: string;
  studentName?: string;
  studentCollege?: string;
  studentProgram?: string;
  studentYearLevel?: string;
  eventId?: string;
  importIds?: string[];
  sourceTypes?: CalculationSourceType[];
  college?: string;
  limit?: number;
  offset?: number;
  includeDeleted?: boolean;
  includeMissedEvents?: boolean;
  includeEventDetails?: boolean;
  eventDetailsCursor?: string;
  eventDetailsPageSize?: number;
  consolidatedOnly?: boolean;
  zeroAttendanceOnly?: boolean;
  signal?: AbortSignal;
};

export type AttendanceRowEventAssignment = {
  eventId?: string;
  eventName?: string;
  eventStartAt?: string;
  eventEndAt?: string;
  forceCreateEvent?: boolean;
};

export type AttendanceFileSaveOption = {
  rowEventOverrides?: Record<string, AttendanceRowEventAssignment>;
  rowEventsReviewed?: boolean;
  college?: string;
  rowCollegeOverrides?: Record<string, string>;
  rowMasterlistOverrides?: Record<string, string>;
  index?: number;
  fileName?: string;
  schoolYearId?: string;
  eventId?: string;
  eventName?: string;
  eventStartAt?: string;
  eventEndAt?: string;
  eventDescription?: string;
  resumeImportId?: string;
  mergeIntoEventId?: string;
  mergeIntoBatchIndex?: number;
  forceCreateEvent?: boolean;
  allowExemptedRows?: boolean;
  keepEventName?: "existing" | "incoming";
  keepEventSchedule?: "existing" | "incoming";
};

export type AttendanceEventDuplicateGroup = {
  schoolYearId: string | null;
  score: number;
  confidence: "high" | "medium" | "low";
  reasons: string[];
  events: AttendanceEvent[];
};

export type AttendanceEventMergeImpact = {
  targetEvent: AttendanceEvent;
  sourceEvents: AttendanceEvent[];
  movedCounts: {
    attendanceRecords: number;
    attendanceImports: number;
    manualAttendanceRecords: number;
    attendanceRequestEvents: number;
  };
  affectedStudents: number;
};

export type AttendanceEventMergeResult = AttendanceEventMergeImpact & {
  sourceEventIds: string[];
};

export type AttendanceImportSaveOptions = AttendanceFileSaveOption & {
  fileOptions?: AttendanceFileSaveOption[];
  repositorySources?: Array<{ uploadId: string; updatedAt: string }>;
  onProgress?: AttendanceImportProgressCallback;
  signal?: AbortSignal;
};

export type AttendanceRowsSaveInput = {
  college?: string;
  rowCollegeOverrides?: Record<string, string>;
  rowMasterlistOverrides?: Record<string, string>;
  schoolYearId?: string;
  eventId?: string;
  eventName?: string;
  eventStartAt?: string;
  eventEndAt?: string;
  eventDescription?: string;
  resumeImportId?: string;
  fileName?: string;
  fileType?: string;
  rows: ParsedAttendanceRow[];
  onProgress?: AttendanceImportProgressCallback;
  signal?: AbortSignal;
};

const ACCEPTED_ATTENDANCE_FILE_TYPES = ".xlsx,.csv";
const LOCAL_API_BASE_URL = "http://localhost:3000";

function normalizeBaseUrl(value: unknown) {
  return String(value ?? "")
    .trim()
    .replace(/\/+$/, "");
}

function getEnvUrl(...keys: string[]) {
  const env = (import.meta as any).env ?? {};

  for (const key of keys) {
    const value = normalizeBaseUrl(env[key]);
    if (value) return value;
  }

  return "";
}

function getRuntimeOrigin() {
  if (typeof window === "undefined") return "";
  return normalizeBaseUrl(window.location.origin);
}

function isLocalUrl(value: string) {
  if (!value) return false;

  try {
    const { hostname } = new URL(value);
    return (
      hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1"
    );
  } catch {
    return value.includes("localhost") || value.includes("127.0.0.1");
  }
}

function getFrontendBaseUrl() {
  return (
    getEnvUrl("VITE_Frontend_URL", "VITE_FRONTEND_URL", "VITE_APP_URL") ||
    getRuntimeOrigin()
  );
}

function getApiBaseUrl() {
  const backendUrl = getEnvUrl(
    "VITE_Backend_URL",
    "VITE_BACKEND_URL",
    "VITE_API_URL",
    "Backend_URL",
    "BACKEND_URL",
  );

  if (backendUrl) return backendUrl;

  const frontendUrl = getFrontendBaseUrl();

  if (frontendUrl && !isLocalUrl(frontendUrl)) {
    return frontendUrl;
  }

  return LOCAL_API_BASE_URL;
}

function buildSearchParams(
  params: Record<string, string | number | undefined>,
) {
  const search = new URLSearchParams();

  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== "") search.set(key, String(value));
  });

  const text = search.toString();
  return text ? `?${text}` : "";
}

async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
  retryOptions?: { maxRetries?: number; maxRetryDelayMs?: number },
) {
  const headers = new Headers(options.headers);
  headers.set("X-Penalyze-Request", "1");

  if (
    !headers.has("Content-Type") &&
    options.body &&
    !(options.body instanceof FormData)
  ) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetchWithRetry(`${getApiBaseUrl()}${path}`, {
    ...options,
    headers,
    credentials: "include",
  }, retryOptions);
  checkUnauthorized(response);

  const contentType = response.headers.get("content-type") ?? "";
  const payload = contentType.includes("application/json")
    ? await response.json()
    : null;

  if (!response.ok) {
    throw responseError(response,payload);
  }

  return payload as ApiEnvelope<T>;
}

function getApiRequestHeaders(options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  headers.set("X-Penalyze-Request", "1");

  if (
    !headers.has("Content-Type") &&
    options.body &&
    !(options.body instanceof FormData)
  ) {
    headers.set("Content-Type", "application/json");
  }

  return headers;
}

async function apiProgressRequest<T>(
  path: string,
  options: RequestInit = {},
  onProgress?: AttendanceImportProgressCallback,
) {
  const response = await fetch(`${getApiBaseUrl()}${path}`, {
    ...options,
    headers: getApiRequestHeaders(options),
    credentials: "include",
  });
  checkUnauthorized(response);

  if (!response.ok) {
    const contentType = response.headers.get("content-type") ?? "";
    const payload = contentType.includes("application/json")
      ? await response.json()
      : null;
    throw new Error(
      payload?.message || `Request failed with status ${response.status}.`,
    );
  }

  return readProgressStream<AttendanceImportProgress, T>(response, onProgress, {
    errorFallback: "Unable to save attendance import.",
    missingSuccessMessage: "Attendance import finished without a saved result.",
  });
}

function appendSaveOptions(
  body: FormData,
  options: AttendanceImportSaveOptions = {},
) {
  if (options.college) body.set("college", options.college);
  if (options.schoolYearId) body.set("schoolYearId", options.schoolYearId);
  if (options.eventId) body.set("eventId", options.eventId);
  if (options.eventName) body.set("eventName", options.eventName);
  if (options.eventStartAt) body.set("eventStartAt", options.eventStartAt);
  if (options.eventEndAt) body.set("eventEndAt", options.eventEndAt);
  if (options.eventDescription)
    body.set("eventDescription", options.eventDescription);
  if (options.resumeImportId)
    body.set("resumeImportId", options.resumeImportId);
  if (options.allowExemptedRows)
    body.set("allowExemptedRows", "true");
  if (options.rowMasterlistOverrides)
    body.set("rowMasterlistOverrides", JSON.stringify(options.rowMasterlistOverrides));
  if (options.fileOptions?.length)
    body.set("fileOptions", JSON.stringify(options.fileOptions));
  if (options.repositorySources?.length)
    body.set("repositorySources", JSON.stringify(options.repositorySources));
}

export function getAcceptedAttendanceFileTypes() {
  return ACCEPTED_ATTENDANCE_FILE_TYPES;
}

export function normalizeStudentId(value: unknown) {
  return String(value ?? "")
    .trim()
    .toLowerCase();
}

export async function listAttendanceEvents(
  options: Pick<ListOptions, "schoolYearId" | "limit" | "offset"> = {},
) {
  const query = buildSearchParams({
    schoolYearId: options.schoolYearId,
    limit: options.limit ?? 100,
    offset: options.offset ?? 0,
  });

  const response = await apiRequest<AttendanceEvent[]>(
    `/api/attendance/events${query}`,
  );
  return response.data ?? [];
}

export async function listAttendanceEventDuplicateGroups(options: {
  schoolYearId?: string;
} = {}) {
  const query = buildSearchParams({ schoolYearId: options.schoolYearId });
  const response = await apiRequest<AttendanceEventDuplicateGroup[]>(
    `/api/attendance/events/duplicates${query}`,
  );
  return response.data ?? [];
}

export async function getAttendanceEventMergeImpact(
  targetEventId: string,
  sourceEventIds: string[],
) {
  const response = await apiRequest<AttendanceEventMergeImpact>(
    "/api/attendance/events/merge-impact",
    {
      method: "POST",
      body: JSON.stringify({ targetEventId, sourceEventIds }),
    },
  );
  return response.data;
}

export async function mergeAttendanceEvents(input: {
  targetEventId: string;
  sourceEventIds: string[];
  targetName?: string;
  targetEventStartAt?: string;
  targetEventEndAt?: string;
}) {
  const response = await apiRequest<AttendanceEventMergeResult>(
    "/api/attendance/events/merge",
    { method: "POST", body: JSON.stringify(input) },
  );
  notifyCalculationStatusUpdated();
  return response.data;
}

export async function saveAttendanceEvent(input: AttendanceEventInput) {
  const response = await apiRequest<AttendanceEvent>("/api/attendance/events", {
    method: "POST",
    body: JSON.stringify(input),
  });

  notifyCalculationStatusUpdated();
  return response.data;
}

export async function updateAttendanceEvent(
  id: string,
  input: AttendanceEventInput,
) {
  const response = await apiRequest<AttendanceEvent>(
    `/api/attendance/events/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );

  notifyCalculationStatusUpdated();
  return response.data;
}

export async function deleteAttendanceEvent(id: string) {
  const response = await apiRequest<AttendanceEvent>(
    `/api/attendance/events/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
    },
  );

  notifyCalculationStatusUpdated();
  return response.data;
}

export async function getAttendanceDashboardOverview(options: {
  schoolYearId?: string;
  signal?: AbortSignal;
} = {}) {
  const query = buildSearchParams({
    schoolYearId: options.schoolYearId,
  });
  const response = await apiRequest<AttendanceDashboardOverview>(
    `/api/attendance/dashboard-overview${query}`,
    { signal: options.signal },
    { maxRetries: 1, maxRetryDelayMs: 3000 },
  );

  const data = response.data;

  return {
    attendanceRecordCount: data?.attendanceRecordCount ?? 0,
    recentAttendanceRecords: data?.recentAttendanceRecords ?? [],
    recentImports: data?.recentImports ?? [],
    attendanceTrend: data?.attendanceTrend ?? [],
    attendanceByCollege: data?.attendanceByCollege ?? [],
    partial: data?.partial ?? false,
    failedSections: data?.failedSections ?? [],
  };
}

export async function listAttendanceRecords(options: ListOptions = {}) {
  const query = buildSearchParams({
    schoolYearId: options.schoolYearId,
    limit: options.limit ?? 100,
    offset: options.offset ?? 0,
    studentId: options.studentId,
    eventId: options.eventId,
    importIds: options.importIds?.join(","),
    college: options.college,
    zeroAttendanceOnly: options.zeroAttendanceOnly ? "true" : undefined,
  });

  const response = await apiRequest<AttendanceRecord[]>(
    `/api/attendance${query}`,
    { signal: options.signal },
  );
  const rows = response.data ?? [];

  const targetImportIds = new Set(options.importIds?.filter(Boolean) ?? []);

  if (!options.studentId && !options.college && !targetImportIds.size)
    return rows;

  const targetStudentId = options.studentId
    ? normalizeStudentId(options.studentId)
    : "";
  const targetCollege = options.college
    ? String(options.college).trim().toLowerCase()
    : "";

  return rows.filter((row) => {
    const matchesStudent =
      !targetStudentId ||
      normalizeStudentId(row.student_id) === targetStudentId;
    const matchesCollege =
      !targetCollege ||
      String(row.college ?? "")
        .trim()
        .toLowerCase() === targetCollege;
    const matchesImport =
      !targetImportIds.size ||
      (row.import_id ? targetImportIds.has(row.import_id) : false);

    return matchesStudent && matchesCollege && matchesImport;
  });
}

type ListAllAttendanceRecordsOptions = Omit<ListOptions, "limit" | "offset"> & {
  pageSize?: number;
  maxPages?: number;
};

export async function listAllAttendanceRecords(
  options: ListAllAttendanceRecordsOptions = {},
) {
  const pageSize = Math.min(ATTENDANCE_API_MAX_PAGE_SIZE, Math.max(1, Math.floor(options.pageSize ?? ATTENDANCE_API_MAX_PAGE_SIZE)));
  const maxPages = options.maxPages ?? 100;
  const records: AttendanceRecord[] = [];

  for (let page = 0; page < maxPages; page += 1) {
    const pageRows = await listAttendanceRecords({
      ...options,
      limit: pageSize,
      offset: page * pageSize,
    });

    records.push(...pageRows);

    if (pageRows.length < pageSize) break;
  }

  return records;
}

export async function getStudentAttendanceRecords(studentId: string) {
  return listAllAttendanceRecords({
    studentId,
  });
}

export async function listAttendanceFinalResults(options: ListOptions = {}) {
  const query = buildSearchParams({
    schoolYearId: options.schoolYearId,
    limit: options.limit ?? 100,
    offset: options.offset ?? 0,
    studentId: options.studentId,
    studentName: options.studentName,
    studentCollege: options.studentCollege,
    studentProgram: options.studentProgram,
    studentYearLevel: options.studentYearLevel,
    college: options.college,
    includeMissedEvents: options.includeMissedEvents ? "true" : undefined,
    includeEventDetails: options.includeEventDetails ? "true" : undefined,
    eventDetailsCursor: options.eventDetailsCursor,
    eventDetailsPageSize: options.eventDetailsPageSize,
    consolidatedOnly: options.consolidatedOnly ? "true" : undefined,
  });

  const response = await apiRequest<AttendanceFinalResultRecord[]>(
    `/api/attendance/final-results${query}`,
    { signal: options.signal },
  );
  return response.data ?? [];
}

type ListAllAttendanceFinalResultsOptions = Omit<
  ListOptions,
  "limit" | "offset"
> & {
  pageSize?: number;
  onPage?: (input: {
    rows: AttendanceFinalResultRecord[];
    pageRows: AttendanceFinalResultRecord[];
    page: number;
    hasMore: boolean;
  }) => void | Promise<void>;
};

export async function listAllAttendanceFinalResults(
  options: ListAllAttendanceFinalResultsOptions = {},
) {
  const pageSize = Math.min(ATTENDANCE_API_MAX_PAGE_SIZE, Math.max(1, Math.floor(options.pageSize ?? ATTENDANCE_API_MAX_PAGE_SIZE)));
  const results: AttendanceFinalResultRecord[] = [];
  let offset = 0;
  let page = 0;

  while (true) {
    const pageRows = await listAttendanceFinalResults({
      ...options,
      limit: pageSize,
      offset,
    });

    results.push(...pageRows);
    page += 1;
    await options.onPage?.({ rows: [...results], pageRows, page, hasMore: pageRows.length === pageSize });

    if (pageRows.length < pageSize) break;
    offset += pageSize;
  }

  return results;
}

export async function refreshAttendanceFinalResults(
  options: {
    schoolYearId?: string;
    importId?: string;
  } = {},
) {
  const response = await apiRequest<AttendanceFinalResultRecord[]>(
    "/api/attendance/final-results/refresh",
    {
      method: "POST",
      body: JSON.stringify(options),
    },
  );

  return response.data ?? [];
}

export type StudentEventAttendanceProgress = {
  stage:
    | "validating"
    | "waiting_for_lock"
    | "checking_student"
    | "checking_event"
    | "saving_override"
    | "refreshing_final_results"
    | "refreshing_calculations"
    | "refreshing_penalties"
    | "committing"
    | "completed";
  percent: number;
  message: string;
};

export type StudentEventAttendanceChange = {
  eventId: string;
  attended: boolean;
};

export async function updateStudentEventAttendancesWithProgress(
  finalResultId: string,
  changes: StudentEventAttendanceChange[],
  onProgress: (progress: StudentEventAttendanceProgress) => void,
  signal?: AbortSignal,
) {
  const body = JSON.stringify({ changes });
  const response = await fetch(
    `${getApiBaseUrl()}/api/attendance/final-results/${encodeURIComponent(finalResultId)}/events/batch/progress`,
    {
      method: "PATCH",
      headers: getApiRequestHeaders({ body }),
      credentials: "include",
      body,
      signal,
    },
  );
  checkUnauthorized(response);

  if (!response.ok) {
    const contentType = response.headers.get("content-type") ?? "";
    const payload = contentType.includes("application/json")
      ? await response.json()
      : null;
    throw responseError(response,payload);
  }

  const payload = await readProgressStream<
    StudentEventAttendanceProgress,
    {
      studentId: string;
      totalCount: number;
      updatedCount: number;
      requiresTableRefresh?: boolean;
      changes: Array<StudentEventAttendanceChange & { eventName: string; updated: boolean }>;
    }
  >(response, onProgress, {
    errorFallback: "Unable to update selected event attendance.",
    missingSuccessMessage: "Bulk attendance update finished without confirmation.",
  });
  if (!payload.data) throw new Error("Updated event attendance details are missing.");
  notifyCalculationStatusUpdated();
  return payload.data;
}

export async function updateStudentEventAttendanceWithProgress(
  finalResultId: string,
  eventId: string,
  attended: boolean,
  onProgress: (progress: StudentEventAttendanceProgress) => void,
) {
  const body = JSON.stringify({ attended });
  const response = await fetch(
    `${getApiBaseUrl()}/api/attendance/final-results/${encodeURIComponent(finalResultId)}/events/${encodeURIComponent(eventId)}/progress`,
    {
      method: "PATCH",
      headers: getApiRequestHeaders({ body }),
      credentials: "include",
      body,
    },
  );
  checkUnauthorized(response);

  if (!response.ok) {
    const contentType = response.headers.get("content-type") ?? "";
    const payload = contentType.includes("application/json")
      ? await response.json()
      : null;
    throw new Error(payload?.message || `Request failed with status ${response.status}.`);
  }

  const payload = await readProgressStream<
    StudentEventAttendanceProgress,
    { studentId: string; eventId: string; eventName: string; attended: boolean; updated: boolean }
  >(response, onProgress, {
    errorFallback: "Unable to update event attendance.",
    missingSuccessMessage: "Attendance update finished without confirmation.",
  });
  if (!payload.data) throw new Error("Updated event attendance details are missing.");
  notifyCalculationStatusUpdated();
  return payload.data;
}

export async function updateStudentEventAttendance(
  finalResultId: string,
  eventId: string,
  attended: boolean,
) {
  const response = await apiRequest<{
    studentId: string;
    eventId: string;
    eventName: string;
    attended: boolean;
    updated: boolean;
  }>(
    `/api/attendance/final-results/${encodeURIComponent(finalResultId)}/events/${encodeURIComponent(eventId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ attended }),
    },
  );
  if (!response.data) throw new Error("Updated event attendance details are missing.");
  notifyCalculationStatusUpdated();
  return response.data;
}

export type AttendanceFinalResultProfileProgress = {
  percent: number;
  message: string;
};

export async function updateAttendanceFinalResultProfile(
  id: string,
  input: AttendanceFinalResultProfileUpdateInput,
  onProgress?: (progress: AttendanceFinalResultProfileProgress) => void,
) {
  if (onProgress) {
    const body = JSON.stringify(input);
    const response = await fetch(`${getApiBaseUrl()}/api/attendance/final-results/${encodeURIComponent(id)}/profile/progress`, {
      method: "PATCH",
      headers: getApiRequestHeaders({ body }),
      credentials: "include",
      body,
    });
    checkUnauthorized(response);
    if (!response.ok) {
      const contentType = response.headers.get("content-type") ?? "";
      const payload = contentType.includes("application/json") ? await response.json() : null;
      const message = payload?.message || `Request failed with status ${response.status}.`;
      const requestId = payload?.requestId || response.headers.get("X-Request-ID");
      throw new Error(requestId ? `${message} (Request ID: ${requestId})` : message);
    }
    const payload = await readProgressStream<AttendanceFinalResultProfileProgress, AttendanceFinalResultProfileUpdateResult>(response, onProgress, {
      errorFallback: "Unable to save student details.",
      missingSuccessMessage: "Connection closed before the save was confirmed. Check the student details before retrying.",
    });
    if (!payload.data) throw new Error("Updated student attendance details are missing.");
    notifyCalculationStatusUpdated();
    return payload.data;
  }
  const response = await apiRequest<AttendanceFinalResultProfileUpdateResult>(
    `/api/attendance/final-results/${encodeURIComponent(id)}/profile`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );

  if (!response.data) {
    throw new Error("Updated student attendance details are missing.");
  }

  notifyCalculationStatusUpdated();
  return response.data;
}

export async function getCalculationStatus(options: {
  schoolYearId?: string;
  importIds?: string[];
  sourceTypes?: CalculationSourceType[];
  includeOutsideSelection?: boolean;
  signal?: AbortSignal;
} = {}) {
  const response = await apiRequest<CalculationStatusRecord>(
    "/api/attendance/calculation-results/status",
    {
      method: "POST",
      body: JSON.stringify({
        schoolYearId: options.schoolYearId,
        importIds: options.importIds ?? [],
        sourceTypes: options.sourceTypes ?? [],
        includeOutsideSelection: options.includeOutsideSelection,
      }),
      signal: options.signal,
    },
  );

  if (!response.data) {
    throw new Error("Calculation status response is missing data.");
  }

  return response.data;
}

export async function getCalculationPendingSummary(options: {
  schoolYearId?: string;
  signal?: AbortSignal;
} = {}) {
  const query = buildSearchParams({ schoolYearId: options.schoolYearId });
  const response = await apiRequest<CalculationPendingSummaryRecord>(
    `/api/attendance/calculation-results/pending-summary${query}`,
    { signal: options.signal },
    { maxRetries: 0 },
  );

  if (!response.data) {
    throw new Error("Calculation pending summary response is missing data.");
  }

  return response.data;
}

export async function listCalculationResults(options: ListOptions = {}) {
  const query = buildSearchParams({
    schoolYearId: options.schoolYearId,
    importIds: options.importIds?.join(","),
    sourceTypes: options.sourceTypes?.join(","),
    limit: options.limit ?? 100,
    offset: options.offset ?? 0,
    studentId: options.studentId,
    college: options.college,
  });

  const response = await apiRequest<CalculationResultRecord[]>(
    `/api/attendance/calculation-results${query}`,
    { signal: options.signal },
  );
  return response.data ?? [];
}

export async function previewCalculationResults(
  options: {
    schoolYearId?: string;
    importIds?: string[];
    sourceTypes?: CalculationSourceType[];
    signal?: AbortSignal;
  } = {},
) {
  const { signal, ...payload } = options;
  const response = await apiRequest<CalculationResultRecord[]>(
    "/api/attendance/calculation-results/preview",
    {
      method: "POST",
      body: JSON.stringify(payload),
      signal,
    },
  );

  return response.data ?? [];
}

export async function refreshCalculationResults(
  options: {
    schoolYearId?: string;
    importIds?: string[];
    sourceTypes?: CalculationSourceType[];
    signal?: AbortSignal;
  } = {},
) {
  const { signal, ...payload } = options;
  const response = await apiRequest<CalculationResultRecord[]>(
    "/api/attendance/calculation-results/refresh",
    {
      method: "POST",
      body: JSON.stringify(payload),
      signal,
    },
  );

  notifyCalculationStatusUpdated();
  return response.data ?? [];
}

export async function repairCalculationResultsConsistency(options: {
  schoolYearId: string;
  importIds: string[];
  sourceTypes: CalculationSourceType[];
}) {
  const response = await apiRequest<{
    repaired: boolean;
    repairedGroups: Array<{
      schoolYearId: string;
      collegeKey: string;
      college: string | null;
      yearLevelKey: string;
      expectedEvents: number;
      observedValues: number[];
      studentCount: number;
    }>;
    remainingViolations: Array<{
      college: string | null;
      college_key: string;
      year_level_key: string | null;
      expected_event_values: number[];
    }>;
  }>("/api/attendance/calculation-results/repair-consistency", {
    method: "POST",
    body: JSON.stringify(options),
  });
  if (!response.data) {
    throw new Error("Attendance consistency repair response is missing data.");
  }
  notifyCalculationStatusUpdated();
  return response.data;
}

export async function deleteCalculationResultsByIds(
  calculationResultIds: string[],
) {
  const response = await apiRequest<
    DeletedAttendanceRecordsResult<CalculationResultRecord>
  >("/api/attendance/calculation-results", {
    method: "DELETE",
    body: JSON.stringify({ ids: calculationResultIds }),
  });

  notifyCalculationStatusUpdated();
  return response.data ?? { deletedCount: 0, deletedRecords: [] };
}

export async function deleteCalculationResultsBySchoolYear(
  schoolYearId: string,
) {
  const response = await apiRequest<
    DeletedAttendanceRecordsResult<CalculationResultRecord>
  >("/api/attendance/calculation-results", {
    method: "DELETE",
    body: JSON.stringify({ schoolYearId }),
  });

  notifyCalculationStatusUpdated();
  return response.data ?? { deletedCount: 0, deletedRecords: [] };
}

export async function listManualAttendanceRecords(options: ListOptions = {}) {
  const query = buildSearchParams({
    schoolYearId: options.schoolYearId,
    limit: options.limit ?? 100,
    offset: options.offset ?? 0,
    studentId: options.studentId,
    eventId: options.eventId,
    college: options.college,
  });

  const response = await apiRequest<ManualAttendanceRecord[]>(
    `/api/attendance/manual-records${query}`,
    { signal: options.signal },
  );
  return response.data ?? [];
}

export async function listAllManualAttendanceRecords(
  options: Omit<ListOptions, "limit" | "offset"> & {
    pageSize?: number;
    maxPages?: number;
    onPage?: (input: {
      rows: ManualAttendanceRecord[];
      pageRows: ManualAttendanceRecord[];
      page: number;
      hasMore: boolean;
    }) => void | Promise<void>;
  } = {},
) {
  const pageSize = Math.min(ATTENDANCE_API_MAX_PAGE_SIZE, Math.max(1, Math.floor(options.pageSize ?? ATTENDANCE_API_MAX_PAGE_SIZE)));
  const maxPages = options.maxPages ?? 100;
  const rows: ManualAttendanceRecord[] = [];

  for (let page = 0; page < maxPages; page += 1) {
    const pageRows = await listManualAttendanceRecords({
      ...options,
      limit: pageSize,
      offset: page * pageSize,
    });

    rows.push(...pageRows);
    await options.onPage?.({ rows: [...rows], pageRows, page: page + 1, hasMore: pageRows.length === pageSize });

    if (pageRows.length < pageSize) break;
  }

  return rows;
}

export async function listAttendanceImports(
  options: Pick<
    ListOptions,
    "schoolYearId" | "limit" | "offset" | "includeDeleted" | "signal"
  > = {},
) {
  const query = buildSearchParams({
    schoolYearId: options.schoolYearId,
    includeDeleted: options.includeDeleted ? "true" : undefined,
    limit: options.limit ?? 50,
    offset: options.offset ?? 0,
  });

  const response = await apiRequest<AttendanceImportRecord[]>(
    `/api/attendance/imports${query}`,
    { signal: options.signal },
  );
  return response.data ?? [];
}

export async function getAttendanceImport(importId: string) {
  const response = await apiRequest<{
    import: AttendanceImportRecord;
    records: AttendanceRecord[];
  }>(`/api/attendance/imports/${encodeURIComponent(importId)}`);

  return response.data ?? null;
}

export async function deleteAttendanceImport(importId: string) {
  const response = await apiRequest<AttendanceImportRecord>(
    `/api/attendance/imports/${encodeURIComponent(importId)}`,
    {
      method: "DELETE",
    },
  );

  notifyCalculationStatusUpdated();
  return response.data;
}

export async function deleteAttendanceImportsByIds(importIds: string[]) {
  const response = await apiRequest<DeletedAttendanceImportsResult>(
    "/api/attendance/imports",
    {
      method: "DELETE",
      body: JSON.stringify({ ids: importIds }),
    },
  );

  notifyCalculationStatusUpdated();
  return response.data ?? { deletedCount: 0, deletedImports: [] };
}

export async function deleteAllAttendanceImports(schoolYearId: string) {
  const response = await apiRequest<DeletedAttendanceImportsResult>(
    "/api/attendance/imports",
    {
      method: "DELETE",
      body: JSON.stringify({ schoolYearId }),
    },
  );

  notifyCalculationStatusUpdated();
  return response.data ?? { deletedCount: 0, deletedImports: [] };
}


export async function getAttendanceImportDeleteImpact(importId: string) {
  const response = await apiRequest<AttendanceImportDeleteImpact>(
    `/api/attendance/imports/${encodeURIComponent(importId)}/delete-impact`,
  );
  return response.data ?? null;
}

export async function restoreAttendanceImport(importId: string) {
  const response = await apiRequest<RestoredAttendanceImportResult>(
    `/api/attendance/imports/${encodeURIComponent(importId)}/restore`,
    { method: "POST" },
  );
  notifyCalculationStatusUpdated();
  return response.data ?? null;
}

export async function purgeAttendanceImport(importId: string) {
  const response = await apiRequest<AttendanceImportRecord>(
    `/api/attendance/imports/${encodeURIComponent(importId)}/purge`,
    { method: "DELETE" },
  );
  notifyCalculationStatusUpdated();
  return response.data;
}

export async function deleteAttendanceFinalResultsByIds(
  finalResultIds: string[],
) {
  const response = await apiRequest<
    DeletedAttendanceRecordsResult<AttendanceFinalResultRecord>
  >("/api/attendance/final-results", {
    method: "DELETE",
    body: JSON.stringify({ ids: finalResultIds }),
  });

  return response.data ?? { deletedCount: 0, deletedRecords: [] };
}

export async function deleteAttendanceFinalResultsBySchoolYear(
  schoolYearId: string,
) {
  const response = await apiRequest<
    DeletedAttendanceRecordsResult<AttendanceFinalResultRecord>
  >("/api/attendance/final-results", {
    method: "DELETE",
    body: JSON.stringify({ schoolYearId }),
  });

  return response.data ?? { deletedCount: 0, deletedRecords: [] };
}

export async function deleteManualAttendanceRecordsByIds(
  manualRecordIds: string[],
) {
  const response = await apiRequest<
    DeletedAttendanceRecordsResult<ManualAttendanceRecord>
  >("/api/attendance/manual-records", {
    method: "DELETE",
    body: JSON.stringify({ ids: manualRecordIds }),
  });

  notifyCalculationStatusUpdated();
  return response.data ?? { deletedCount: 0, deletedRecords: [] };
}

export async function deleteManualAttendanceRecordsBySchoolYear(
  schoolYearId: string,
) {
  const response = await apiRequest<
    DeletedAttendanceRecordsResult<ManualAttendanceRecord>
  >("/api/attendance/manual-records", {
    method: "DELETE",
    body: JSON.stringify({ schoolYearId }),
  });

  notifyCalculationStatusUpdated();
  return response.data ?? { deletedCount: 0, deletedRecords: [] };
}

export async function previewAttendanceFile(files: File[], college?: string, schoolYearId?: string) {
  const body = new FormData();
  files.forEach((file) => body.append("files", file));
  if (college) body.set("college", college);
  if (schoolYearId) body.set("schoolYearId", schoolYearId);

  const response = await apiRequest<AttendancePreviewResult[]>(
    "/api/attendance/import/preview",
    {
      method: "POST",
      body,
    },
  );

  return response.data ?? [];
}

export async function saveAttendanceFile(
  files: File[],
  options: AttendanceImportSaveOptions = {},
) {
  const { onProgress, signal, ...saveOptions } = options;
  const body = new FormData();
  files.forEach((file) => body.append("files", file));
  appendSaveOptions(body, saveOptions);

  const response = onProgress
    ? await apiProgressRequest<AttendanceBatchSaveResult>(
        "/api/attendance/import/save/progress",
        {
          method: "POST",
          body,
          signal,
        },
        onProgress,
      )
    : await apiRequest<AttendanceBatchSaveResult>(
        "/api/attendance/import/save",
        {
          method: "POST",
          body,
          signal,
        },
      );

  notifyCalculationStatusUpdated();
  return response.data;
}

export async function saveAttendanceRows(input: AttendanceRowsSaveInput) {
  const { onProgress, signal, ...payload } = input;

  const response = onProgress
    ? await apiProgressRequest<SavedAttendanceImportResult>(
        "/api/attendance/import/save/progress",
        {
          method: "POST",
          body: JSON.stringify(payload),
          signal,
        },
        onProgress,
      )
    : await apiRequest<SavedAttendanceImportResult>(
        "/api/attendance/import/save",
        {
          method: "POST",
          body: JSON.stringify(payload),
          signal,
        },
      );

  notifyCalculationStatusUpdated();
  return response.data;
}

export async function saveManualAttendanceRecord(input: ManualAttendanceInput) {
  const response = await apiRequest<ManualAttendanceSaveResult>(
    "/api/attendance/manual",
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );

  notifyCalculationStatusUpdated();
  return response.data;
}

export type ManualAttendanceProgress = { stage: string; percent: number; message: string };
export async function saveManualAttendanceRecords(input: ManualAttendanceInput & { eventIds: string[] }, onProgress?: (progress: ManualAttendanceProgress) => void) {
  const response = await fetch(`${getApiBaseUrl()}/api/attendance/manual/batch/progress`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Penalyze-Request": "1" },
    credentials: "include", body: JSON.stringify(input),
  });
  checkUnauthorized(response);
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw Object.assign(new Error(body?.message || `Request failed with status ${response.status}.`), { code: body?.code });
  }
  const result = await readProgressStream<ManualAttendanceProgress, ManualAttendanceSaveResult[]>(response, onProgress, {
    errorFallback: "Unable to save manual attendance.", missingSuccessMessage: "Manual attendance finished without a saved result.",
  });
  if (!result.data) throw new Error("Manual attendance finished without a saved result.");
  notifyCalculationStatusUpdated();
  return result.data;
}

export async function updateAttendanceRecord(
  id: string,
  input: ManualAttendanceInput,
) {
  const response = await apiRequest<ManualAttendanceSaveResult>(
    `/api/attendance/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );

  notifyCalculationStatusUpdated();
  return response.data;
}

export async function updateAttendanceRecords(
  recordIds: string[],
  input: ManualAttendanceInput,
) {
  const uniqueRecordIds = Array.from(new Set(recordIds.filter(Boolean)));
  const response = await apiRequest<ManualAttendanceBulkSaveResult>(
    "/api/attendance/bulk",
    {
      method: "PATCH",
      body: JSON.stringify({
        ...input,
        recordIds: uniqueRecordIds,
      }),
    },
  );

  notifyCalculationStatusUpdated();
  return response.data;
}

export async function deleteAttendanceRecord(id: string) {
  const response = await apiRequest<AttendanceRecord>(
    `/api/attendance/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
    },
  );

  notifyCalculationStatusUpdated();
  return response.data;
}

export async function listAttendanceColleges() {
  const response = await apiRequest<AttendanceCollege[]>("/api/attendance/colleges");
  return response.data ?? [];
}

export async function listEventCollegeChecker(schoolYearId: string, eventId?: string) {
  const query = buildSearchParams({ schoolYearId, eventId });
  const response = await apiRequest<EventCollegeCheckerRow[]>(
    `/api/attendance/event-college-checker${query}`,
  );
  return response.data ?? [];
}

export async function listEventCollegeExemptions(options: {
  schoolYearId?: string;
  eventId?: string;
  college?: string;
} = {}) {
  const params = new URLSearchParams();
  if (options.schoolYearId) params.set("schoolYearId", options.schoolYearId);
  if (options.eventId) params.set("eventId", options.eventId);
  if (options.college) params.set("college", options.college);
  const query = params.toString();
  const response = await apiRequest<EventCollegeExemption[]>(
    `/api/attendance/event-exemptions${query ? `?${query}` : ""}`,
  );
  return response.data ?? [];
}

export async function getEventCollegeExemptionImpact(input: {
  college: string;
  eventIds: string[];
  schoolYearId: string;
}) {
  const response = await apiRequest<EventExemptionImpact[]>(
    "/api/attendance/event-exemptions/impact",
    { method: "POST", body: JSON.stringify(input) },
  );
  return response.data ?? [];
}

export async function createEventCollegeExemptions(input: {
  college?: string;
  colleges?: string[];
  eventIds: string[];
  reason?: string;
  schoolYearId: string;
}) {
  const response = await apiRequest<EventCollegeExemption[]>(
    "/api/attendance/event-exemptions",
    { method: "POST", body: JSON.stringify(input) },
  );
  notifyCalculationStatusUpdated();
  return response.data ?? [];
}

export async function createEventCollegeExemptionsWithProgress(
  input: {
    college?: string;
    colleges?: string[];
    eventIds: string[];
    reason?: string;
    schoolYearId: string;
  },
  onProgress?: (progress: SaveEventExemptionsProgress) => void,
) {
  const response = await fetch(
    `${getApiBaseUrl()}/api/attendance/event-exemptions/progress`,
    {
      method: "POST",
      headers: getApiRequestHeaders({
        body: JSON.stringify(input),
      }),
      credentials: "include",
      body: JSON.stringify(input),
    },
  );
  checkUnauthorized(response);

  if (!response.ok) {
    const contentType = response.headers.get("content-type") ?? "";
    const payload = contentType.includes("application/json")
      ? await response.json()
      : null;
    throw new Error(
      payload?.message || `Request failed with status ${response.status}.`,
    );
  }

  const payload = await readProgressStream<
    SaveEventExemptionsProgress,
    EventCollegeExemption[]
  >(response, onProgress, {
    errorFallback: "Unable to save college exemptions.",
    missingSuccessMessage: "College exemption save finished without a result.",
  });
  notifyCalculationStatusUpdated();
  return payload.data ?? [];
}

export async function deleteEventCollegeExemptionsBulk(input: {
  college: string;
  eventIds: string[];
  schoolYearId: string;
}) {
  const response = await apiRequest<Array<Omit<EventCollegeExemption, "event_name">>>(
    "/api/attendance/event-exemptions/bulk-delete",
    { method: "POST", body: JSON.stringify(input) },
  );
  notifyCalculationStatusUpdated();
  return response.data ?? [];
}

export async function deleteEventCollegeExemption(id: string) {
  const response = await apiRequest<EventCollegeExemption>(
    `/api/attendance/event-exemptions/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
  notifyCalculationStatusUpdated();
  return response.data ?? null;
}


export async function listEventYearLevelExemptions(options: {
  schoolYearId?: string;
  eventId?: string;
  yearLevel?: string;
  college?: string;
} = {}) {
  const params = new URLSearchParams();
  if (options.schoolYearId) params.set("schoolYearId", options.schoolYearId);
  if (options.eventId) params.set("eventId", options.eventId);
  if (options.yearLevel) params.set("yearLevel", options.yearLevel);
  if (options.college) params.set("college", options.college);
  const query = params.toString();
  const response = await apiRequest<EventYearLevelExemption[]>(
    `/api/attendance/event-year-level-exemptions${query ? `?${query}` : ""}`,
  );
  return response.data ?? [];
}

export async function getEventYearLevelExemptionImpact(input: {
  yearLevel: string;
  college?: string;
  eventIds: string[];
  schoolYearId: string;
}) {
  const response = await apiRequest<EventExemptionImpact[]>(
    "/api/attendance/event-year-level-exemptions/impact",
    { method: "POST", body: JSON.stringify(input) },
  );
  return response.data ?? [];
}

export async function createEventYearLevelExemptions(input: {
  yearLevels: string[];
  college?: string;
  eventIds: string[];
  reason?: string;
  schoolYearId: string;
}) {
  const response = await apiRequest<EventYearLevelExemption[]>(
    "/api/attendance/event-year-level-exemptions",
    { method: "POST", body: JSON.stringify(input) },
  );
  notifyCalculationStatusUpdated();
  return response.data ?? [];
}

export async function createEventYearLevelExemptionsWithProgress(
  input: {
    yearLevels: string[];
    college?: string;
    eventIds: string[];
    reason?: string;
    schoolYearId: string;
  },
  onProgress?: (progress: SaveEventExemptionsProgress) => void,
) {
  const response = await fetch(
    `${getApiBaseUrl()}/api/attendance/event-year-level-exemptions/progress`,
    {
      method: "POST",
      headers: getApiRequestHeaders({
        body: JSON.stringify(input),
      }),
      credentials: "include",
      body: JSON.stringify(input),
    },
  );
  checkUnauthorized(response);

  if (!response.ok) {
    const contentType = response.headers.get("content-type") ?? "";
    const payload = contentType.includes("application/json")
      ? await response.json()
      : null;
    throw new Error(
      payload?.message || `Request failed with status ${response.status}.`,
    );
  }

  const payload = await readProgressStream<
    SaveEventExemptionsProgress,
    EventYearLevelExemption[]
  >(response, onProgress, {
    errorFallback: "Unable to save year level exemptions.",
    missingSuccessMessage: "Year level exemption save finished without a result.",
  });
  notifyCalculationStatusUpdated();
  return payload.data ?? [];
}

export async function deleteEventYearLevelExemptionsBulk(input: {
  yearLevels: string[];
  college?: string;
  eventIds: string[];
  schoolYearId: string;
}) {
  const response = await apiRequest<Array<Omit<EventYearLevelExemption, "event_name">>>(
    "/api/attendance/event-year-level-exemptions/bulk-delete",
    { method: "POST", body: JSON.stringify(input) },
  );
  notifyCalculationStatusUpdated();
  return response.data ?? [];
}

export async function deleteEventYearLevelExemption(id: string) {
  const response = await apiRequest<EventYearLevelExemption>(
    `/api/attendance/event-year-level-exemptions/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
  notifyCalculationStatusUpdated();
  return response.data ?? null;
}

export async function removeSelectedEventExemptions(
  input: {
    schoolYearId: string;
    collegeExemptionIds: string[];
    yearLevelExemptionIds: string[];
  },
  onProgress?: (progress: RemoveSelectedEventExemptionsProgress) => void,
) {
  const response = await fetch(
    `${getApiBaseUrl()}/api/attendance/event-exemptions/remove-selected/progress`,
    {
      method: "POST",
      headers: getApiRequestHeaders({
        body: JSON.stringify(input),
      }),
      credentials: "include",
      body: JSON.stringify(input),
    },
  );
  checkUnauthorized(response);

  if (!response.ok) {
    const contentType = response.headers.get("content-type") ?? "";
    const payload = contentType.includes("application/json")
      ? await response.json()
      : null;
    throw new Error(
      payload?.message || `Request failed with status ${response.status}.`,
    );
  }

  const payload = await readProgressStream<
    RemoveSelectedEventExemptionsProgress,
    RemoveSelectedEventExemptionsResult
  >(response, onProgress, {
    errorFallback: "Unable to remove selected exemptions.",
    missingSuccessMessage: "Exemption removal finished without a result.",
  });
  notifyCalculationStatusUpdated();
  return payload.data ?? {
    removedCollegeExemptions: [],
    removedYearLevelExemptions: [],
  };
}
