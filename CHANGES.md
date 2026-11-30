# Penalyze — incremental frontend patch (Phases 1–2)

**Status: incomplete, not ready for deployment.** This archive contains only changed files, under the original repository directory names. Overlay them on the original projects. No builds, tests, new tests or verification passes were run, as requested. The accompanying backend `CHANGES.md` contains the full 10-phase status report, endpoint/migration list, decisions and limitations.

## Changed files

- `src/pages/main/attendance.tsx`: removed the redundant calculation progress step; maps legacy calculation checkpoint progress to penalty refresh.
- `src/pages/main/events.tsx`: removed the calculation step from exemption-save progress and adjusted the progress indices.
- `src/pages/main/masterlist.tsx`: removed calculation from rebuild stage grouping; maps an old checkpoint to the penalty stage.

## Not yet implemented

The existing Calculation page, route, badge and polling have not been removed. The read-only scope preview dialog, maintenance page, source-only edit actions, adjustments, pagination, caching and version polling are not implemented. The Calculation workflow can show stale results when paired with the new backend; this is an intermediate patch, not a production-ready release. No frontend endpoints were added or removed.

Overall status: 17% complete
