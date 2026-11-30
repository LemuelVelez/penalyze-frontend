import { useEffect, useRef, useState } from "react";
import { previewCalculationResults, type AttendanceImportRecord, type CalculationResultRecord, type CalculationSourceType } from "../api/attendance";
import { exportCalculationPreview } from "./exportReport";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "./ui/dialog";

const SOURCES: Array<{ value: CalculationSourceType; label: string }> = [
  { value: "imported", label: "Uploaded attendance" },
  { value: "manual", label: "Manual attendance" },
  { value: "zero_attendance", label: "Zero attendance" },
];

export default function CustomScopePreview({ schoolYearId, yearLabel, imports }: {
  schoolYearId: string; yearLabel: string; imports: AttendanceImportRecord[];
}) {
  const [open, setOpen] = useState(false);
  const [sourceTypes, setSourceTypes] = useState<CalculationSourceType[]>(SOURCES.map(source => source.value));
  const [importIds, setImportIds] = useState<string[]>([]);
  const [rows, setRows] = useState<CalculationResultRecord[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const availableImports = imports.filter(row => row.school_year_id === schoolYearId && row.status === "saved" && !row.deleted_at);
  const reset = () => {
    request.current?.abort(); request.current = null;
    setRows(null); setLoading(false); setError("");
  };
  useEffect(() => {
    request.current?.abort(); request.current = null;
    setImportIds([]); setRows(null); setLoading(false); setError("");
    return () => request.current?.abort();
  }, [schoolYearId]);
  async function preview() {
    reset();
    const controller = new AbortController(); request.current = controller;
    setLoading(true);
    try {
      const selected = importIds.filter(id => availableImports.some(row => row.id === id));
      if (sourceTypes.includes("imported") && selected.length !== importIds.length) throw new Error("An import is no longer available. Update the selection.");
      const result = await previewCalculationResults({ schoolYearId, sourceTypes,
        importIds: sourceTypes.includes("imported") ? selected : [], signal: controller.signal });
      if (!controller.signal.aborted) setRows(result);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Unable to generate preview.");
    } finally {
      if (request.current === controller) { request.current = null; setLoading(false); }
    }
  }
  return <Dialog open={open} onOpenChange={value => { setOpen(value); if (!value) reset(); }}>
    <DialogTrigger asChild><Button type="button" variant="outline" disabled={!schoolYearId}>Custom scope preview</Button></DialogTrigger>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-4xl">
      <DialogHeader><DialogTitle>Custom scope preview</DialogTitle><DialogDescription>{yearLabel} · Read-only. Results are never saved. Selecting no imports includes all saved imports.</DialogDescription></DialogHeader>
      <fieldset className="flex flex-wrap gap-4"><legend className="mb-2 font-semibold">Sources</legend>
        {SOURCES.map(source => <label key={source.value} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={sourceTypes.includes(source.value)} onChange={event => { reset(); setSourceTypes(current => event.target.checked ? [...current, source.value] : current.filter(value => value !== source.value)); }} />{source.label}</label>)}
      </fieldset>
      {sourceTypes.includes("imported") && <fieldset><legend className="mb-2 font-semibold">Imports</legend><div className="max-h-40 overflow-auto rounded-lg border p-2">
        {availableImports.map(row => <label key={row.id} className="flex gap-2 p-1 text-sm"><input type="checkbox" checked={importIds.includes(row.id)} onChange={event => { reset(); setImportIds(current => event.target.checked ? [...current, row.id] : current.filter(id => id !== row.id)); }} />{row.file_name}</label>)}
        {!availableImports.length && <p className="text-sm text-muted-foreground">No saved imports for this semester.</p>}
      </div></fieldset>}
      <div className="flex flex-wrap gap-2"><Button type="button" disabled={loading || !sourceTypes.length || !schoolYearId} onClick={() => void preview()}>{loading ? "Generating…" : "Generate preview"}</Button>
        {rows && <Button type="button" variant="outline" disabled={!rows.length} onClick={() => exportCalculationPreview(rows, yearLabel)}>Export</Button>}
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {rows && <><p className="text-sm text-muted-foreground">{rows.length.toLocaleString()} results · Not saved</p><div className="max-h-72 overflow-auto"><table className="w-full text-left text-sm"><thead><tr>{["Student ID", "Name", "College", "Attended", "Expected", "Absences", "Penalty"].map(label => <th key={label} className="p-2">{label}</th>)}</tr></thead><tbody>{rows.map(row => <tr key={row.id} className="border-t"><td className="p-2">{row.student_id}</td><td className="p-2">{row.name}</td><td className="p-2">{row.college ?? "—"}</td><td className="p-2">{row.attended_events}</td><td className="p-2">{row.expected_events}</td><td className="p-2">{row.total_absences}</td><td className="p-2">{row.prescribed_penalty ?? "—"}</td></tr>)}</tbody></table></div></>}
    </DialogContent>
  </Dialog>;
}
