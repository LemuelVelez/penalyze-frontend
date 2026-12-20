import { checkUnauthorized } from "./auth";
export const ALL_SCHOOL_YEARS_VALUE = "__all_school_years__";
export const SCHOOL_YEAR_CHANGED_EVENT = "penalyze:school-year-changed";

export function notifySchoolYearChanged() {
  window.dispatchEvent(new Event(SCHOOL_YEAR_CHANGED_EVENT));
}

export type SchoolSemester = "first_semester" | "second_semester";

export type SchoolYearRecord = {
  id: string;
  name: string;
  semester: SchoolSemester;
  starts_at: string;
  ends_at: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type SchoolYearInput = {
  name: string;
  semester: SchoolSemester;
  startsAt?: string;
  endsAt?: string;
  isActive?: boolean;
};

export type ListSchoolYearsOptions = {
  activeOnly?: boolean;
  signal?: AbortSignal;
};

export type TransferSchoolYearRecordsPayload = {
  targetSchoolYearId: string;
  eventIds?: string[];
  importIds?: string[];
  attendanceRecordIds?: string[];
  finalResultIds?: string[];
  manualRecordIds?: string[];
  fineIds?: string[];
  penaltyResultIds?: string[];
};

export type TransferSchoolYearRecordsResult = {
  targetSchoolYear: SchoolYearRecord;
  eventsUpdated: number;
  importsUpdated: number;
  attendanceRecordsUpdated: number;
  finesUpdated: number;
  finalResultsUpdated?: number;
  manualRecordsUpdated?: number;
  penaltyResultsUpdated?: number;
};

export type SchoolYearDeleteImpact = {
  schoolYear: SchoolYearRecord;
  events: number;
  imports: number;
  attendanceRecords: number;
  fines: number;
  finalResults: number;
  manualRecords: number;
  penaltyResults: number;
  linkedRecordsTotal: number;
};

export type SchoolYearRecordActionResult = {
  schoolYear: SchoolYearRecord;
  eventsUpdated?: number;
  importsUpdated?: number;
  attendanceRecordsUpdated?: number;
  finesUpdated?: number;
  finalResultsUpdated?: number;
  manualRecordsUpdated?: number;
  penaltyResultsUpdated?: number;
  eventsDeleted?: number;
  importsDeleted?: number;
  attendanceRecordsDeleted?: number;
  finesDeleted?: number;
  finalResultsDeleted?: number;
  manualRecordsDeleted?: number;
  penaltyResultsDeleted?: number;
};

type ApiEnvelope<T> = {
  message?: string;
  data?: T;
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
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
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

async function apiRequest<T>(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  headers.set("X-Penalyze-Request", "1");

  if (!headers.has("Content-Type") && options.body && !(options.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(`${getApiBaseUrl()}${path}`, {
    ...options,
    headers,
    credentials: "include",
  });
  checkUnauthorized(response);

  const contentType = response.headers.get("content-type") ?? "";
  const payload = contentType.includes("application/json") ? await response.json() : null;

  if (!response.ok) {
    throw new Error(payload?.message || `Request failed with status ${response.status}.`);
  }

  return payload as ApiEnvelope<T>;
}

export function getSemesterLabel(semester?: SchoolSemester | null) {
  if (semester === "second_semester") return "Second Semester";
  return "First Semester";
}

export function getSchoolYearRecordLabel(schoolYear: SchoolYearRecord) {
  return `${schoolYear.name} / ${getSemesterLabel(schoolYear.semester)}`;
}

export function getSchoolYearLabel(
  schoolYears: SchoolYearRecord[],
  schoolYearId?: string | null,
) {
  if (!schoolYearId || schoolYearId === ALL_SCHOOL_YEARS_VALUE) return "All school years / semesters";
  const schoolYear = schoolYears.find((item) => item.id === schoolYearId);
  return schoolYear ? getSchoolYearRecordLabel(schoolYear) : schoolYearId;
}

export function getActiveSchoolYears(schoolYears: SchoolYearRecord[]) {
  return schoolYears.filter((item) => item.is_active);
}

export function getSelectableSchoolYears(schoolYears: SchoolYearRecord[]) {
  const activeSchoolYears = getActiveSchoolYears(schoolYears);
  return activeSchoolYears.length ? activeSchoolYears : schoolYears;
}

export function getActiveSchoolYearId(schoolYears: SchoolYearRecord[]) {
  const selectableSchoolYears = getSelectableSchoolYears(schoolYears);
  return selectableSchoolYears[0]?.id ?? "";
}

export async function listSchoolYears(options: ListSchoolYearsOptions = {}) {
  const query = options.activeOnly ? "?activeOnly=true" : "";
  const response = await apiRequest<SchoolYearRecord[]>(`/api/school-years${query}`, {
    signal: options.signal,
  });
  return response.data ?? [];
}

export async function listActiveSchoolYears() {
  const rows = await listSchoolYears({ activeOnly: true });
  return getSelectableSchoolYears(rows);
}

export async function saveSchoolYear(input: SchoolYearInput) {
  const response = await apiRequest<SchoolYearRecord>("/api/school-years", {
    method: "POST",
    body: JSON.stringify(input),
  });

  notifySchoolYearChanged();
  return response.data;
}

export async function updateSchoolYear(id: string, input: SchoolYearInput) {
  const response = await apiRequest<SchoolYearRecord>(`/api/school-years/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });

  notifySchoolYearChanged();
  return response.data;
}

export async function getSchoolYearDeleteImpact(id: string) {
  const response = await apiRequest<SchoolYearDeleteImpact>(
    `/api/school-years/${encodeURIComponent(id)}/delete-impact`,
  );
  return response.data;
}

export async function deleteSchoolYear(id: string) {
  const response = await apiRequest<SchoolYearRecordActionResult>(`/api/school-years/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });

  notifySchoolYearChanged();
  return response.data;
}

export async function activateSchoolYear(id: string) {
  const response = await apiRequest<SchoolYearRecord>(`/api/school-years/${encodeURIComponent(id)}/activate`, {
    method: "PATCH",
  });

  notifySchoolYearChanged();
  return response.data;
}

export async function transferSchoolYearRecords(payload: TransferSchoolYearRecordsPayload) {
  const response = await apiRequest<TransferSchoolYearRecordsResult>("/api/school-years/transfer", {
    method: "PATCH",
    body: JSON.stringify(payload),
  });

  notifySchoolYearChanged();
  return response.data;
}

export async function assignCurrentRecordsToSchoolYear(id: string) {
  const response = await apiRequest<SchoolYearRecordActionResult>(
    `/api/school-years/${encodeURIComponent(id)}/assign-current`,
    {
      method: "PATCH",
    },
  );

  notifySchoolYearChanged();
  return response.data;
}

export async function deleteSchoolYearRecords(id: string) {
  const response = await apiRequest<SchoolYearRecordActionResult>(
    `/api/school-years/${encodeURIComponent(id)}/records`,
    {
      method: "DELETE",
    },
  );

  notifySchoolYearChanged();
  return response.data;
}