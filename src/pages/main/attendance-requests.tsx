import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import {
  listAttendanceRequests,
  removeAttendanceRequestEvent,
  reviewAttendanceRequest,
  reviewAttendanceRequestWithProgress,
  reviewAttendanceRequestGroup,
  reviewAttendanceRequestGroupWithProgress,
} from "../../api/attendanceRequests";
import type {
  AttendanceRequest,
  AttendanceRequestReviewProgress,
  AttendanceRequestStatus,
  AttendanceRequestType,
} from "../../api/attendanceRequests";
import {
  ALL_SCHOOL_YEARS_VALUE,
  getSchoolYearRecordLabel,
  listSchoolYears,
  SCHOOL_YEAR_CHANGED_EVENT,
} from "../../api/schoolYears";
import type { SchoolYearRecord } from "../../api/schoolYears";
import { ActionMenu } from "../../components/action-menu";
import { LoadingStatus } from "../../components/loading-status";
import { SortSelect } from "../../components/sort-select";
import type { LoadingStatusStep } from "../../components/loading-status";
import { Button } from "../../components/ui/button";
import { Badge } from "../../components/ui/badge";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Textarea } from "../../components/ui/textarea";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { sortByDate, useSortOrderSearchParam } from "../../lib/sort";

const ALL_STATUSES = "__all_statuses__";
const ALL_REQUEST_TYPES = "__all_request_types__";

type StatusFilter = AttendanceRequestStatus | typeof ALL_STATUSES;
type RequestTypeFilter = AttendanceRequestType | typeof ALL_REQUEST_TYPES;

type RequestsLoadProgress = {
  progress: number;
  detail: string;
  steps: LoadingStatusStep[];
};

type ReviewProgressState = {
  progress: number;
  detail: string;
  steps: LoadingStatusStep[];
  error?: string;
  errorCode?: string;
  done?: boolean;
};

const REVIEW_STEP_LABELS = [
  "Validate",
  "Resolve events",
  "Add attendance",
  "Recalculate absences",
  "Refresh results & fines",
  "Finalize",
  "Refresh list",
] as const;

function createReviewSteps(): LoadingStatusStep[] {
  return REVIEW_STEP_LABELS.map((label) => ({ label, status: "pending" }));
}

function failReviewSteps(steps: LoadingStatusStep[], message: string): LoadingStatusStep[] {
  return steps.map((step) => step.status === "loading" ? { ...step, status: "error", detail: message } : step);
}

function reviewFailureTitle(errorCode?: string) {
  if (errorCode === "MAINTENANCE_RESUME_REQUIRED") return "Approval saved — recalculation paused. Use Resume on the Attendance request review banner.";
  if (errorCode === "REVIEW_NOT_SAVED") return "Nothing was saved. You can retry.";
  return undefined;
}

function getReviewStepIndex(
  stage: AttendanceRequestReviewProgress["stage"],
  requestType: AttendanceRequestType,
) {
  if (stage === "validating") return 0;
  if (stage === "resolving_events") return 1;
  if (stage === "adding_attendance") return 2;
  if (stage === "waiting_for_lock" || stage === "syncing_absences") return 3;
  if (
    stage === "refreshing_final_results" ||
    stage === "refreshing_penalties"
  ) {
    return 4;
  }
  if (stage === "updating_records") {
    return requestType === "details_correction" ? 3 : 2;
  }
  return 5;
}

function buildReviewSteps(
  progress: AttendanceRequestReviewProgress,
  requestType: AttendanceRequestType,
): LoadingStatusStep[] {
  const activeIndex = getReviewStepIndex(progress.stage, requestType);
  return createReviewSteps().map((step, index) => {
    if (requestType === "details_correction" && (index === 1 || index === 2)) {
      return {
        ...step,
        status: activeIndex >= 3 ? "done" : index < activeIndex ? "done" : "pending",
        detail: activeIndex >= 3 ? "Not needed for a details correction" : undefined,
      };
    }
    if (index < activeIndex) return { ...step, status: "done" };
    if (index === activeIndex) {
      return { ...step, status: "loading", detail: progress.message };
    }
    return step;
  });
}

function formatDate(value?: string | null) {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString();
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

  const localDate = [
    parsed.getFullYear(),
    String(parsed.getMonth() + 1).padStart(2, "0"),
    String(parsed.getDate()).padStart(2, "0"),
  ].join("-");

  return (!fromDate || localDate >= fromDate) && (!toDate || localDate <= toDate);
}

function getStatusClassName(status: AttendanceRequestStatus) {
  if (status === "approved") {
    return "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/35 dark:text-emerald-300";
  }
  if (status === "rejected") {
    return "border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/35 dark:text-red-300";
  }
  return "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/35 dark:text-amber-200";
}

function normalizeComparisonValue(value: unknown) {
  return String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function getCorrectionChanges(request: AttendanceRequest) {
  const fields = [
    ["Name", request.current_name, request.name],
    ["Year Level", request.current_year_level, request.year_level],
    ["College", request.current_college, request.college],
    ["Program", request.current_program, request.program],
  ] as const;

  return fields.filter(
    ([, currentValue, requestedValue]) =>
      normalizeComparisonValue(currentValue) !==
      normalizeComparisonValue(requestedValue),
  );
}

function correctionChangesCollege(request: AttendanceRequest) {
  return (
    request.request_type === "details_correction" &&
    normalizeComparisonValue(request.current_college) !==
      normalizeComparisonValue(request.college)
  );
}

type RequestGroup = {
  key: string;
  studentKey: string;
  studentId: string;
  name: string;
  requests: AttendanceRequest[];
  pendingRequests: AttendanceRequest[];
  latestCreatedAt: string;
};

function RequestDetails({
  request,
  reviewingId,
  removingEventId,
  onRemoveRequestEvent,
}: {
  request: AttendanceRequest;
  reviewingId: string;
  removingEventId: string;
  onRemoveRequestEvent: (request: AttendanceRequest, eventId: string) => void;
}) {
  return (
    <div className="space-y-5">
              {request.request_type === "details_correction" ? (
                <div className="space-y-3">
                  <h3 className="text-sm font-black uppercase tracking-wide">
                    Current → requested
                  </h3>
                  <div className="grid min-w-0 gap-3 text-sm sm:grid-cols-2">
                    {getCorrectionChanges(request).map(
                      ([label, currentValue, requestedValue]) => (
                        <div key={label} className="rounded-2xl border bg-background p-4">
                          <p className="text-xs font-bold uppercase text-muted-foreground">
                            {label}
                          </p>
                          <p className="mt-2 font-semibold">
                            {currentValue || "—"} → {requestedValue || "—"}
                          </p>
                        </div>
                      ),
                    )}
                  </div>
                </div>
              ) : (
                <div className="grid min-w-0 gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                  <div className="rounded-2xl border bg-background p-3">
                    <p className="text-xs font-bold uppercase text-muted-foreground">
                      Year Level
                    </p>
                    <p className="mt-1 font-semibold">{request.year_level || "—"}</p>
                  </div>
                  <div className="rounded-2xl border bg-background p-3">
                    <p className="text-xs font-bold uppercase text-muted-foreground">
                      College
                    </p>
                    <p className="mt-1 font-semibold">{request.college || "—"}</p>
                  </div>
                  <div className="rounded-2xl border bg-background p-3">
                    <p className="text-xs font-bold uppercase text-muted-foreground">
                      Program
                    </p>
                    <p className="mt-1 font-semibold">{request.program || "—"}</p>
                  </div>
                  <div className="rounded-2xl border bg-background p-3">
                    <p className="text-xs font-bold uppercase text-muted-foreground">
                      Institution
                    </p>
                    <p className="mt-1 font-semibold">{request.institution || "—"}</p>
                  </div>
                </div>
              )}

              {request.request_note ? (
                <div className="rounded-2xl border bg-background p-4 text-sm leading-6">
                  <p className="text-xs font-bold uppercase text-muted-foreground">
                    Student note
                  </p>
                  <p className="mt-2 whitespace-pre-wrap">{request.request_note}</p>
                </div>
              ) : null}

              {request.request_type === "zero_attendance" ? (
                <div className="rounded-2xl border bg-background p-4 text-sm font-semibold">
                  The student declares they did not participate in any event for this school year. Verify their college, program, year level, and attendance history before approval.
                </div>
              ) : request.request_type === "details_correction" ? null : (
                <div className="space-y-3">
                  <h3 className="text-sm font-black uppercase tracking-wide">
                    Claimed events and evidence
                  </h3>
                  <p className="text-xs font-semibold text-muted-foreground">
                    Check that the date and time are visible in the image before approving.
                  </p>
                  {request.events.map((event) => {
                    const isRemovingThisEvent = removingEventId === event.id;
                    const isLastEvent = request.events.length === 1;
                    const removeDisabled =
                      isLastEvent ||
                      Boolean(removingEventId) ||
                      reviewingId === request.id;

                    const evidenceLinks = [
                      {
                        label: event.evidence_type === "rep_conversation" ? "Conversation screenshot" : event.evidence_type === "letter_with_rep_photo" ? "Signed letter/note" : "Open Evidence",
                        url: event.evidence_url,
                      },
                      ...(event.evidence_type === "letter_with_rep_photo" && event.evidence_photo_url
                        ? [{ label: "Photo with College Representative", url: event.evidence_photo_url }]
                        : []),
                    ];

                    return (
                      <div
                        key={event.id}
                        className="flex flex-col gap-3 rounded-2xl border bg-background p-4 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0">
                          <p className="font-black">{event.event_name}</p>
                          <Badge variant="secondary" className="mt-2 rounded-full font-black">
                            {event.evidence_type === "rep_conversation" ? "Rep conversation screenshot" : event.evidence_type === "letter_with_rep_photo" ? "Signed letter/note + rep photo" : "Legacy link"}
                          </Badge>
                          {evidenceLinks.map((link) => (
                            <p key={link.label} className="mt-1 break-all text-xs text-muted-foreground">
                              {link.label}: {link.url}
                            </p>
                          ))}
                          {event.evidence_datetime_confirmed ? (
                            <p className="mt-2 text-xs font-semibold text-muted-foreground">Date/time visible: confirmed by student</p>
                          ) : null}
                        </div>
                        <div className="shrink-0 space-y-1 text-right">
                          <ActionMenu
                            ariaLabel={`Actions for ${event.event_name}`}
                            actions={evidenceLinks.map((link) => ({
                              label: (
                                <span className="font-black text-sky-700 dark:text-sky-300">
                                  {link.label}
                                </span>
                              ),
                              disabled: isRemovingThisEvent || !link.url,
                              onSelect: () => {
                                if (!link.url) return;
                                let host = "";
                                try {
                                  const url = new URL(link.url);
                                  if (url.protocol !== "https:") return;
                                  host = url.hostname;
                                } catch { return; }
                                if (!window.confirm(`You are about to open an external evidence link on ${host}. Only enter your credentials on trusted websites. Continue?`)) return;
                                window.open(link.url, "_blank", "noopener,noreferrer");
                              },
                            }))}
                            deleteAction={
                              request.status === "pending"
                                ? {
                                    label: isRemovingThisEvent ? "Removing..." : "Remove",
                                    disabled: removeDisabled,
                                    title: `Remove "${event.event_name}" from ${request.name}'s request?`,
                                    description:
                                      "This event will not be credited if the request is approved. The student will no longer see it on their request. This cannot be undone.",
                                    confirmationPhrase: "REMOVE",
                                    confirmLabel: "Remove Event",
                                    pendingLabel: "Removing...",
                                    isPending: isRemovingThisEvent,
                                    confirmDisabled:
                                      removeDisabled && !isRemovingThisEvent,
                                    onConfirm: () =>
                                      onRemoveRequestEvent(request, event.id),
                                  }
                                : undefined
                            }
                          />
                          {request.status === "pending" && isLastEvent ? (
                            <p className="max-w-56 text-xs font-semibold text-muted-foreground">
                              A request needs at least one event. Reject the request instead.
                            </p>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {request.status !== "pending" ? (
                <div className="rounded-2xl border bg-background p-4 text-sm">
                  <p className="font-bold">
                    Reviewed by {request.reviewed_by_name || "System (exemption)"}
                    {request.reviewed_at
                      ? ` on ${formatDate(request.reviewed_at)}`
                      : ""}
                  </p>
                  {request.review_note ? (
                    <p className="mt-2 whitespace-pre-wrap text-muted-foreground">
                      {request.review_note}
                    </p>
                  ) : null}
                </div>
              ) : null}
    </div>
  );
}

export default function AttendanceRequestsPage() {
  const [requests, setRequests] = useState<AttendanceRequest[]>([]);
  const [schoolYears, setSchoolYears] = useState<SchoolYearRecord[]>([]);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("pending");
  const [requestTypeFilter, setRequestTypeFilter] =
    useState<RequestTypeFilter>(ALL_REQUEST_TYPES);
  const [schoolYearFilter, setSchoolYearFilter] = useState("");
  const [yearsRevision, setYearsRevision] = useState(0);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [studentSearch, setStudentSearch] = useState("");
  const [sortOrder, setSortOrder] = useSortOrderSearchParam();
  const [rowsPerPage, setRowsPerPage] = useState("10");
  const [currentPage, setCurrentPage] = useState(1);
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [groupReviewNotes, setGroupReviewNotes] = useState<Record<string, string>>({});
  const [groupReview, setGroupReview] = useState<{
    studentKey: string;
    action: "approved" | "rejected" | null;
  } | null>(null);
  const [selectedGroupRequestIds, setSelectedGroupRequestIds] = useState<string[]>([]);
  const [groupConfirmation, setGroupConfirmation] = useState(false);
  const [groupProgress, setGroupProgress] = useState<ReviewProgressState | null>(null);
  const [groupSubmitting, setGroupSubmitting] = useState(false);
  const [bulkApproveOpen, setBulkApproveOpen] = useState(false);
  const [bulkApproveNote, setBulkApproveNote] = useState("");
  const [bulkApproveRunning, setBulkApproveRunning] = useState(false);
  const [bulkApproveProgress, setBulkApproveProgress] = useState<{ progress: number; detail: string } | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [pageLoadProgress, setPageLoadProgress] =
    useState<RequestsLoadProgress | null>(null);
  const loadRequestIdRef = useRef(0);
  const [reviewingId, setReviewingId] = useState("");
  const [removingEventId, setRemovingEventId] = useState("");
  const [reviewConfirmation, setReviewConfirmation] = useState<{
    request: AttendanceRequest;
    status: "approved" | "rejected";
  } | null>(null);
  const [reviewProgress, setReviewProgress] =
    useState<ReviewProgressState | null>(null);

  const filteredRequests = useMemo(() => {
    const normalizedSearch = studentSearch.trim().toLowerCase();

    const filtered = requests.filter((request) => {
      const matchesDate = matchesDateRange(request.created_at, fromDate, toDate);
      const matchesStudent =
        !normalizedSearch ||
        String(request.student_id ?? "").toLowerCase().includes(normalizedSearch) ||
        String(request.name ?? "").toLowerCase().includes(normalizedSearch);

      const matchesStatus = statusFilter === ALL_STATUSES || request.status === statusFilter;
      const matchesType = requestTypeFilter === ALL_REQUEST_TYPES || request.request_type === requestTypeFilter;
      const matchesSchoolYear = schoolYearFilter === ALL_SCHOOL_YEARS_VALUE || request.school_year_id === schoolYearFilter;
      return matchesDate && matchesStudent && matchesStatus && matchesType && matchesSchoolYear;
    });

    return sortByDate(filtered, (request) => request.created_at, sortOrder);
  }, [requests, fromDate, toDate, studentSearch, sortOrder, statusFilter, requestTypeFilter, schoolYearFilter]);

  const requestGroups = useMemo<RequestGroup[]>(() => {
    const groups = new Map<string, RequestGroup>();
    for (const request of filteredRequests) {
      const studentKey = request.student_id.trim().toLowerCase();
      const existing = groups.get(studentKey);
      if (existing) {
        existing.requests.push(request);
        if (new Date(request.created_at).getTime() > new Date(existing.latestCreatedAt).getTime()) {
          existing.studentId = request.student_id;
          existing.name = request.name;
          existing.latestCreatedAt = request.created_at;
        }
        if (request.status === "pending") existing.pendingRequests.push(request);
      } else {
        groups.set(studentKey, {
          key: studentKey,
          studentKey,
          studentId: request.student_id,
          name: request.name,
          requests: [request],
          pendingRequests: request.status === "pending" ? [request] : [],
          latestCreatedAt: request.created_at,
        });
      }
    }
    return sortByDate([...groups.values()], (group) => group.latestCreatedAt, sortOrder);
  }, [filteredRequests, sortOrder]);

  // Resolve the open dialog from live request state so event removals are immediately visible.
  const activeGroup = useMemo(() => {
    if (!groupReview) return null;
    const matches = filteredRequests.filter(
      (request) => request.student_id.trim().toLowerCase() === groupReview.studentKey,
    );
    if (!matches.length) return null;
    const newest = sortByDate(matches, (request) => request.created_at, "newest")[0];
    return {
      key: groupReview.studentKey,
      studentKey: groupReview.studentKey,
      studentId: newest.student_id,
      name: newest.name,
      requests: matches,
      pendingRequests: matches.filter((request) => request.status === "pending"),
      latestCreatedAt: newest.created_at,
    } satisfies RequestGroup;
  }, [groupReview, filteredRequests]);

  const selectedGroupRequests = useMemo(
    () => activeGroup?.pendingRequests.filter((request) => selectedGroupRequestIds.includes(request.id)) ?? [],
    [activeGroup, selectedGroupRequestIds],
  );
  const groupIsBusy = groupSubmitting || Boolean(
    activeGroup && (
      activeGroup.requests.some((request) => request.id === reviewingId) ||
      activeGroup.requests.some((request) => request.events.some((event) => event.id === removingEventId))
    ),
  );

  const requestsTotalPages = useMemo(() => {
    if (rowsPerPage === "all") return 1;
    return Math.max(1, Math.ceil(requestGroups.length / Number(rowsPerPage)));
  }, [requestGroups.length, rowsPerPage]);

  useEffect(() => {
    setCurrentPage(1);
  }, [statusFilter, requestTypeFilter, schoolYearFilter, fromDate, toDate, studentSearch, sortOrder, rowsPerPage]);

  useEffect(() => {
    setCurrentPage((page) => Math.min(page, requestsTotalPages));
  }, [requestsTotalPages]);

  const paginatedGroups = useMemo(() => {
    if (rowsPerPage === "all") return requestGroups;
    const pageSize = Number(rowsPerPage);
    const startIndex = (currentPage - 1) * pageSize;
    return requestGroups.slice(startIndex, startIndex + pageSize);
  }, [requestGroups, currentPage, rowsPerPage]);

  const requestRangeStart = requestGroups.length
    ? rowsPerPage === "all"
      ? 1
      : (currentPage - 1) * Number(rowsPerPage) + 1
    : 0;
  const requestRangeEnd = rowsPerPage === "all"
    ? requestGroups.length
    : Math.min(currentPage * Number(rowsPerPage), requestGroups.length);

  const pendingCount = useMemo(
    () => filteredRequests.filter((request) => request.status === "pending").length,
    [filteredRequests],
  );

  const bulkPendingGroups = requestGroups.filter((group) => group.pendingRequests.length > 0);
  const bulkApproveDisabled = !pendingCount || isLoading || Boolean(reviewingId) || groupSubmitting || bulkApproveRunning || Boolean(removingEventId);

  useEffect(() => {
    if (!bulkApproveRunning) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [bulkApproveRunning]);

  const loadRequests = useCallback(async () => {
    if (!schoolYearFilter) return;
    const requestId = loadRequestIdRef.current + 1;
    loadRequestIdRef.current = requestId;
    const isCurrentRequest = () => loadRequestIdRef.current === requestId;

    setIsLoading(true);
    setPageLoadProgress({
      progress: 8,
      detail: "Loading request records for the selected school year.",
      steps: [
        { label: "Requests", status: "loading", detail: "Fetching filtered requests" },
        { label: "School years", status: "done", detail: "School-year labels ready" },
      ],
    });

    const updateStep = (
      label: string,
      status: LoadingStatusStep["status"],
      detail: string,
      progress: number,
      overallDetail: string,
    ) => {
      if (!isCurrentRequest()) return;
      setPageLoadProgress((current) =>
        current
          ? {
              ...current,
              progress: Math.max(current.progress, progress),
              detail: overallDetail,
              steps: current.steps.map((step) =>
                step.label === label ? { ...step, status, detail } : step,
              ),
            }
          : current,
      );
    };

    try {
      const requestPromise = listAttendanceRequests({
        status: statusFilter === ALL_STATUSES ? undefined : statusFilter,
        requestType:
          requestTypeFilter === ALL_REQUEST_TYPES ? undefined : requestTypeFilter,
        schoolYearId:
          schoolYearFilter === ALL_SCHOOL_YEARS_VALUE
            ? undefined
            : schoolYearFilter,
      }).then((rows) => {
        if (!isCurrentRequest()) return rows;
        setRequests(rows);
        updateStep(
          "Requests",
          "done",
          `${rows.length.toLocaleString()} request/s ready`,
          72,
          "Attendance requests are visible.",
        );
        return rows;
      });

      await requestPromise;
      if (!isCurrentRequest()) return;
      setPageLoadProgress((current) =>
        current
          ? {
              ...current,
              progress: 100,
              detail: "Ready. Request rows were shown as soon as they arrived.",
              steps: current.steps.map((step) => ({ ...step, status: "done" })),
            }
          : current,
      );
    } catch (error) {
      if (!isCurrentRequest()) return;
      const message =
        error instanceof Error
          ? error.message
          : "Unable to load attendance requests.";
      setPageLoadProgress((current) =>
        current ? { ...current, detail: `Loading stopped: ${message}` } : current,
      );
      toast.error(message);
    } finally {
      if (isCurrentRequest()) {
        setIsLoading(false);
        window.setTimeout(() => {
          if (loadRequestIdRef.current === requestId) {
            setPageLoadProgress(null);
          }
        }, 1200);
      }
    }
  }, [requestTypeFilter, schoolYearFilter, statusFilter]);

  useEffect(() => {
    const handleSchoolYearChanged = () => {
      loadRequestIdRef.current += 1;
      setRequests([]); setSchoolYears([]); setCurrentPage(1); setSchoolYearFilter("");
      setGroupReview(null); setReviewConfirmation(null); setSelectedGroupRequestIds([]);
      setReviewNotes({}); setGroupReviewNotes({}); setGroupConfirmation(false);
      setBulkApproveOpen(false); setIsLoading(true); setPageLoadProgress(null);
      setYearsRevision(v => v + 1);
    };
    window.addEventListener(SCHOOL_YEAR_CHANGED_EVENT, handleSchoolYearChanged);
    return () => {
      loadRequestIdRef.current += 1;
      window.removeEventListener(SCHOOL_YEAR_CHANGED_EVENT, handleSchoolYearChanged);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setIsLoading(true);
    listSchoolYears({ signal: controller.signal }).then(rows => {
      if (controller.signal.aborted) return;
      setSchoolYears(rows);
      setSchoolYearFilter(current => current || (rows.find(y => y.is_active)?.id ?? ALL_SCHOOL_YEARS_VALUE));
    }).catch(error => {
      if (controller.signal.aborted) return;
      setIsLoading(false);
      toast.error(error instanceof Error ? error.message : "Unable to load school years.");
    });
    return () => controller.abort();
  }, [yearsRevision]);

  useEffect(() => {
    if (!schoolYearFilter) return;
    void loadRequests();
    return () => { loadRequestIdRef.current += 1; };
  }, [loadRequests, schoolYearFilter]);

  async function handleRemoveRequestEvent(
    request: AttendanceRequest,
    requestEventId: string,
  ) {
    setRemovingEventId(requestEventId);
    try {
      const updatedRequest = await removeAttendanceRequestEvent(
        request.id,
        requestEventId,
      );
      if (updatedRequest) {
        setRequests((current) =>
          current.map((item) =>
            item.id === request.id ? updatedRequest : item,
          ),
        );
      }
      toast.success("Event removed from request.");
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Unable to remove event from attendance request.",
      );
    } finally {
      setRemovingEventId("");
    }
  }

  async function handleReview(
    request: AttendanceRequest,
    status: "approved" | "rejected",
  ) {
    setReviewingId(request.id);

    if (status === "approved") {
      setReviewProgress({
        progress: 2,
        detail: "Starting approval.",
        steps: createReviewSteps().map((step, index) =>
          index === 0 ? { ...step, status: "loading" } : step,
        ),
      });

      try {
        const result = await reviewAttendanceRequestWithProgress(
          request.id,
          {
            status,
            reviewNote: reviewNotes[request.id]?.trim() || undefined,
          },
          (progress) => {
            setReviewProgress({
              progress: Math.min(92, Math.max(2, progress.percent * 0.92)),
              detail: progress.message,
              steps: buildReviewSteps(progress, request.request_type),
            });
          },
        );

        setReviewProgress({
          progress: 94,
          detail: "Approval saved. Refreshing the request list.",
          steps: createReviewSteps().map((step, index) => ({
            ...step,
            status: index < 6 ? "done" : "loading",
            detail: index === 6 ? "Loading the updated request list" : undefined,
          })),
        });

        await loadRequests();

        setReviewProgress({
          progress: 100,
          detail: "Approval complete and the request list is up to date.",
          done: true,
          steps: createReviewSteps().map((step) => ({
            ...step,
            status: "done",
          })),
        });

        if (result?.autoClosedByExemption) {
          toast.info("Request closed automatically: all events are exempted.");
        } else if (request.request_type === "details_correction") {
          toast.success(
            result?.updatedRowCount
              ? `Details correction approved. ${result.updatedRowCount} row/s updated.`
              : "Details correction approved.",
          );
        } else {
          const removedMessage = result?.removedExemptedEventCount
            ? ` ${result.removedExemptedEventCount} exempted event(s) were removed automatically.`
            : "";
          toast.success(
            (result?.createdAttendanceCount
              ? `Request approved. ${result.createdAttendanceCount} attendance record/s added.`
              : "Request approved. Existing attendance records were kept without duplicates.") + (request.request_type === "event_review" ? ` ${result?.appliedEventCount ?? 0} event(s) applied.` : "") + removedMessage,
          );
        }

        setReviewNotes((current) => {
          const next = { ...current };
          delete next[request.id];
          return next;
        });

        await new Promise((resolve) => window.setTimeout(resolve, 350));
        setReviewConfirmation(null);
        setReviewProgress(null);
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "Unable to review attendance request.";
        const errorCode = (error as Error & { code?: string })?.code;
        setReviewProgress((current) => ({
          progress: current?.progress ?? 0,
          detail: message,
          steps: failReviewSteps(current?.steps ?? createReviewSteps(), message),
          error: message,
          errorCode,
        }));
        void loadRequests();
        toast.error(reviewFailureTitle(errorCode) ?? message, { ...(errorCode === "MASTERLIST_ACTIVE" ? { id: "masterlist-active-approval" } : {}), ...(reviewFailureTitle(errorCode) ? { description: message } : {}) });
      } finally {
        setReviewingId("");
      }
      return;
    }

    setReviewConfirmation(null);
    setReviewProgress(null);
    try {
      await reviewAttendanceRequest(request.id, {
        status,
        reviewNote: reviewNotes[request.id]?.trim() || undefined,
      });

      toast.success(
        request.request_type === "details_correction"
          ? "Details correction request rejected."
          : "Attendance request rejected.",
      );

      setReviewNotes((current) => {
        const next = { ...current };
        delete next[request.id];
        return next;
      });
      await loadRequests();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Unable to review attendance request.",
      );
    } finally {
      setReviewingId("");
    }
  }

  function openGroupReview(group: RequestGroup, action: "approved" | "rejected" | null) {
    setGroupReview({ studentKey: group.studentKey, action });
    setSelectedGroupRequestIds(group.pendingRequests.map((request) => request.id));
    setGroupConfirmation(false);
    setGroupProgress(null);
  }

  function closeGroupReview() {
    if (groupIsBusy) return;
    setGroupReview(null);
    setGroupConfirmation(false);
    setGroupProgress(null);
    setSelectedGroupRequestIds([]);
  }

  async function handleGroupReview(action: "approved" | "rejected") {
    if (!activeGroup || !selectedGroupRequests.length || groupSubmitting) return;
    const selected = [...selectedGroupRequests];
    const studentKey = activeGroup.studentKey;
    const input = {
      studentId: activeGroup.studentId,
      requestIds: selected.map((request) => request.id),
      status: action,
      reviewNote: groupReviewNotes[studentKey]?.trim() || undefined,
    };
    setGroupSubmitting(true);
    setReviewingId(selected[0].id);
    if (action === "approved") {
      setGroupProgress({
        progress: 2,
        detail: "Starting group approval.",
        steps: createReviewSteps().map((step, index) => ({
          ...step,
          status: index === 0 ? "loading" : "pending",
        })),
      });
    }
    try {
      const result = action === "approved"
        ? await reviewAttendanceRequestGroupWithProgress(input, (progress) => {
            const requestType = selected.some((request) => request.request_type === "event_review")
              ? "event_review" : selected.some((request) => request.request_type === "zero_attendance")
                ? "zero_attendance" : "details_correction";
            setGroupProgress({
              progress: Math.min(92, Math.max(2, progress.percent * 0.92)),
              detail: progress.message,
              steps: buildReviewSteps(progress, requestType),
            });
          })
        : await reviewAttendanceRequestGroup(input);
      if (action === "approved") {
        setGroupProgress({
          progress: 94,
          detail: "Group approval saved. Refreshing the request list.",
          steps: createReviewSteps().map((step, index) => ({
            ...step,
            status: index < 6 ? "done" : "loading",
          })),
        });
      }
      await loadRequests();
      toast.success(
        `${result?.approvedCount ?? 0} approved, ${result?.rejectedCount ?? 0} rejected, ` +
        `${result?.appliedEventCount ?? 0} event(s) applied, ${result?.createdAttendanceCount ?? 0} attendance record(s) added, ` +
        `${result?.updatedRowCount ?? 0} row(s) updated, ` +
        `${result?.autoClosedCount ?? 0} request(s) auto-closed by exemption` +
        (result?.removedExemptedEventCount
          ? `, ${result.removedExemptedEventCount} exempted event(s) removed.`
          : "."),
      );
      setGroupReviewNotes((current) => {
        const next = { ...current };
        delete next[studentKey];
        return next;
      });
      setGroupReview(null);
      setGroupConfirmation(false);
      setGroupProgress(null);
      setSelectedGroupRequestIds([]);
    } catch (error) {
      const message = error instanceof Error
        ? error.message : "Unable to review attendance request group.";
      const errorCode = (error as Error & { code?: string })?.code;
      setGroupProgress((current) => ({
        progress: current?.progress ?? 0,
        detail: message,
        steps: failReviewSteps(current?.steps ?? createReviewSteps(), message),
        error: message,
        errorCode,
      }));
      void loadRequests();
      toast.error(reviewFailureTitle(errorCode) ?? message, { ...(errorCode === "MASTERLIST_ACTIVE" ? { id: "masterlist-active-approval" } : {}), ...(reviewFailureTitle(errorCode) ? { description: message } : {}) });
    } finally {
      setGroupSubmitting(false);
      setReviewingId("");
    }
  }

  function closeBulkApprove() {
    if (bulkApproveRunning) return;
    setBulkApproveOpen(false);
    setBulkApproveNote("");
    setBulkApproveProgress(null);
  }

  async function handleApproveAll() {
    if (bulkApproveDisabled) return;
    const groups = bulkPendingGroups.map((group) => ({
      studentId: group.studentId,
      requestIds: group.pendingRequests.map((request) => request.id),
    }));
    const totalStudents = groups.length;
    if (!totalStudents) return;
    const reviewNote = bulkApproveNote.trim() || undefined;
    const failures: Array<{ studentId: string; message: string }> = [];
    const totals = {
      approvedCount: 0,
      appliedEventCount: 0,
      createdAttendanceCount: 0,
      updatedRowCount: 0,
      autoClosedCount: 0,
      removedExemptedEventCount: 0,
    };
    setBulkApproveRunning(true);
    try {
      for (let completedStudents = 0; completedStudents < totalStudents; completedStudents++) {
        const group = groups[completedStudents];
        const detail = `Approving student ${completedStudents + 1} of ${totalStudents} (${group.studentId})`;
        setBulkApproveProgress({ progress: completedStudents / totalStudents * 100, detail: `${detail} — Starting group approval.` });
        try {
          const result = await reviewAttendanceRequestGroupWithProgress({
            studentId: group.studentId,
            requestIds: group.requestIds,
            status: "approved",
            reviewNote,
          }, (progress) => {
            setBulkApproveProgress({
              progress: (completedStudents + progress.percent / 100) / totalStudents * 100,
              detail: `${detail} — ${progress.message}`,
            });
          });
          if (!result) throw new Error("Attendance request group review finished without a result.");
          totals.approvedCount += result.approvedCount ?? 0;
          totals.appliedEventCount += result.appliedEventCount ?? 0;
          totals.createdAttendanceCount += result.createdAttendanceCount ?? 0;
          totals.updatedRowCount += result.updatedRowCount ?? 0;
          totals.autoClosedCount += result.autoClosedCount ?? 0;
          totals.removedExemptedEventCount += result.removedExemptedEventCount ?? 0;
        } catch (error) {
          failures.push({ studentId: group.studentId, message: error instanceof Error ? error.message : "Unable to review attendance request group." });
        }
        setBulkApproveProgress({ progress: (completedStudents + 1) / totalStudents * 100, detail: `Processed student ${completedStudents + 1} of ${totalStudents} (${group.studentId}).` });
      }
      setBulkApproveProgress({ progress: 100, detail: "Group approvals finished. Refreshing the request list." });
      await loadRequests();
      toast.success(
        `${totals.approvedCount} approved, ${totals.appliedEventCount} event(s) applied, ` +
        `${totals.createdAttendanceCount} attendance record(s) added, ${totals.updatedRowCount} row(s) updated, ` +
        `${totals.autoClosedCount} request(s) auto-closed by exemption, ${totals.removedExemptedEventCount} exempted event(s) removed.`,
      );
      if (failures.length) {
        toast.error(`${failures.length} student(s) failed approval.`, {
          description: failures.slice(0, 5).map(({ studentId, message }) => `${studentId}: ${message}`).join("; ") +
            (failures.length > 5 ? `; and ${failures.length - 5} more.` : ""),
        });
      }
    } finally {
      setBulkApproveRunning(false);
      setBulkApproveOpen(false);
      setBulkApproveNote("");
      setBulkApproveProgress(null);
    }
  }

  return (
    <main className="mx-auto w-full min-w-0 max-w-400 space-y-6 px-4 py-6 sm:px-6 lg:px-8">
      <header className="page-heading space-y-2">
        <p className="text-sm font-bold uppercase tracking-wide text-muted-foreground">
          Attendance verification
        </p>
        <h1 className="text-3xl font-black tracking-tight">
          Attendance Requests
        </h1>
        <p className="max-w-3xl text-sm leading-6 text-muted-foreground">
          Review student-submitted attendance claims and details corrections. Open
          the evidence before approving or rejecting each request.
        </p>
      </header>

      {pageLoadProgress ? (
        <LoadingStatus
          title="Loading attendance requests"
          detail={pageLoadProgress.detail}
          progress={pageLoadProgress.progress}
          steps={pageLoadProgress.steps}
        />
      ) : null}

      <section className="grid min-w-0 gap-3 rounded-3xl border bg-card p-4 sm:grid-cols-3 sm:p-5">
        <div className="rounded-2xl border bg-background p-4">
          <p className="text-xs font-bold uppercase text-muted-foreground">
            Loaded requests
          </p>
          <p className="mt-1 text-3xl font-black">{filteredRequests.length}</p>
        </div>
        <div className="rounded-2xl border bg-background p-4">
          <p className="text-xs font-bold uppercase text-muted-foreground">
            Pending in view
          </p>
          <p className="mt-1 text-3xl font-black">{pendingCount}</p>
        </div>
        <div className="flex flex-wrap items-end justify-end gap-2">
          <Button
            type="button"
            onClick={() => setBulkApproveOpen(true)}
            disabled={bulkApproveDisabled}
            className="min-h-11 w-full rounded-xl font-black bg-emerald-600! text-white! hover:bg-emerald-700! sm:w-auto"
          >
            Approve All ({pendingCount})
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => void loadRequests()}
            disabled={isLoading || bulkApproveRunning}
            className="min-h-11 w-full rounded-xl sm:w-auto"
          >
            {isLoading ? "Loading..." : "Refresh"}
          </Button>
        </div>
      </section>

      <section className="grid min-w-0 gap-3 rounded-3xl border bg-card p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 sm:p-5">
        <div className="space-y-2">
          <label className="text-sm font-bold">Search student</label>
          <Input
            type="search"
            placeholder="Search student name or ID..."
            value={studentSearch}
            onChange={(event) => setStudentSearch(event.target.value)}
            className="min-h-11 rounded-xl"
          />
        </div>

        <div className="space-y-2">
          <label className="text-sm font-bold">Sort by</label>
          <SortSelect
            value={sortOrder}
            onValueChange={setSortOrder}
            ariaLabel="Sort attendance requests"
          />
        </div>

        <div className="space-y-2">
          <label className="text-sm font-bold">Status</label>
          <Select
            value={statusFilter}
            onValueChange={(value) => setStatusFilter(value as StatusFilter)}
          >
            <SelectTrigger className="min-h-11 w-full rounded-xl">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="pending">Pending</SelectItem>
              <SelectItem value="approved">Approved</SelectItem>
              <SelectItem value="rejected">Rejected</SelectItem>
              <SelectItem value={ALL_STATUSES}>All statuses</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <label className="text-sm font-bold">Request type</label>
          <Select
            value={requestTypeFilter}
            onValueChange={(value) =>
              setRequestTypeFilter(value as RequestTypeFilter)
            }
          >
            <SelectTrigger className="min-h-11 w-full rounded-xl">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_REQUEST_TYPES}>All</SelectItem>
              <SelectItem value="event_review">Event Review</SelectItem>
              <SelectItem value="details_correction">Details Correction</SelectItem>
              <SelectItem value="zero_attendance">No-Participation Review</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <label className="text-sm font-bold">From date</label>
          <Input
            type="date"
            value={fromDate}
            max={toDate || undefined}
            onChange={(event) => setFromDate(event.target.value)}
            className="min-h-11 rounded-xl"
          />
        </div>

        <div className="space-y-2">
          <label className="text-sm font-bold">To date</label>
          <Input
            type="date"
            value={toDate}
            min={fromDate || undefined}
            onChange={(event) => setToDate(event.target.value)}
            className="min-h-11 rounded-xl"
          />
        </div>

        <div className="space-y-2">
          <label className="text-sm font-bold">School Year / Semester</label>
          <Select value={schoolYearFilter} disabled={!schoolYearFilter} onValueChange={value => { setRequests([]); setCurrentPage(1); setSchoolYearFilter(value); }}>
            <SelectTrigger className="min-h-11 w-full rounded-xl">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-72">
              <SelectItem value={ALL_SCHOOL_YEARS_VALUE}>
                All school years / semesters
              </SelectItem>
              {schoolYears.map((schoolYear) => (
                <SelectItem key={schoolYear.id} value={schoolYear.id}>
                  {getSchoolYearRecordLabel(schoolYear)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </section>

      {isLoading ? (
        <div className="rounded-3xl border bg-card p-8 text-center text-sm font-semibold text-muted-foreground">
          Loading attendance requests...
        </div>
      ) : filteredRequests.length ? (
        <section className="space-y-4">
          {paginatedGroups.map((group) => group.requests.length === 1 ? (
            (() => {
              const request = group.requests[0];
              return (
            <article
              key={request.id}
              className="min-w-0 space-y-5 rounded-3xl border bg-card p-5 shadow-sm wrap-anywhere"
            >
              <div className="flex min-w-0 flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-start lg:justify-between">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
                    {request.school_year_name} /{" "}
                    {request.semester === "second_semester"
                      ? "Second Semester"
                      : "First Semester"}
                  </p>
                  <h2 className="mt-1 text-xl font-black wrap-anywhere">
                    {request.student_id} · {request.name}
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Submitted {formatDate(request.created_at)}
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
                    className={`inline-flex w-fit rounded-full border px-3 py-1 text-xs font-black uppercase ${getStatusClassName(request.status)}`}
                  >
                    {request.status}
                  </span>
                </div>
              </div>

              <RequestDetails
                request={request}
                reviewingId={reviewingId}
                removingEventId={removingEventId}
                onRemoveRequestEvent={(item, eventId) => void handleRemoveRequestEvent(item, eventId)}
              />

              {request.status === "pending" ? (
                <div className="space-y-3 rounded-2xl border bg-background p-4">
                  <label className="block space-y-2 text-sm font-bold">
                    <span>Note to student (optional, visible to the student)</span>
                    <p className="text-xs font-semibold text-muted-foreground">
                      The student sees this note when they search their Student ID.
                    </p>
                    {request.request_type === "event_review" ? (
                      <p className="text-xs font-semibold text-muted-foreground">
                        If you removed any events, consider explaining why here.
                      </p>
                    ) : null}
                    <Textarea
                      value={reviewNotes[request.id] ?? ""}
                      onChange={(event) =>
                        setReviewNotes((current) => ({
                          ...current,
                          [request.id]: event.target.value,
                        }))
                      }
                      rows={3}
                      placeholder="Add a reason, verification note, or instruction for this request."
                      className="w-full rounded-2xl border bg-card px-4 py-3 text-sm outline-none transition focus:border-primary focus:ring-4 focus:ring-ring/20"
                    />
                  </label>
                  <div className="flex justify-end">
                    <ActionMenu
                      ariaLabel={`Review actions for ${request.name}`}
                      actions={[
                        {
                          label:
                            reviewingId === request.id ? (
                              "Saving..."
                            ) : (
                              <span className="font-black text-red-600 dark:text-red-400">
                                Reject
                              </span>
                            ),
                          disabled:
                            Boolean(reviewingId) ||
                            (request.request_type === "event_review" &&
                              request.events.some(
                                (event) => event.id === removingEventId,
                              )),
                          onSelect: () =>
                            setReviewConfirmation({
                              request,
                              status: "rejected",
                            }),
                        },
                        {
                          label:
                            reviewingId === request.id ? (
                              "Saving..."
                            ) : (
                              <span className="font-black text-emerald-700 dark:text-emerald-400">
                                {request.request_type === "details_correction"
                                  ? "Approve Correction"
                                  : request.request_type === "zero_attendance"
                                    ? "Approve Declaration"
                                    : "Approve & Add Attendance"}
                              </span>
                            ),
                          disabled:
                            Boolean(reviewingId) ||
                            (request.request_type === "event_review" &&
                              request.events.some(
                                (event) => event.id === removingEventId,
                              )),
                          onSelect: () =>
                            setReviewConfirmation({
                              request,
                              status: "approved",
                            }),
                        },
                      ]}
                    />
                  </div>
                </div>
              ) : null}
            </article>
              );
            })()
          ) : (
            <article
              key={group.studentKey}
              className="min-w-0 space-y-4 rounded-3xl border bg-card p-5 shadow-sm wrap-anywhere"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="wrap-break-word text-xl font-black">{group.studentId} · {group.name}</h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Latest submitted {formatDate(group.latestCreatedAt)}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Badge variant="outline" className="rounded-full font-black">{group.requests.length} requests</Badge>
                  <Badge className="rounded-full bg-amber-100 font-black text-amber-900 dark:bg-amber-950 dark:text-amber-200">{group.pendingRequests.length} pending</Badge>
                  {[...new Set(group.requests.map((request) => request.request_type))].map((type) => (
                    <Badge key={type} variant="secondary" className="rounded-full font-black">
                      {type === "details_correction" ? "Details Correction" : type === "zero_attendance" ? "No-Participation Review" : "Event Review"}
                    </Badge>
                  ))}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {[...new Set(group.requests.map((request) =>
                  `${request.school_year_name} / ${request.semester === "second_semester" ? "Second Semester" : "First Semester"}`
                ))].map((label) => (
                  <span key={label} className="rounded-xl border bg-background px-3 py-2 text-xs font-bold text-muted-foreground">
                    {label}
                  </span>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" className="min-h-10 rounded-xl font-black"
                  disabled={Boolean(reviewingId) || group.requests.some((request) => request.events.some((event) => event.id === removingEventId))}
                  onClick={() => openGroupReview(group, null)}
                >Review All ({group.requests.length})</Button>
                <Button type="button" className="min-h-10 rounded-xl bg-emerald-600! text-white! hover:bg-emerald-700!"
                  disabled={!group.pendingRequests.length || Boolean(reviewingId) || group.requests.some((request) => request.events.some((event) => event.id === removingEventId))}
                  onClick={() => openGroupReview(group, "approved")}
                >Approve All Pending</Button>
                <Button type="button" className="min-h-10 rounded-xl bg-red-600! text-white! hover:bg-red-700!"
                  disabled={!group.pendingRequests.length || Boolean(reviewingId) || group.requests.some((request) => request.events.some((event) => event.id === removingEventId))}
                  onClick={() => openGroupReview(group, "rejected")}
                >Reject All Pending</Button>
              </div>
            </article>
          ))}

          <div className="flex flex-col gap-3 rounded-2xl border bg-muted/20 p-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm font-semibold text-muted-foreground">
              Showing {requestRangeStart.toLocaleString()}–{requestRangeEnd.toLocaleString()} of {requestGroups.length.toLocaleString()} student/s ({filteredRequests.length.toLocaleString()} request/s)
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Show</span>
              <Select value={rowsPerPage} onValueChange={setRowsPerPage}>
                <SelectTrigger className="h-10 w-28 rounded-xl bg-background"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="10">10 rows</SelectItem>
                  <SelectItem value="50">50 rows</SelectItem>
                  <SelectItem value="100">100 rows</SelectItem>
                  <SelectItem value="all">All rows</SelectItem>
                </SelectContent>
              </Select>
              <Button type="button" variant="outline" disabled={currentPage <= 1 || rowsPerPage === "all"} onClick={() => setCurrentPage((page) => Math.max(1, page - 1))} className="h-10 rounded-xl px-4 text-xs font-black">Previous</Button>
              <span className="min-w-20 text-center text-xs font-black text-muted-foreground">Page {currentPage} of {requestsTotalPages}</span>
              <Button type="button" variant="outline" disabled={currentPage >= requestsTotalPages || rowsPerPage === "all"} onClick={() => setCurrentPage((page) => Math.min(requestsTotalPages, page + 1))} className="h-10 rounded-xl px-4 text-xs font-black">Next</Button>
            </div>
          </div>
        </section>
      ) : (
        <div className="rounded-3xl border border-dashed bg-card p-8 text-center text-sm font-semibold text-muted-foreground">
          No attendance requests match the selected filters.
        </div>
      )}

      <Dialog
        open={Boolean(groupReview)}
        onOpenChange={(open) => { if (!open) closeGroupReview(); }}
      >
        <DialogContent
          className="flex max-h-[min(92dvh,960px)] w-[calc(100%-1rem)] max-w-5xl flex-col overflow-hidden p-4 text-sm sm:max-w-5xl sm:p-6 lg:max-w-5xl"
          showCloseButton={!groupIsBusy}
          onEscapeKeyDown={(event) => { if (groupIsBusy) event.preventDefault(); }}
          onPointerDownOutside={(event) => { if (groupIsBusy) event.preventDefault(); }}
          onInteractOutside={(event) => { if (groupIsBusy) event.preventDefault(); }}
        >
          <DialogHeader>
            <DialogTitle className="text-xl font-black">
              {groupProgress?.errorCode === "MAINTENANCE_RESUME_REQUIRED"
                ? "Approval saved — recalculation paused"
                : <>{activeGroup?.studentId} · {activeGroup?.name}</>}
            </DialogTitle>
            <DialogDescription>
              {groupProgress?.error ? (
                reviewFailureTitle(groupProgress.errorCode) ?? "Refresh the request list to check the saved status before retrying."
              ) : (
                <>
                  Review {activeGroup?.requests.length ?? 0} request(s), including {activeGroup?.pendingRequests.length ?? 0} pending.
                  {groupReview?.action ? ` Selected action: ${groupReview.action === "approved" ? "Approve" : "Reject"}.` : ""}
                </>
              )}
            </DialogDescription>
          </DialogHeader>

          {groupProgress && (groupSubmitting || groupProgress.error) ? (
            <div className="min-h-0 space-y-4 overflow-y-auto py-2">
              {groupReview?.action === "approved" ? (
                <LoadingStatus
                  title={groupProgress.error ? "Group approval stopped" : "Processing group approval"}
                  detail={groupProgress.detail}
                  progress={groupProgress.progress}
                  steps={groupProgress.steps}
                />
              ) : null}
              {groupProgress.error ? (
                <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-semibold leading-6 text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
                  {groupProgress.error}
                </div>
              ) : null}
            </div>
          ) : groupConfirmation ? (
            <div className="min-h-0 space-y-4 overflow-y-auto rounded-2xl border bg-background p-5">
              <h3 className="text-lg font-black">
                {groupReview?.action === "approved" ? "Approve selected requests?" : "Reject selected requests?"}
              </h3>
              <p className="text-sm leading-6 text-muted-foreground">
                {groupReview?.action === "approved"
                  ? `This will approve ${selectedGroupRequests.length} selected request(s), apply student detail changes, and add verified attendance records where applicable.`
                  : `This will reject ${selectedGroupRequests.length} selected request(s). The student will see the review note, if provided.`}
              </p>
              {groupReview?.action === "approved" && selectedGroupRequests.some(correctionChangesCollege) ? (
                <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm font-bold text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                  Changing the college will also recalculate this student's absences and fines.
                </p>
              ) : null}
            </div>
          ) : (
            <div className="min-h-0 space-y-4 overflow-y-auto pr-1">
              {activeGroup && [...activeGroup.requests].sort((a, b) => {
                if (a.request_type !== b.request_type) return a.request_type === "details_correction" ? -1 : 1;
                return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
              }).map((request) => (
                <section key={request.id} className="space-y-4 rounded-3xl border bg-muted/10 p-4 wrap-anywhere sm:p-5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="secondary" className="rounded-full font-black">
                      {request.request_type === "details_correction" ? "Details Correction" : request.request_type === "zero_attendance" ? "No-Participation Review" : "Event Review"}
                    </Badge>
                    <Badge variant="outline" className="rounded-full font-black">
                      {request.school_year_name} / {request.semester === "second_semester" ? "Second Semester" : "First Semester"}
                    </Badge>
                    <Badge variant="outline" className={`rounded-full font-black ${getStatusClassName(request.status)}`}>
                      {request.status}
                    </Badge>
                    <span className="text-xs text-muted-foreground">Submitted {formatDate(request.created_at)}</span>
                  </div>
                  <RequestDetails
                    request={request}
                    reviewingId={reviewingId}
                    removingEventId={removingEventId}
                    onRemoveRequestEvent={(item, eventId) => void handleRemoveRequestEvent(item, eventId)}
                  />
                  {request.status === "pending" ? (
                    <label className="flex items-center gap-3 rounded-xl border bg-background p-3 text-sm font-black">
                      <Checkbox
                        checked={selectedGroupRequestIds.includes(request.id)}
                        disabled={groupIsBusy}
                        onCheckedChange={(checked) => {
                          setSelectedGroupRequestIds((current) => checked
                            ? [...new Set([...current, request.id])]
                            : current.filter((id) => id !== request.id));
                        }}
                      />
                      Include this request in the group action
                    </label>
                  ) : (
                    <p className="text-xs font-semibold text-muted-foreground">Already reviewed · Read-only</p>
                  )}
                </section>
              ))}
            </div>
          )}

          <div className="shrink-0 space-y-3 border-t pt-3">
            {!groupConfirmation && !groupSubmitting && !groupProgress?.error ? (
              <label className="block space-y-2 text-sm font-bold">
                <span>Note to student (optional, visible to the student)</span>
                <p className="text-xs font-semibold text-muted-foreground">
                  The student sees this note when they search their Student ID.
                </p>
                <Textarea
                  value={groupReviewNotes[groupReview?.studentKey ?? ""] ?? ""}
                  onChange={(event) => {
                    if (!groupReview) return;
                    setGroupReviewNotes((current) => ({ ...current, [groupReview.studentKey]: event.target.value }));
                  }}
                  rows={3}
                  placeholder="Add a reason, verification note, or instruction for these requests."
                  className="max-h-36 w-full rounded-2xl text-sm"
                  disabled={groupIsBusy}
                />
              </label>
            ) : null}
            <DialogFooter>
              {groupProgress?.error ? (
                <Button type="button" onClick={closeGroupReview}>Close</Button>
              ) : groupSubmitting ? (
                <Button type="button" disabled>{groupReview?.action === "approved" ? "Approving..." : "Rejecting..."}</Button>
              ) : groupConfirmation ? (
                <>
                  <Button type="button" variant="outline" onClick={() => setGroupConfirmation(false)}>Back</Button>
                  <Button type="button"
                    className={groupReview?.action === "rejected" ? "bg-red-600! text-white! hover:bg-red-700!" : "bg-emerald-600! text-white! hover:bg-emerald-700!"}
                    onClick={() => { if (groupReview?.action) void handleGroupReview(groupReview.action); }}
                    disabled={!selectedGroupRequests.length || groupIsBusy}
                  >Confirm {groupReview?.action === "approved" ? "Approval" : "Rejection"} ({selectedGroupRequests.length})</Button>
                </>
              ) : (
                <>
                  <Button type="button" variant="outline" onClick={closeGroupReview} disabled={groupIsBusy}>Cancel</Button>
                  <Button type="button"
                    className="bg-red-600! text-white! hover:bg-red-700!"
                    disabled={!selectedGroupRequests.length || groupIsBusy}
                    onClick={() => {
                      setGroupReview((current) => current ? { ...current, action: "rejected" } : current);
                      setGroupConfirmation(true);
                    }}
                  >Reject Selected ({selectedGroupRequests.length})</Button>
                  <Button type="button"
                    className="bg-emerald-600! text-white! hover:bg-emerald-700!"
                    disabled={!selectedGroupRequests.length || groupIsBusy}
                    onClick={() => {
                      setGroupReview((current) => current ? { ...current, action: "approved" } : current);
                      setGroupConfirmation(true);
                    }}
                  >Approve Selected ({selectedGroupRequests.length})</Button>
                </>
              )}
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={bulkApproveOpen}
        onOpenChange={(open) => { if (!open) closeBulkApprove(); }}
      >
        <AlertDialogContent onEscapeKeyDown={(event) => { if (bulkApproveRunning) event.preventDefault(); }}>
          <AlertDialogHeader>
            <AlertDialogTitle>{bulkApproveRunning ? "Approving attendance requests" : "Approve all pending requests?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {bulkApproveRunning
                ? "Approving one student at a time. Keep this page open until the process finishes."
                : `This will approve ${pendingCount} pending request(s) from ${bulkPendingGroups.length} student(s). Every pending request currently matching the filters will be approved, not just those on the visible page. Event-review approvals add verified attendance records, and details corrections will be applied.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {bulkApproveRunning && bulkApproveProgress ? (
            <LoadingStatus title="Bulk approval progress" progress={bulkApproveProgress.progress} detail={bulkApproveProgress.detail} />
          ) : (
            <>
              {bulkPendingGroups.some((group) => group.pendingRequests.some(correctionChangesCollege)) ? (
                <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm font-bold text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                  Changing a student's college will also recalculate that student's absences and fines.
                </p>
              ) : null}
              <label className="block space-y-2 text-sm font-bold">
                <span>Shared review note (optional)</span>
                <Textarea value={bulkApproveNote} onChange={(event) => setBulkApproveNote(event.target.value)} placeholder="Review note for all selected students..." disabled={bulkApproveRunning} />
              </label>
            </>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={bulkApproveRunning}>Cancel</AlertDialogCancel>
            <Button type="button" disabled={bulkApproveDisabled} className="rounded-xl font-black bg-emerald-600! text-white! hover:bg-emerald-700!" onClick={() => void handleApproveAll()}>
              {bulkApproveRunning ? "Approving..." : "Approve All"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={Boolean(reviewConfirmation)}
        onOpenChange={(open) => {
          if (!open && !reviewingId) {
            setReviewConfirmation(null);
            setReviewProgress(null);
          }
        }}
      >
        <AlertDialogContent
          onEscapeKeyDown={(event) => {
            if (reviewingId) event.preventDefault();
          }}
        >
          {reviewProgress ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {reviewProgress.errorCode === "MAINTENANCE_RESUME_REQUIRED"
                    ? "Approval saved — recalculation paused"
                    : reviewProgress.error
                      ? "Approval failed"
                      : reviewProgress.done
                        ? "Approval complete"
                        : reviewConfirmation?.request.request_type === "details_correction"
                          ? "Approving details correction"
                          : "Approving attendance request"}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {reviewProgress.error
                    ? reviewFailureTitle(reviewProgress.errorCode) ?? "Refresh the request list to check the saved status before retrying."
                    : "Progress is reported by the server as each real approval step runs."}
                </AlertDialogDescription>
              </AlertDialogHeader>

              <LoadingStatus
                title={reviewProgress.error ? "Approval stopped" : reviewProgress.done ? "Done" : "Processing approval"}
                detail={reviewProgress.detail}
                progress={reviewProgress.progress}
                steps={reviewProgress.steps}
              />

              {reviewProgress.error ? (
                <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-semibold leading-6 text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
                  {reviewProgress.error}
                </div>
              ) : null}

              <AlertDialogFooter>
                {reviewProgress.error ? (
                  <Button
                    type="button"
                    onClick={() => {
                      setReviewConfirmation(null);
                      setReviewProgress(null);
                    }}
                  >
                    Close
                  </Button>
                ) : (
                  <>
                    <Button type="button" variant="outline" disabled>
                      Cancel
                    </Button>
                    <Button type="button" disabled>
                      {reviewProgress.done ? "Completed" : "Approving..."}
                    </Button>
                  </>
                )}
              </AlertDialogFooter>
            </>
          ) : (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {reviewConfirmation?.status === "approved"
                    ? reviewConfirmation.request.request_type === "details_correction"
                      ? "Approve details correction?"
                      : "Approve attendance request?"
                    : reviewConfirmation?.request.request_type === "details_correction"
                      ? "Reject details correction?"
                      : "Reject attendance request?"}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {reviewConfirmation?.status === "approved" ? (
                    reviewConfirmation.request.request_type === "details_correction" ? (
                      correctionChangesCollege(reviewConfirmation.request) ? (
                        <>
                          This will apply the requested student details. Changing the
                          college will also recalculate this student's absences and fines.
                        </>
                      ) : (
                        "This will apply the requested student detail changes."
                      )
                    ) : reviewConfirmation.request.request_type === "zero_attendance" ? (
                      "This will record the student's verified no-participation declaration and calculate missed events and fines."
                    ) : (
                      "This will approve the request and add the verified attendance records."
                    )
                  ) : (
                    "This will reject the request. The student will see the review note, if provided."
                  )}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={Boolean(reviewingId)}>
                  Cancel
                </AlertDialogCancel>
                <Button
                  type="button"
                  disabled={Boolean(reviewingId)}
                  className={
                    reviewConfirmation?.status === "rejected"
                      ? "bg-red-600! text-white! hover:bg-red-700!"
                      : "bg-emerald-600! text-white! hover:bg-emerald-700!"
                  }
                  onClick={() => {
                    const confirmation = reviewConfirmation;
                    if (confirmation) {
                      void handleReview(confirmation.request, confirmation.status);
                    }
                  }}
                >
                  {reviewConfirmation?.status === "approved"
                    ? reviewConfirmation.request.request_type === "details_correction"
                      ? "Approve Correction"
                      : "Approve Attendance"
                    : "Reject Request"}
                </Button>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}
