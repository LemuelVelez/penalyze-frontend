import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Download, GitCommitHorizontal, GitPullRequest, RefreshCw, RotateCcw, Upload } from "lucide-react";
import { Link } from "react-router-dom";
import {
  downloadRepositoryWorkbook, listRepositoryWorkbooks, markRepositorySync, restoreRepositoryUploadedStatus, importRepositoryDelta,
} from "../../api/repositorySync";
import type { RepositoryAttendanceReview, RepositorySyncStatus, RepositoryWorkbook } from "../../api/repositorySync";
import AttendancePage from "./attendance";
import { listAttendanceImports, type AttendanceBatchSaveResult } from "../../api/attendance";
import { listSchoolYears, getActiveSchoolYearId, getSchoolYearRecordLabel, SCHOOL_YEAR_CHANGED_EVENT, type SchoolYearRecord } from "../../api/schoolYears";
import { cancelMaintenanceJob, listMaintenanceJobs, runMaintenanceJob, type MaintenanceJob } from "../../api/maintenanceJobs";
import type { MasterlistProgress } from "../../api/masterlist";
import { LoadingStatus } from "../../components/loading-status";
import { CollegeSelectDialog } from "../../components/college-select-dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Input } from "../../components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select";
import { QR_CODE_COLLEGE_OPTIONS } from "../../lib/colleges";

const STATUSES: Record<RepositorySyncStatus, string> = {
  untracked: "Untracked", pending: "Pending upload", uploaded: "Uploaded to Penalyze ✓", outdated: "Outdated · modified since upload",
};
const MAX_SELECTION = 200;
const MAX_REVIEW_FILES = 10; // Matches the attendance preview and atomic-save endpoints.
const MAX_ATTENDANCE_FILE_BYTES = 5 * 1024 * 1024;
const ALL_COLLEGES = "__all_colleges__";
const NO_COLLEGE = "__no_college__";
const WORKBOOK_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function filenameKey(name: string) {
  // Match the backend's upload filename sanitization exactly. A repository
  // filename like "Representative: Name.xlsx" is saved as "Representative_ Name.xlsx".
  return name.normalize("NFC").split(/[\\/]/).pop()!
    .replace(/[^\p{L}\p{N}._() -]/gu, "_")
    .trim().toLocaleLowerCase();
}

// Match the Attendance page's duplicate guard across all school years before importing.
async function existingImportNames() {
  const names = new Set<string>();
  // The API caps this endpoint at 200; use the same size for complete pagination.
  const pageSize = 200;
  for (let offset = 0; offset < 50_000; offset += pageSize) {
    const imports = await listAttendanceImports({ limit: pageSize, offset });
    for (const item of imports) {
      if (!item.deleted_at && item.status === "saved") names.add(filenameKey(item.file_name));
    }
    if (imports.length < pageSize) return names;
  }
  throw new Error("Cannot confirm the complete attendance import history. No files were uploaded.");
}

export default function RepositorySyncPage() {
  const [reviewBatch, setReviewBatch] = useState<RepositoryAttendanceReview | null>(null);
  const [records, setRecords] = useState<RepositoryWorkbook[]>([]);
  const [activeSchoolYear, setActiveSchoolYear] = useState<SchoolYearRecord | null>(null);
  const [schoolYearLoadError, setSchoolYearLoadError] = useState("");
  const activeSchoolYearIdRef = useRef("");
  const schoolYearRequestSequence = useRef(0);
  const workbookRequestSequence = useRef(0);
  const loadingSchoolYearRef = useRef(true);
  const [selected, setSelected] = useState<string[]>([]);
  const [status, setStatus] = useState<RepositorySyncStatus | "all">("all");
  const [collegeFilter, setCollegeFilter] = useState(ALL_COLLEGES);
  const [search, setSearch] = useState("");
  const [note, setNote] = useState("");
  const [importId, setImportId] = useState("");
  const [uploadDialogOpen, setUploadDialogOpen] = useState(false);
  const [uploadProgress, setUploadProgress] = useState("");
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [pendingConfirmationIds, setPendingConfirmationIds] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [importJobs, setImportJobs] = useState<MaintenanceJob[]>([]);
  const [jobsReady, setJobsReady] = useState(false);
  const [jobLoadError, setJobLoadError] = useState("");
  const [resumeId, setResumeId] = useState<string | null>(null);
  const [resumeProgress, setResumeProgress] = useState<MasterlistProgress | null>(null);
  const resumeController = useRef<AbortController | null>(null);
  const jobRequestSequence = useRef(0);

  const refreshImportJobs = useCallback(async () => {
    const sequence = ++jobRequestSequence.current;
    try {
      const jobs = await listMaintenanceJobs({ kind: "attendance_import_save", open: true, summary: true });
      if (sequence === jobRequestSequence.current) {
        setImportJobs(jobs);
        setJobsReady(true);
        setJobLoadError("");
      }
      return jobs;
    } catch (error) {
      if (sequence === jobRequestSequence.current) {
        setJobsReady(false);
        setJobLoadError(error instanceof Error ? error.message : "Unable to verify saved attendance jobs.");
      }
      throw error;
    }
  }, []);

  useEffect(() => {
    const poll = () => { if (!document.hidden) void refreshImportJobs().catch(() => undefined); };
    poll();
    const interval = window.setInterval(poll, 5000);
    window.addEventListener("online", poll);
    return () => { window.clearInterval(interval); window.removeEventListener("online", poll); resumeController.current?.abort(); };
  }, [refreshImportJobs]);

  const refresh = useCallback(async (silent = false) => {
    if (loadingSchoolYearRef.current) return;
    const activeSchoolYearId = activeSchoolYearIdRef.current;
    const sequence = ++workbookRequestSequence.current;
    if (!activeSchoolYearId) {
      setRecords([]);
      setSelected([]);
      setLoading(false);
      return;
    }
    if (!silent) setLoading(true);
    try {
      const uploads = await listRepositoryWorkbooks("all", activeSchoolYearId);
      if (sequence !== workbookRequestSequence.current) return;
      setRecords(uploads);
      setSelected((previous) => previous.filter((id) => uploads.some((item) => item.id === id)));
    } catch (error) {
      if (!silent && sequence === workbookRequestSequence.current) toast.error(error instanceof Error ? error.message : "Could not reach AttendanceRepository.");
    } finally { if (sequence === workbookRequestSequence.current) setLoading(false); }
  }, []);

  const reloadActiveSchoolYear = useCallback(async () => {
    const sequence = ++schoolYearRequestSequence.current;
    workbookRequestSequence.current += 1;
    loadingSchoolYearRef.current = true;
    activeSchoolYearIdRef.current = "";
    setActiveSchoolYear(null);
    setSchoolYearLoadError("");
    setRecords([]);
    setSelected([]);
    setLoading(true);
    try {
      const years = await listSchoolYears({ activeOnly: true });
      if (sequence !== schoolYearRequestSequence.current) return;
      const activeSchoolYearId = getActiveSchoolYearId(years);
      activeSchoolYearIdRef.current = activeSchoolYearId;
      setActiveSchoolYear(years.find((year) => year.id === activeSchoolYearId) ?? null);
    } catch (error) {
      if (sequence !== schoolYearRequestSequence.current) return;
      const message = error instanceof Error ? error.message : "Unable to load the active school year.";
      setSchoolYearLoadError(message);
      toast.error(message);
    } finally {
      if (sequence === schoolYearRequestSequence.current) {
        loadingSchoolYearRef.current = false;
        await refresh();
      }
    }
  }, [refresh]);

  useEffect(() => {
    void reloadActiveSchoolYear();
    const handleSchoolYearChanged = () => {
      setRecords([]);
      setSelected([]);
      setSearch("");
      setStatus("all");
      setCollegeFilter(ALL_COLLEGES);
      setReviewBatch(null);
      setUploadErrors([]);
      setUploadDialogOpen(false);
      setPendingConfirmationIds(null);
      void reloadActiveSchoolYear();
    };
    window.addEventListener(SCHOOL_YEAR_CHANGED_EVENT, handleSchoolYearChanged);
    const interval = window.setInterval(() => { if (!document.hidden) void refresh(true); }, 30000);
    return () => {
      schoolYearRequestSequence.current += 1;
      workbookRequestSequence.current += 1;
      loadingSchoolYearRef.current = true;
      activeSchoolYearIdRef.current = "";
      window.removeEventListener(SCHOOL_YEAR_CHANGED_EVENT, handleSchoolYearChanged);
      window.clearInterval(interval);
    };
  }, [refresh, reloadActiveSchoolYear]);

  const resumeImport = async (job: MaintenanceJob) => {
    if (resumeController.current || job.status === "running") return;
    const controller = new AbortController();
    resumeController.current = controller;
    setResumeId(job.id);
    setResumeProgress(null);
    setBusy(true);
    try {
      const completed = await runMaintenanceJob(job.id, setResumeProgress, controller.signal);
      if (completed.status !== "completed") throw new Error("Synchronization is unfinished. Resume its saved checkpoint.");
      const result = completed.result as AttendanceBatchSaveResult | null;
      const warnings = [...(result?.syncWarnings ?? [])];
      if (result && Array.isArray(result.files)) {
        for (const file of result.files) {
          if (file.status === "skipped_exempt") warnings.push(file.error || `${file.fileName}: No attendance imported; review the exemptions before retrying.`);
        }
        // Legacy jobs did not save repository IDs. Restore only when there is a
        // single filename match; the existing endpoint verifies the import and
        // source timestamps. Do not guess or re-upload a workbook.
        if (!result.repositorySyncCompleted) {
          const uploads = await listRepositoryWorkbooks();
          for (const file of result.files) {
            if (file.status !== "saved" || !file.result?.importId) continue;
            const matches = uploads.filter(item => filenameKey(item.originalName) === filenameKey(file.fileName));
            if (matches.length !== 1) continue;
            const item = matches[0];
            if (item.penalyzeStatus === "uploaded") continue;
            if (item.penalyzeStatus !== "pending" && item.penalyzeStatus !== "untracked") {
              warnings.push(`${file.fileName}: Verify the changed repository workbook separately.`);
              continue;
            }
            try { await restoreRepositoryUploadedStatus(item.id); }
            catch (error) { warnings.push(`${file.fileName}: ${error instanceof Error ? error.message : "Status verification failed."}`); }
          }
        }
      }
      setUploadErrors(warnings);
      if (warnings.length) toast.warning("Saved attendance synchronized. Some repository workbooks need review.");
      else toast.success("Saved attendance synchronization completed.");
    } catch (error) {
      if (!controller.signal.aborted) toast.error(error instanceof Error ? error.message : "Synchronization interrupted. Resume the saved job.");
    } finally {
      if (resumeController.current === controller) resumeController.current = null;
      setResumeId(null);
      setResumeProgress(null);
      setBusy(false);
      void refreshImportJobs().catch(() => undefined);
      void refresh(true);
    }
  };

  const discardUnsavedImport = async (job: MaintenanceJob) => {
    if (job.status === "running" || !["queued", "primary"].includes(job.phase)) return;
    setBusy(true);
    try {
      await cancelMaintenanceJob(job.id);
      await refreshImportJobs();
      toast.success("Unsaved job discarded. You can review the workbook again.");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Unable to discard the unsaved job."); }
    finally { setBusy(false); }
  };

  const colleges = useMemo(() => Array.from(new Set(records.map((item) => item.college.trim()).filter(Boolean)))
    .sort((a, b) => a.localeCompare(b)), [records]);
  const hasUnassignedCollege = records.some((item) => !item.college.trim());
  const visible = useMemo(() => records.filter((item) =>
    (status === "all" || item.penalyzeStatus === status) &&
    (collegeFilter === ALL_COLLEGES || (collegeFilter === NO_COLLEGE ? !item.college.trim() : item.college.trim() === collegeFilter)) &&
    `${item.originalName} ${item.college} ${item.representativeName}`.toLowerCase().includes(search.toLowerCase())),
  [records, status, collegeFilter, search]);
  const everyVisible = visible.length > 0 && visible.every((item) => selected.includes(item.id));
  const selectedWorkbooks = records.filter((item) => selected.includes(item.id));
  const filesToReviewCount = selectedWorkbooks.filter((item) => item.penalyzeStatus !== "uploaded").length;
  const canMarkSelectedPending = selectedWorkbooks.length === selected.length &&
    selectedWorkbooks.length > 0 && selectedWorkbooks.length <= MAX_SELECTION &&
    selectedWorkbooks.every((item) => item.penalyzeStatus === "untracked" || item.penalyzeStatus === "outdated");
  const pendingConfirmationWorkbooks = records.filter((item) => pendingConfirmationIds?.includes(item.id));
  const selectedVisibleCount = visible.filter((item) => selected.includes(item.id)).length;
  const defaultUploadCollege = useMemo(() => {
    const unique = new Set(selectedWorkbooks.map((item) => item.college.trim()));
    const candidate = unique.size === 1 ? Array.from(unique)[0] : "";
    return QR_CODE_COLLEGE_OPTIONS.includes(candidate) ? candidate : "";
  }, [selectedWorkbooks]);

  const confirmMarkPending = (ids: string[]) => {
    const chosen = records.filter((item) => ids.includes(item.id));
    if (!ids.length || chosen.length !== ids.length || chosen.some((item) =>
      item.penalyzeStatus !== "untracked" && item.penalyzeStatus !== "outdated")) {
      toast.error("Already uploaded or pending workbooks cannot be marked pending again.");
      return;
    }
    if (ids.length > MAX_SELECTION) { toast.error(`Select at most ${MAX_SELECTION} workbooks per action.`); return; }
    setPendingConfirmationIds(ids);
  };

  const runAction = async (action: "pending" | "uploaded" | "reset", ids: string[]) => {
    if (!jobsReady || importJobs.length) { toast.error("Finish saved attendance synchronization before changing repository statuses."); return; }
    if (!ids.length) { toast.error("Select one or more workbooks."); return; }
    if (ids.length > MAX_SELECTION) { toast.error(`Select at most ${MAX_SELECTION} workbooks per action.`); return; }
    if (action === "pending" && records.some((item) => ids.includes(item.id) &&
      item.penalyzeStatus !== "untracked" && item.penalyzeStatus !== "outdated")) {
      toast.error("Already uploaded or pending workbooks cannot be marked pending again.");
      return;
    }
    setBusy(true);
    try {
      await markRepositorySync(action, ids, note.trim(), importId.trim());
      toast.success(action === "pending" ? "Marked pending upload." : action === "uploaded" ? "Marked uploaded to Penalyze." : "Sync status reset to untracked.");
      setSelected([]);
      await refresh(true);
    } catch (error) { toast.error(error instanceof Error ? error.message : "Sync status update failed."); }
    finally { setBusy(false); }
  };

  const restoreUploaded = async (item: RepositoryWorkbook) => {
    if (!jobsReady || importJobs.length) { toast.error("Resume unfinished attendance synchronization before verifying workbook statuses."); return; }
    setBusy(true);
    try {
      await restoreRepositoryUploadedStatus(item.id);
      toast.success(`Verified saved import for ${item.originalName}. No attendance was imported again.`);
      setUploadErrors((current) => current.filter((message) => !message.startsWith(`${item.originalName}:`)));
      setSelected((current) => current.filter((id) => id !== item.id));
      await refresh(true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not restore uploaded status.");
    } finally { setBusy(false); }
  };

  const uploadSelected = async (college: string) => {
    const schoolYearSequence = schoolYearRequestSequence.current;
    const isCurrentSchoolYear = () => schoolYearSequence === schoolYearRequestSequence.current;
    const workbooks = selectedWorkbooks.filter((item) => item.penalyzeStatus !== "uploaded");
    if (!workbooks.length) { toast.error("Select workbooks that are not already marked uploaded."); return; }
    if (workbooks.length > MAX_REVIEW_FILES) {
      toast.error(`Select at most ${MAX_REVIEW_FILES} workbooks per attendance import.`);
      return;
    }
    setUploadErrors([]);
    setBusy(true);
    setUploadProgress("Checking existing Penalyze imports…");
    try {
      if ((await refreshImportJobs()).length) throw new Error("Resume unfinished attendance synchronization before importing more workbooks.");
      const alreadyImported = await existingImportNames();
      const selectedNames = new Set<string>();
      const toReview: RepositoryWorkbook[] = [];
      const issues: string[] = [];
      let restored = 0;
      const completedIds = new Set<string>();
      let restoreUnavailable = false;

      for (const [index, item] of workbooks.entries()) {
        if (!isCurrentSchoolYear()) return;
        const name = filenameKey(item.originalName);
        if (selectedNames.has(name)) {
          issues.push(`${item.originalName}: This filename occurs more than once in the selection. Only the first workbook can be reviewed.`);
          continue;
        }
        selectedNames.add(name);
        if (item.penalyzeStatus === "outdated" && item.penalyzeImportId) {
          setUploadProgress(`Importing new rows ${index + 1} of ${workbooks.length}: ${item.originalName}`);
          try {
            const result = await importRepositoryDelta(item.id);
            if (result.syncWarnings.length) issues.push(...result.syncWarnings);
            else {
              completedIds.add(item.id);
              toast.success(result.addedRows ? `${item.originalName}: ${result.addedRows} new row(s) added.` : `${item.originalName}: No new rows; status reconfirmed.`);
            }
          } catch (error) {
            issues.push(`${item.originalName}: ${error instanceof Error ? error.message : "Could not import new rows."}`);
            // A committed or interrupted maintenance job must be resumed first.
            if ((await refreshImportJobs()).length) break;
          }
          continue;
        }
        if (alreadyImported.has(name)) {
          if (restoreUnavailable) continue;
          // A saved import already exists. Do not submit the workbook again:
          // the backend must verify a unique matching import and recover only
          // the repository status, without creating any attendance records.
          setUploadProgress(`Verifying existing saved import ${index + 1} of ${workbooks.length}…`);
          try {
            await restoreRepositoryUploadedStatus(item.id);
            restored += 1;
            completedIds.add(item.id);
          } catch (error) {
            const message = error instanceof Error ? error.message : "Unable to verify saved import";
            if (message.startsWith("Penalyze backend is missing the repository restore endpoint")) {
              restoreUnavailable = true;
              issues.push(message); // Show the deployment issue once, not for every workbook.
            } else {
              issues.push(`${item.originalName}: ${message}. Attendance was not imported again.`);
            }
          }
          continue;
        }
        toReview.push(item);
      }

      if (!isCurrentSchoolYear()) return;
      if (restored > 0) {
        toast.success(`${restored} previously saved workbook(s) marked uploaded without reimporting attendance.`);
      }
      if (completedIds.size) {
        setSelected((current) => current.filter((id) => !completedIds.has(id)));
      }
      await refresh(true);
      if (!isCurrentSchoolYear()) return;
      const openJobs = await refreshImportJobs();
      if (!isCurrentSchoolYear()) return;
      if (openJobs.length) {
        setUploadErrors(issues);
        toast.error("Resume unfinished attendance synchronization before importing more workbooks.");
        return;
      }
      if (!toReview.length) {
        if (issues.length) {
          setUploadErrors(issues);
          toast.error(`${issues.length} workbook(s) need attention.`);
        }
        return;
      }

      // Download into memory only. Attendance's existing preview, row corrections,
      // event merging, and confirmation screens run before the save API is called.
      const downloaded: RepositoryAttendanceReview["workbooks"] = [];
      for (const [index, item] of toReview.entries()) {
        if (!isCurrentSchoolYear()) return;
        setUploadProgress(`Preparing ${index + 1} of ${toReview.length} for review: ${item.originalName}`);
        const blob = await downloadRepositoryWorkbook(item.id);
        if (blob.size > MAX_ATTENDANCE_FILE_BYTES) {
          issues.push(`${item.originalName}: Exceeds the 5 MB attendance import limit. Attendance was not imported.`);
          continue;
        }
        downloaded.push({
          uploadId: item.id,
          updatedAt: item.updatedAt,
          file: new File([blob], item.originalName, { type: WORKBOOK_MIME }),
        });
      }
      if (!isCurrentSchoolYear()) return;
      if (issues.length) {
        setUploadErrors(issues);
        toast.error(`${issues.length} workbook(s) need attention.`);
      }
      // Mount Attendance's actual preview, college-correction, and event-merge
      // dialogs here. Nothing gets saved until the user confirms in that wizard.
      if (downloaded.length) setReviewBatch({ college, workbooks: downloaded });
    } catch (error) {
      if (!isCurrentSchoolYear()) return;
      const message = error instanceof Error ? error.message : "Could not prepare workbooks for review.";
      setUploadErrors([message]);
      toast.error(message);
    } finally {
      setUploadProgress("");
      setBusy(false);
      void refreshImportJobs().catch(() => undefined);
    }
  };

  const importNewRows = async (item: RepositoryWorkbook) => {
    if (!jobsReady || importJobs.length) { toast.error("Resume unfinished attendance synchronization before importing new rows."); return; }
    setBusy(true);
    setUploadProgress(`Importing new rows: ${item.originalName}`);
    try {
      const result = await importRepositoryDelta(item.id);
      if (result.syncWarnings.length) {
        setUploadErrors(result.syncWarnings);
        toast.warning("Attendance synchronized; repository status needs review.");
      } else {
        toast.success(result.addedRows ? `${result.addedRows} new row(s) added.` : "No new rows; status reconfirmed.");
        setSelected(current => current.filter(id => id !== item.id));
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not import new rows.");
    } finally {
      setUploadProgress("");
      setBusy(false);
      void refreshImportJobs().catch(() => undefined);
      void refresh(true);
    }
  };

  const download = async (item: RepositoryWorkbook) => {
    try {
      const blob = await downloadRepositoryWorkbook(item.id);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = item.originalName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (error) { toast.error(error instanceof Error ? error.message : "Download failed."); }
  };

  return (
    <main className="mx-auto w-full max-w-6xl space-y-6 p-4 pb-16 md:p-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Repository sync</h1>
          <p className="mt-1 text-sm text-muted-foreground">Import repository workbooks directly into Penalyze and track their sync status.</p>
          {activeSchoolYear && <p className="mt-1 text-sm text-muted-foreground">School year: {getSchoolYearRecordLabel(activeSchoolYear)}</p>}
        </div>
        <Button variant="outline" disabled={loading || busy} onClick={() => void (activeSchoolYear ? refresh() : reloadActiveSchoolYear())}><RefreshCw className="size-4" /> Refresh</Button>
      </div>
      {jobLoadError && <div role="alert" className="rounded-xl border p-4 text-sm space-y-2">
        <p>Cannot verify saved attendance synchronization: {jobLoadError}</p>
        <Button size="sm" variant="outline" onClick={() => void refreshImportJobs().catch(() => undefined)}>Retry checkpoint lookup</Button>
      </div>}
      {importJobs.map(job => {
        const input = job.input as { body?: { files?: Array<{ originalname: string }> } } | null;
        const names = input?.body?.files?.map(file => file.originalname).join(", ");
        const live = resumeId === job.id ? resumeProgress : null;
        const primaryCommitted = !["queued", "primary"].includes(job.phase);
        return <section key={job.id} className="rounded-xl border bg-card p-4 space-y-3">
          <LoadingStatus title={job.status === "running" || resumeId === job.id ? "Synchronizing saved attendance" : "Resume attendance synchronization"}
            detail={`${names ? `${names} — ` : ""}${live?.message || job.message || "Waiting to resume the saved checkpoint."}`}
            progress={live?.percent ?? job.percent} />
          <p className="text-sm text-muted-foreground">{primaryCommitted ? "Attendance is already committed. Resume calculations and status updates without importing again." : "The attendance write has not committed. Resume the saved operation without uploading the workbook again."}</p>
          {job.last_error && resumeId !== job.id && <p className="text-sm text-destructive">{job.last_error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy || job.status === "running" || Boolean(reviewBatch)} onClick={() => void resumeImport(job)}>{job.status === "running" ? "Running — tracking progress" : "Resume synchronization"}</Button>
            {resumeId === job.id && <Button variant="outline" onClick={() => resumeController.current?.abort()}>Pause after checkpoint</Button>}
            {!primaryCommitted && job.status !== "running" && <Button variant="outline" disabled={busy || Boolean(reviewBatch)} onClick={() => void discardUnsavedImport(job)}>Discard unsaved job</Button>}
            <Button variant="outline" disabled={busy} onClick={() => void refreshImportJobs().catch(() => undefined)}>Refresh progress</Button>
          </div>
        </section>;
      })}
      <div className="grid gap-3 sm:grid-cols-4">
        {(["untracked", "pending", "uploaded", "outdated"] as const).map((value) => (
          <button key={value} type="button" onClick={() => setStatus(status === value ? "all" : value)}
            className={`rounded-xl border p-4 text-left transition hover:bg-accent/50 ${status === value ? "border-primary bg-primary/5" : "bg-card"}`}>
            <div className="text-sm text-muted-foreground">{STATUSES[value]}</div>
            <div className="mt-1 text-2xl font-bold tabular-nums">{records.filter((item) => item.penalyzeStatus === value && (collegeFilter === ALL_COLLEGES || (collegeFilter === NO_COLLEGE ? !item.college.trim() : item.college.trim() === collegeFilter))).length}</div>
          </button>
        ))}
      </div>
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center gap-3">
          <Input className="min-w-48 flex-1" placeholder="Search filename or college..." aria-label="Search workbooks" value={search} onChange={(event) => setSearch(event.target.value)} />
          <Select value={collegeFilter} onValueChange={setCollegeFilter}>
            <SelectTrigger className="w-52"><SelectValue placeholder="College" /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_COLLEGES}>All colleges</SelectItem>
              {colleges.map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}
              {hasUnassignedCollege && <SelectItem value={NO_COLLEGE}>Unspecified college</SelectItem>}
            </SelectContent>
          </Select>
          <Select value={status} onValueChange={(value) => setStatus(value as RepositorySyncStatus | "all")}>
            <SelectTrigger className="w-52"><SelectValue placeholder="Sync status" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              {(["untracked", "pending", "uploaded", "outdated"] as const).map((value) => <SelectItem key={value} value={value}>{STATUSES[value]}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Checkbox checked={everyVisible} disabled={busy} onCheckedChange={(checked) => setSelected(checked ? Array.from(new Set([...selected, ...visible.map((item) => item.id)])) : selected.filter((id) => !visible.some((item) => item.id === id)))} aria-label="Select all visible workbooks" />
          <span>{selected.length} selected · {visible.length} visible</span>
          <Button variant="ghost" size="sm" onClick={() => setSelected([])} disabled={!selected.length || busy}>Clear selection</Button>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy || !jobsReady || importJobs.length > 0 || !filesToReviewCount || filesToReviewCount > MAX_REVIEW_FILES}
            title={filesToReviewCount > MAX_REVIEW_FILES ? `Select at most ${MAX_REVIEW_FILES} files per import.` : undefined}
            onClick={() => setUploadDialogOpen(true)}><Upload className="size-4" /> Review & upload selected</Button>
          <Button disabled={busy || !canMarkSelectedPending} variant="outline" onClick={() => confirmMarkPending(selected)}
            title="Only untracked or outdated workbooks can be marked pending"><GitPullRequest className="size-4" /> Mark pending</Button>
          <Button disabled={busy || !selected.length} variant="outline" onClick={() => void runAction("reset", selected)}><RotateCcw className="size-4" /> Reset to untracked</Button>
          <Link to="/attendance" className="ml-auto inline-flex items-center text-sm text-primary underline-offset-4 hover:underline">Go to attendance imports</Link>
        </div>
        {uploadProgress && <p role="status" className="text-sm font-medium text-primary">{uploadProgress}</p>}
        {uploadErrors.length > 0 && (
          <div role="alert" className="space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
            <p className="font-semibold">Files needing attention ({uploadErrors.length})</p>
            <ul className="list-disc space-y-1 pl-5">{uploadErrors.map((message, index) => <li key={index} className="wrap-break-word">{message}</li>)}</ul>
          </div>
        )}
        <p className="text-xs text-muted-foreground">Review up to 10 workbooks per attendance import (5 MB each); manual status actions allow up to 200. Correct colleges, review student rows and event merges before saving.</p>
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">Manual sync status options</summary>
          <p className="mt-2 text-xs text-muted-foreground">Manual status overrides do not upload any files. Use only to record an import already completed elsewhere. If a file was accidentally marked pending, use its Restore uploaded status button instead.</p>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <Input placeholder="Optional Penalyze import UUID" aria-label="Penalyze import ID" value={importId} onChange={(e) => setImportId(e.target.value)} />
            <Input placeholder="Optional upload note" aria-label="Upload note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={4000} />
          </div>
          <Button className="mt-2" size="sm" variant="outline" disabled={busy || !selected.length} onClick={() => void runAction("uploaded", selected)}><GitCommitHorizontal className="size-4" /> Mark selected uploaded (manual only)</Button>
        </details>
      </section>
      <section className="space-y-2" aria-label="Repository workbooks">
        {loading ? <p className="text-sm text-muted-foreground">Checking repository workbooks…</p> : visible.length === 0 ? <p className="rounded-xl border p-8 text-center text-muted-foreground">{schoolYearLoadError ? `Unable to load the active school year: ${schoolYearLoadError}` : !activeSchoolYear ? "No active school year. Activate one in Settings to see repository workbooks." : records.length === 0 ? `No repository workbooks for ${getSchoolYearRecordLabel(activeSchoolYear)}.` : "No workbooks match this view."}</p> :
          visible.map((item) => (
            <div key={item.id} className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4">
              <Checkbox disabled={busy} checked={selected.includes(item.id)} onCheckedChange={(checked) => setSelected((prev) => checked ? [...prev, item.id] : prev.filter((id) => id !== item.id))} aria-label={`Select ${item.originalName}`} />
              <div className="min-w-48 flex-1 space-y-1">
                <div className="wrap-break-word font-medium">{item.originalName}</div>
                <div className="text-xs text-muted-foreground">{item.college || "No college"}{item.schoolYear ? ` · S.Y. ${item.schoolYear}` : ""} · {item.rowCount} rows · Updated {new Date(item.updatedAt).toLocaleString()}</div>
                {item.penalyzeUploadedAt && <div className="text-xs text-muted-foreground">Marked uploaded {new Date(item.penalyzeUploadedAt).toLocaleString()}{item.penalyzeUploadedBy ? ` by ${item.penalyzeUploadedBy}` : ""}</div>}
              </div>
              <Badge variant="outline" className={item.penalyzeStatus === "uploaded" ? "border-emerald-600 bg-emerald-600 text-white dark:border-emerald-500 dark:bg-emerald-700" : ""}>
                {STATUSES[item.penalyzeStatus]}
              </Badge>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void download(item)}><Download className="size-4" /> .xlsx</Button>
              {(item.penalyzeStatus === "untracked" || item.penalyzeStatus === "outdated") && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => confirmMarkPending([item.id])}>Mark pending</Button>
              )}
              {item.penalyzeStatus === "outdated" && item.penalyzeImportId && (
                <Button size="sm" variant="outline" disabled={busy || !jobsReady || importJobs.length > 0} onClick={() => void importNewRows(item)}>Import new rows</Button>
              )}
              {(item.penalyzeStatus === "untracked" || item.penalyzeStatus === "pending") && (
                <Button size="sm" variant="outline" disabled={busy || !jobsReady || importJobs.length > 0} onClick={() => void restoreUploaded(item)}>Verify saved import</Button>
              )}
            </div>
          ))}
      </section>
      <p className="text-xs text-muted-foreground">Repository metadata is checked every 30 seconds while this tab is visible. Files are marked uploaded only after the reviewed Attendance import is saved successfully.</p>
      {selectedVisibleCount > 0 && <span className="sr-only">{selectedVisibleCount} visible workbooks selected</span>}
      {reviewBatch && (
        <AttendancePage
          reviewOnly
          initialRepositoryReview={reviewBatch}
          onRepositoryReviewClose={() => {
            setReviewBatch(null);
            void refreshImportJobs().catch(() => undefined);
            void refresh(true);
          }}
          onRepositoryReviewSaved={(syncErrors, skippedFiles) => {
            setReviewBatch(null);
            void refreshImportJobs().catch(() => undefined);
            setSelected([]);
            setUploadErrors([
              ...syncErrors.map((error) => `${error}. Attendance was saved; do not import this file again.`),
              ...skippedFiles.map((message) => `${message} The workbook was not imported or marked uploaded. Reopen it to correct the event assignment or review the event exemptions.`),
            ]);
            void refresh(true);
          }}
        />
      )}
      <AlertDialog open={pendingConfirmationIds !== null} onOpenChange={(open) => { if (!open && !busy) setPendingConfirmationIds(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Mark selected workbook(s) pending?</AlertDialogTitle>
            <AlertDialogDescription>
              This will change the repository sync status for {pendingConfirmationWorkbooks.length} workbook(s).
              It does not undo saved attendance records. Already uploaded workbooks must keep their uploaded status.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={busy || !pendingConfirmationIds?.length}
              onClick={() => {
                const ids = pendingConfirmationIds;
                setPendingConfirmationIds(null);
                if (ids) void runAction("pending", ids);
              }}>
              Confirm pending
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <CollegeSelectDialog
        open={uploadDialogOpen}
        onOpenChange={setUploadDialogOpen}
        title="Review repository workbooks before uploading"
        description={`Choose the default college for ${selectedWorkbooks.filter((item) => item.penalyzeStatus !== "uploaded").length} workbook(s). Next, the Attendance review dialog will let you correct individual colleges and resolve event merges before saving.`}
        confirmLabel="Continue to review"
        initialCollege={defaultUploadCollege}
        onConfirm={(college) => { void uploadSelected(college); }}
      />
    </main>
  );
}
