# Penalyze — incremental Phase 3 frontend patch

**Incomplete; not production-ready.** Apply the changed-files-only archive to the supplied project roots `penalyze` and `penalyze-backend`. The uploaded baseline already includes a partial Phase 1–2 implementation. No builds, tests, new tests or verification passes were run.

## Changed frontend files in this delivery

- `src/App.tsx`: removes the Calculation page import; redirects `/calculate` to `/attendance`.
- `src/pages/main/calculate.tsx`: replaces the old Calculation implementation with a redirect-only module, because a changed-files-only ZIP cannot delete an existing file.
- `src/components/layout.tsx`: removes the Calculate navigation item, calculation badge, polling and busy state; preserves request-review polling and retry banner.
- `src/api/attendance.ts`: removes saved calculation API functions, status types, notification event and dispatchers; retains the preview API and preview record type. Full-scope source breakdown fields can be null.
- `src/api/attendanceRequests.ts`, `src/api/fines.ts`: remove obsolete calculation status notification calls.
- `src/pages/main/attendance.tsx`: adds admin-only custom-scope preview, removes obsolete dispatcher and Calculation help-text reference.
- `src/components/custom-scope-preview.tsx`: new read-only dialog with semester-scoped import/source selection, cancellable preview request, results display and export; no save/edit/delete controls.
- `src/components/exportReport.tsx`: adds a read-only preview spreadsheet export using existing HTML escaping, spreadsheet formula protection and filename helpers.
- `CHANGES.md`: notes and remaining work.

## Decisions and remaining work

The preview uses the already-loaded import list and requires one semester; no routine refresh is triggered. Full-scope data comes from canonical results, while custom scopes are calculated temporarily. Existing calculation-source types remain for preview. The old `calculate.tsx` file can be physically removed in a future full-tree cleanup; the overlay replaces its content so it no longer contains the workflow. Calculation badge polling has been removed, but replacement version polling belongs to Phase 7 and is not implemented here.

The previous partial Phase 1–2 changes are unchanged except where Phase 3 directly modifies the same files. The full phase-by-phase report, removed/added endpoints, migrations and limitations are in `penalyze-backend/CHANGES.md`. Phases 4–10 remain outstanding; the old direct final-result and penalty mutation UI still exists. Do not deploy this as a finished redesign.

Overall status: 27% complete
