import { fetchWithRetry, responseError } from "./http";
import { getApiBaseUrl, checkUnauthorized } from "./auth";
import { readProgressStream } from "./progressStream";
import type { SchoolSemester, SchoolYearRecord } from "./schoolYears";
import type {
  AttendanceRecord,
  ManualAttendanceRecord,
  AttendanceFinalResultRecord,
  AttendanceEvent,
} from "./attendance";
import type { FineRecord, PenaltyRecord, PenaltyResultRecord } from "./fines";

export const ATTENDANCE_REQUESTS_UPDATED_EVENT = "attendance-requests-updated";
const STATUS_RECEIPTS_PREFIX = "penalyze:attendance:receipts:";

function receiptStorageKey(studentId: string) {
  return `${STATUS_RECEIPTS_PREFIX}${studentId.trim().toLowerCase()}`;
}

function readStatusReceipts(studentId: string): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(receiptStorageKey(studentId)) || "[]");
    return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string" && item.length <= 1024).slice(-20) : [];
  } catch { return []; }
}

export function rememberStatusReceipt(studentId: string, code: string) {
  if (!code || code.length > 1024) return;
  try {
    const receipts = [...new Set([...readStatusReceipts(studentId), code])].slice(-20);
    localStorage.setItem(receiptStorageKey(studentId), JSON.stringify(receipts));
  } catch { /* Private mode or disabled storage: users may supply the code manually. */ }
}


function notifyAttendanceRequestsUpdated() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(ATTENDANCE_REQUESTS_UPDATED_EVENT));
  }
}

export type PublicStudentLookup = {
  student_id: string;
  course: string | null;
  year_level: string | null;
  college: string | null;
  status: "pending" | "approved" | "rejected" | null;
};

export async function lookupPublicStudentById(studentId: string): Promise<PublicStudentLookup | null> {
  const response = await apiRequest<PublicStudentLookup | null>(
    "/api/attendance/requests/student-lookup",
    { method: "POST", body: JSON.stringify({ studentId: studentId.trim() }) },
  );
  return response.data ?? null;
}

export type PublicStudentRecords = {
  masterlist?: { active: boolean; schoolYearId: string | null; onMasterlist: boolean };
  resolvedCollege?: string;
  profile: PublicStudentLookup | null;
  attendance: AttendanceRecord[];
  manualAttendance: ManualAttendanceRecord[];
  finalResults: AttendanceFinalResultRecord[];
  fines: FineRecord[];
  penaltyResults: PenaltyResultRecord[];
  penalties: PenaltyRecord[];
  schoolYears: SchoolYearRecord[];
  attendanceEvents: AttendanceEvent[];
  collegeEventRecords: AttendanceRecord[];
};

export type PublicStudentRecordsProgress = {
  percent: number;
  message: string;
  detail: string;
};
type PublicRecordsProgressListener = (progress: PublicStudentRecordsProgress) => void;
type PublicRecordsRequest = {
  promise: Promise<PublicStudentRecords | null>;
  listeners: Set<PublicRecordsProgressListener>;
  latest?: PublicStudentRecordsProgress;
};

const inFlightPublicStudentRecords = new Map<string, PublicRecordsRequest>();

export function getPublicStudentRecords(
  studentId: string,
  onProgress?: PublicRecordsProgressListener,
): Promise<PublicStudentRecords | null> {
  const cleanStudentId = studentId.trim();
  const key = cleanStudentId.toLowerCase();
  const existing = inFlightPublicStudentRecords.get(key);
  if (existing) {
    if (onProgress) {
      existing.listeners.add(onProgress);
      if (existing.latest) onProgress(existing.latest);
    }
    return existing.promise;
  }

  const listeners = new Set<PublicRecordsProgressListener>();
  if (onProgress) listeners.add(onProgress);
  let entry: PublicRecordsRequest;
  const promise = (async () => {
    // No client-side deadline: read actual backend progress until it finishes.
    const response = await fetchWithRetry(`${getApiBaseUrl()}/api/public/student-records`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Penalyze-Request": "1" },
      credentials: "include",
      body: JSON.stringify({ studentId: cleanStudentId, progress: true }),
    });
    checkUnauthorized(response);
    const contentType = response.headers.get("content-type") ?? "";
    if (!response.ok) {
      const payload = contentType.includes("application/json") ? await response.json() : null;
      if (response.status === 429) {
        const seconds = Number(response.headers.get("Retry-After"));
        throw new Error(`Too many requests.${seconds > 0 ? ` Please try again in ${Math.ceil(seconds)} second(s).` : " Please try again later."}`);
      }
      throw responseError(response, payload);
    }
    // During a rolling deploy an older API may still return ordinary JSON.
    if (contentType.includes("application/json")) {
      const payload = await response.json() as ApiEnvelope<PublicStudentRecords | null>;
      return payload.data ?? null;
    }
    const payload = await readProgressStream<PublicStudentRecordsProgress, PublicStudentRecords | null>(
      response,
      (progress) => {
        entry.latest = progress;
        for (const listener of listeners) listener(progress);
      },
      { errorFallback: "Unable to load student records.", missingSuccessMessage: "The connection closed before student records finished loading. Please try again." },
    );
    return payload.data ?? null;
  })();
  entry = { promise, listeners };
  inFlightPublicStudentRecords.set(key, entry);
  void promise.finally(() => {
    listeners.clear();
    if (inFlightPublicStudentRecords.get(key) === entry) inFlightPublicStudentRecords.delete(key);
  }).catch(() => undefined);
  return promise;
}

export type AttendanceRequestStatus = "pending" | "approved" | "rejected";
export type AttendanceRequestType = "event_review" | "details_correction" | "zero_attendance";

export type AttendanceEvidenceType = "rep_conversation" | "letter_with_rep_photo";

export type AttendanceRequestEvent = {
  id: string;
  request_id: string;
  event_id: string | null;
  event_name: string;
  evidence_url: string;
  evidence_type: AttendanceEvidenceType | null;
  evidence_photo_url: string | null;
  evidence_datetime_confirmed: boolean;
  created_at: string;
};


// Public lookups expose status, reviewer notes and approved event names, but not evidence.
export type StudentAttendanceRequestStatus = {
  id: string;
  school_year_id: string;
  school_year_name: string;
  semester: SchoolSemester;
  request_type: AttendanceRequestType;
  status: AttendanceRequestStatus;
  review_note: string | null;
  review_note_access: boolean;
  approved_events?: Array<{ event_id: string | null; event_name: string }>;
  reviewed_at: string | null;
  created_at: string;
};

export type AttendanceRequest = {
  id: string;
  school_year_id: string;
  school_year_name: string;
  semester: SchoolSemester;
  request_type: AttendanceRequestType;
  student_id: string;
  name: string;
  year_level: string | null;
  college: string | null;
  program: string | null;
  institution: string | null;
  current_name: string | null;
  current_year_level: string | null;
  current_college: string | null;
  current_program: string | null;
  evidence_url: string | null;
  request_note: string | null;
  status: AttendanceRequestStatus;
  reviewed_by: string | null;
  reviewed_by_name: string | null;
  review_note: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
  events: AttendanceRequestEvent[];
};

type BaseCreateAttendanceRequestInput = {
  schoolYearId: string;
  studentId: string;
  honeypot: string;
  formStartedAt: number;
  name: string;
  yearLevel?: string;
  college?: string;
  program?: string;
  institution?: string;
  note?: string;
};

type AttendanceRequestEventInput = {
  eventId: string;
  eventName?: string;
  evidenceUrl: string;
  evidenceType: AttendanceEvidenceType;
  evidencePhotoUrl?: string;
  evidenceDateTimeConfirmed: true;
};

export type CreateAttendanceRequestInput =
  | (BaseCreateAttendanceRequestInput & {
      requestType: "event_review";
      events: AttendanceRequestEventInput[];
      evidenceUrl?: never;
    })
  | (BaseCreateAttendanceRequestInput & {
      requestType: "details_correction";
      evidenceUrl?: never;
      events?: never;
    })
  | (BaseCreateAttendanceRequestInput & {
      requestType: "zero_attendance";
      evidenceUrl?: never;
      events?: never;
    });

export type ReviewAttendanceRequestInput = {
  status: Exclude<AttendanceRequestStatus, "pending">;
  reviewNote?: string;
};

export type AttendanceRequestReviewProgress = {
  stage:
    | "validating"
    | "resolving_events"
    | "adding_attendance"
    | "waiting_for_lock"
    | "syncing_absences"
    | "updating_records"
    | "refreshing_final_results"
    | "refreshing_penalties"
    | "finalizing";
  percent: number;
  message: string;
  completed?: number;
  total?: number;
};

export type ReviewAttendanceRequestResult = {
  request: AttendanceRequest | null;
  createdAttendanceCount?: number;
  appliedEventCount?: number;
  updatedRowCount?: number;
  removedExemptedEventCount?: number;
  autoClosedByExemption?: boolean;
};

export type ReviewAttendanceRequestGroupInput = {
  studentId: string;
  requestIds: string[];
  status: "approved" | "rejected";
  reviewNote?: string;
};

export type ReviewAttendanceRequestGroupResult = {
  requests?: AttendanceRequest[];
  requestIds?: string[];
  approvedCount: number;
  rejectedCount: number;
  autoClosedCount: number;
  createdAttendanceCount: number;
  appliedEventCount?: number;
  updatedRowCount: number;
  removedExemptedEventCount: number;
};

type ApiEnvelope<T> = {
  message?: string;
  data?: T;
};

async function apiRequest<T>(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  headers.set("X-Penalyze-Request", "1");

  if (!headers.has("Content-Type") && options.body) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetchWithRetry(`${getApiBaseUrl()}${path}`, {
    ...options,
    headers,
    credentials: "include",
  });
  checkUnauthorized(response);
  const contentType = response.headers.get("content-type") ?? "";
  const payload = contentType.includes("application/json")
    ? await response.json()
    : null;

  if (!response.ok) {
    if (response.status === 429) {
      const retrySeconds = Number(response.headers.get("Retry-After"));
      const wait = Number.isFinite(retrySeconds) && retrySeconds > 0
        ? ` Please try again in ${retrySeconds < 60
          ? `${Math.ceil(retrySeconds)} second(s)`
          : `${Math.ceil(retrySeconds / 60)} minute(s)`}.`
        : " Please try again later.";
      throw Object.assign(new Error(`Too many requests.${wait}`), { status: 429, retrySeconds });
    }
    throw responseError(response,payload);
  }

  return payload as ApiEnvelope<T>;
}

export async function createAttendanceRequest(
  input: CreateAttendanceRequestInput,
) {
  const response = await apiRequest<{ id: string; statusToken: string }>(
    "/api/attendance/requests",
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  if (response.data?.statusToken) rememberStatusReceipt(input.studentId, response.data.statusToken);
  notifyAttendanceRequestsUpdated();
  return response.data ?? null;
}

export async function getPendingAttendanceRequestCount(signal?: AbortSignal, schoolYearId?: string) {
  const response = await apiRequest<number | AttendanceRequest[]>(
    `/api/attendance/requests?status=pending&countOnly=true${schoolYearId ? `&schoolYearId=${encodeURIComponent(schoolYearId)}` : ""}`,
    { signal },
  );
  // Older API instances may return the regular list during a rolling deploy.
  if (Array.isArray(response.data)) return response.data.length;
  if (typeof response.data !== "number") {
    throw new Error("Pending attendance request count is missing.");
  }
  return response.data;
}

export async function listAttendanceRequests(options: {
  status?: AttendanceRequestStatus;
  requestType?: AttendanceRequestType;
  schoolYearId?: string;
  studentId?: string;
} = {}) {
  const params = new URLSearchParams();
  if (options.status) params.set("status", options.status);
  if (options.requestType) params.set("requestType", options.requestType);
  if (options.schoolYearId) params.set("schoolYearId", options.schoolYearId);
  if (options.studentId) params.set("studentId", options.studentId);
  const query = params.toString();
  const response = await apiRequest<AttendanceRequest[]>(
    `/api/attendance/requests${query ? `?${query}` : ""}`,
  );
  return response.data ?? [];
}

export async function reviewAttendanceRequest(
  id: string,
  input: ReviewAttendanceRequestInput,
) {
  const response = await apiRequest<ReviewAttendanceRequestResult>(
    `/api/attendance/requests/${encodeURIComponent(id)}/review`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
  notifyAttendanceRequestsUpdated();

  return response.data ?? null;
}

export async function reviewAttendanceRequestWithProgress(
  id: string,
  input: ReviewAttendanceRequestInput,
  onProgress?: (progress: AttendanceRequestReviewProgress) => void,
) {
  const headers = new Headers();
  headers.set("X-Penalyze-Request", "1");
  headers.set("Content-Type", "application/json");

  const response = await fetch(
    `${getApiBaseUrl()}/api/attendance/requests/${encodeURIComponent(id)}/review/progress`,
    {
      method: "PATCH",
      headers,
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
    const message = payload?.message || `Request failed with status ${response.status}.`;
    const requestId = payload?.requestId || response.headers.get("X-Request-ID");
    throw Object.assign(new Error(payload?.code === "MASTERLIST_ACTIVE" || !requestId || message.includes(requestId) ? message : `${message} (Request ID: ${requestId})`), { code: payload?.code, requestId });
  }

  const missingSuccessMessage = "Attendance request review finished without a result.";
  try {
    const payload = await readProgressStream<
      AttendanceRequestReviewProgress,
      ReviewAttendanceRequestResult
    >(response, onProgress, {
      errorFallback: "Unable to review attendance request.",
      missingSuccessMessage,
    });

    notifyAttendanceRequestsUpdated();

    return payload.data ?? null;
  } catch (error) {
    notifyAttendanceRequestsUpdated();

    if (!(error instanceof Error) || (error.message !== missingSuccessMessage && !(error instanceof TypeError))) throw error;
    throw new Error("The connection closed before the saved approval and attendance refresh were confirmed. Refresh the requests list; do not assume approval completed.");
  }
}

export async function reviewAttendanceRequestGroup(
  input: ReviewAttendanceRequestGroupInput,
) {
  const response = await apiRequest<ReviewAttendanceRequestGroupResult>(
    "/api/attendance/requests/group-review",
    { method: "PATCH", body: JSON.stringify(input) },
  );
  notifyAttendanceRequestsUpdated();

  return response.data ?? null;
}

export async function reviewAttendanceRequestGroupWithProgress(
  input: ReviewAttendanceRequestGroupInput,
  onProgress?: (progress: AttendanceRequestReviewProgress) => void,
) {
  const headers = new Headers();
  headers.set("X-Penalyze-Request", "1");
  headers.set("Content-Type", "application/json");

  const response = await fetch(
    `${getApiBaseUrl()}/api/attendance/requests/group-review/progress`,
    {
      method: "PATCH",
      headers,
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
    const message = payload?.message || `Request failed with status ${response.status}.`;
    const requestId = payload?.requestId || response.headers.get("X-Request-ID");
    throw Object.assign(new Error(payload?.code === "MASTERLIST_ACTIVE" || !requestId || message.includes(requestId) ? message : `${message} (Request ID: ${requestId})`), { code: payload?.code, requestId });
  }
  const missingSuccessMessage = "Attendance request group review finished without a result.";
  try {
    const payload = await readProgressStream<
      AttendanceRequestReviewProgress,
      ReviewAttendanceRequestGroupResult
    >(response, onProgress, {
      errorFallback: "Unable to review attendance request group.",
      missingSuccessMessage,
    });
    notifyAttendanceRequestsUpdated();

    return payload.data ?? null;
  } catch (error) {
    notifyAttendanceRequestsUpdated();

    if (!(error instanceof Error) || (error.message !== missingSuccessMessage && !(error instanceof TypeError))) throw error;
    throw new Error("The connection closed before the saved group review and attendance refresh were confirmed. Refresh the requests list; do not assume approval completed.");
  }
}

export async function removeAttendanceRequestEvent(
  requestId: string,
  requestEventId: string,
): Promise<AttendanceRequest | null> {
  const response = await apiRequest<AttendanceRequest>(
    `/api/attendance/requests/${encodeURIComponent(requestId)}/events/${encodeURIComponent(requestEventId)}`,
    { method: "DELETE" },
  );
  notifyAttendanceRequestsUpdated();
  return response.data ?? null;
}

const inFlightStatus = new Map<string, Promise<StudentAttendanceRequestStatus[]>>();

export async function getStudentAttendanceRequestStatus(
  studentId: string,
  schoolYearId?: string,
  accessCode?: string,
) {
  const cleanStudentId = studentId.trim();
  if (accessCode?.trim()) rememberStatusReceipt(cleanStudentId, accessCode.trim());
  const receipts = readStatusReceipts(cleanStudentId);
  const key = JSON.stringify([cleanStudentId.toLowerCase(), [...receipts].sort()]);
  let pending = inFlightStatus.get(key);
  if (!pending) {
    const load = () => apiRequest<StudentAttendanceRequestStatus[]>(
      "/api/attendance/requests/student-status",
      { method: "POST", body: JSON.stringify({ studentId: cleanStudentId, receipts }) },
    );
    pending = (async () => {
      try { return (await load()).data ?? []; }
      catch (error) {
        // This POST is read-only. Retry once only for a short, explicit server window.
        const retry = error as { status?: number; retrySeconds?: number };
        if (retry.status !== 429 || !retry.retrySeconds || retry.retrySeconds > 10) throw error;
        await new Promise(resolve => setTimeout(resolve, retry.retrySeconds! * 1000 + 250));
        return (await load()).data ?? [];
      }
    })().finally(() => { inFlightStatus.delete(key); });
    inFlightStatus.set(key, pending);
  }
  const rows = await pending;
  return schoolYearId ? rows.filter((row) => row.school_year_id === schoolYearId) : rows;
}
