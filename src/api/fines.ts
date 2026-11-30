import { fetchWithRetry, responseError } from "./http";
import { checkUnauthorized } from "./auth";
import type { AttendanceRecord } from "./attendance";

export type FineRecord = {
  id: string;
  school_year_id: string | null;
  attendance_record_id: string | null;
  penalty_id: string | null;
  student_id: string;
  name: string;
  no_of_absences?: number | null;
  prescribed_penalty: string;
  attendance_event_id?: string | null;
  attendance_remarks?: string | null;
  created_at: string;
  updated_at: string;
};

export type FineSummary = { total: number };

export type PenaltyRecord = {
  id: string;
  no_of_absences: number;
  prescribed_penalty: string;
  created_at: string;
  updated_at: string;
};

export type PenaltyResultRecord = {
  adjustment_id?: string | null;
  adjustment_action?: "waive" | "override_penalty" | null;
  adjustment_reason?: string | null;
  status?: "unpaid" | "paid" | "waived";
  id: string;
  school_year_id: string | null;
  student_id: string;
  name: string;
  no_of_absences: number;
  penalty_id: string | null;
  prescribed_penalty: string;
  source_table: string | null;
  source_record_id: string | null;
  college?: string | null;
  program?: string | null;
  created_at: string;
  updated_at: string;
};

export type PenaltyResultAbsentEvents = {
  studentId: string;
  name: string;
  college: string | null;
  totalAbsences: number;
  absentEvents: Array<{
    eventId: string | null;
    eventName: string;
    eventOrder: number | null;
    eventStartAt: string | null;
    eventEndAt: string | null;
    source: "roster" | "manual" | "imported_count";
  }>;
  unattributedAbsences: number;
};

export type PenaltyAdjustmentInput = { action: "waive" | "override_penalty"; reason: string; prescribedPenalty?: string };

export type ZeroAttendanceFinePayload = {
  schoolYearId?: string;
  studentId: string;
  name: string;
  yearLevel?: string;
  college?: string;
  program?: string;
  institution?: string;
};

export type ZeroAttendanceFineResult = {
  attendanceRecord: AttendanceRecord;
  fine: FineRecord | null;
  totalEvents: number;
  penalty: PenaltyRecord | null;
};

type ApiEnvelope<T> = {
  message?: string;
  data?: T;
  total?: number;
};

type ListFineOptions = {
  search?: string;
  college?: string;
  sort?: string;
  order?: "asc" | "desc";
  signal?: AbortSignal;
  schoolYearId?: string;
  studentId?: string;
  limit?: number;
  offset?: number;
};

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

async function apiRequest<T>(path: string, options: RequestInit = {}) {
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
  });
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

export async function listFines(options: ListFineOptions = {}) {
  const query = buildSearchParams({
    schoolYearId: options.schoolYearId,
    studentId: options.studentId,
    limit: options.limit ?? 100,
    offset: options.offset ?? 0,
  });

  const response = await apiRequest<FineRecord[]>(`/api/fines${query}`);
  return response.data ?? [];
}

export function penaltyResultToFineRecord(result: PenaltyResultRecord): FineRecord {
  return {
    id: result.id,
    school_year_id: result.school_year_id,
    attendance_record_id:
      result.source_table === "attendance_records"
        ? result.source_record_id
        : null,
    penalty_id: result.penalty_id,
    student_id: result.student_id,
    name: result.name,
    no_of_absences: result.no_of_absences,
    prescribed_penalty: result.prescribed_penalty,
    attendance_event_id: null,
    attendance_remarks:
      result.source_table === "manual_attendance_records"
        ? "Manual attendance result"
        : "Final attendance result",
    created_at: result.created_at,
    updated_at: result.updated_at,
  };
}

export async function getStudentFines(studentId: string) {
  const [fines, penaltyResults] = await Promise.all([
    listFines({
      studentId,
      limit: 1000,
      offset: 0,
    }),
    listAllPenaltyResults({
      studentId,
      pageSize: 200,
      maxPages: 5,
    }).catch(() => [] as PenaltyResultRecord[]),
  ]);

  return [...fines, ...penaltyResults.map(penaltyResultToFineRecord)];
}

export async function listPenaltyResultsPage(options: ListFineOptions = {}) {
  const query = buildSearchParams({
    schoolYearId: options.schoolYearId,
    studentId: options.studentId,
    college: options.college,
    search: options.search,
    sort: options.sort,
    order: options.order,
    limit: options.limit ?? 50,
    offset: options.offset ?? 0,
  });
  const response = await apiRequest<PenaltyResultRecord[]>(`/api/fines/penalty-results${query}`, { signal: options.signal });
  return { rows: response.data ?? [], total: response.total ?? 0 };
}

export async function listPenaltyResults(options: ListFineOptions = {}) {
  const query = buildSearchParams({
    schoolYearId: options.schoolYearId,
    studentId: options.studentId,
    college: options.college,
    search: options.search,
    sort: options.sort,
    order: options.order,
    limit: Math.min(200, options.limit ?? 200),
    offset: options.offset ?? 0,
  });

  const response = await apiRequest<PenaltyResultRecord[]>(
    `/api/fines/penalty-results${query}`,
    { signal: options.signal },  );
  return response.data ?? [];
}


export async function listAllPenaltyResults(options: ListFineOptions & {
  pageSize?: number;
  maxPages?: number;
  onPage?: (input: {
    rows: PenaltyResultRecord[];
    pageRows: PenaltyResultRecord[];
    page: number;
  }) => void | Promise<void>;
} = {}) {
  const requestedPageSize = Math.max(1, Math.floor(options.pageSize ?? 500));
  const pageSize = Math.min(200, requestedPageSize);
  const maxPages = Math.ceil((options.maxPages ?? 100) * requestedPageSize / pageSize);
  const rows: PenaltyResultRecord[] = [];

  for (let page = 0; page < maxPages; page += 1) {
    const pageRows = await listPenaltyResults({
      ...options,
      limit: pageSize,
      offset: page * pageSize,
    });

    rows.push(...pageRows);
    await options.onPage?.({ rows: [...rows], pageRows, page: page + 1 });

    if (pageRows.length < pageSize) break;
  }

  return rows;
}

export async function listPenaltyResultColleges(schoolYearId?: string) {
  const query = buildSearchParams({ schoolYearId });
  const response = await apiRequest<Array<string | null>>(
    `/api/fines/penalty-results/colleges${query}`,
  );
  return response.data ?? [];
}

export async function getPenaltyResultAbsentEvents(id: string) {
  const response = await apiRequest<PenaltyResultAbsentEvents>(
    `/api/fines/penalty-results/${encodeURIComponent(id)}/absent-events`,
  );
  if (!response.data) throw new Error("Absent events were not returned.");
  return response.data;
}

export async function refreshPenaltyResults(
  options: { schoolYearId?: string; importIds?: string[] } = {},
) {
  const response = await apiRequest<PenaltyResultRecord[]>(
    "/api/fines/penalty-results/refresh",
    {
      method: "POST",
      body: JSON.stringify(options),
    },
  );

  return response.data ?? [];
}

export async function createPenaltyResultAdjustment(id: string, input: PenaltyAdjustmentInput) {
  const response = await apiRequest<PenaltyResultRecord>(`/api/fines/penalty-results/${encodeURIComponent(id)}/adjustments`, { method: "POST", body: JSON.stringify(input) });
  return response.data;
}

export async function revokePenaltyResultAdjustment(id: string, adjustmentId: string) {
  const response = await apiRequest<PenaltyResultRecord>(`/api/fines/penalty-results/${encodeURIComponent(id)}/adjustments/${encodeURIComponent(adjustmentId)}`, { method: "DELETE" });
  return response.data;
}

export async function getFineSummary(schoolYearId?: string) {
  const query = buildSearchParams({ schoolYearId });
  const response = await apiRequest<FineSummary>(`/api/fines/summary${query}`);
  return response.data ?? { total: 0 };
}

export async function registerZeroAttendanceFine(
  payload: ZeroAttendanceFinePayload,
) {
  const response = await apiRequest<ZeroAttendanceFineResult>(
    "/api/fines/zero-attendance",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );

  if (!response.data) {
    throw new Error("Unable to register zero attendance record.");
  }

  return response.data;
}

export async function listPenalties() {
  const response = await apiRequest<PenaltyRecord[]>("/api/fines/penalties");
  return response.data ?? [];
}

export async function createPenalty(
  noOfAbsences: number,
  prescribedPenalty: string,
) {
  const response = await apiRequest<PenaltyRecord>("/api/fines/penalties", {
    method: "POST",
    body: JSON.stringify({
      noOfAbsences,
      prescribedPenalty,
    }),
  });

  return response.data;
}

export async function savePenalty(
  noOfAbsences: number,
  prescribedPenalty: string,
) {
  return createPenalty(noOfAbsences, prescribedPenalty);
}

export async function updatePenalty(
  id: string,
  noOfAbsences: number,
  prescribedPenalty: string,
) {
  const response = await apiRequest<PenaltyRecord>(
    `/api/fines/penalties/${encodeURIComponent(id)}`,
    {
      method: "PUT",
      body: JSON.stringify({
        noOfAbsences,
        prescribedPenalty,
      }),
    },
  );

  return response.data;
}

export async function deletePenalty(id: string) {
  const response = await apiRequest<PenaltyRecord>(
    `/api/fines/penalties/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
    },
  );

  return response.data;
}

export async function seedDefaultPenalties() {
  const response = await apiRequest<PenaltyRecord[]>(
    "/api/fines/penalties/seed",
    {
      method: "POST",
    },
  );

  return response.data ?? [];
}

export async function matchPenalty(noOfAbsences: number) {
  const response = await apiRequest<PenaltyRecord>(
    `/api/fines/penalties/match/${noOfAbsences}`,
  );
  return response.data ?? null;
}