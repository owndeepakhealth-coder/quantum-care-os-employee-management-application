"use client";
import { useState } from "react";
import { Loader2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAction } from "@/hooks/use-action";
import { commitImportAction, previewImportAction } from "@/actions/patients";

type Row = { line: number; status: string; name: string; message: string };
type Res = { line: number; name: string; result: string; message: string };

export function ImportClient() {
  const [csv, setCsv] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [results, setResults] = useState<Res[] | null>(null);
  const preview = useAction(previewImportAction, { onSuccess: (d) => { setRows(d); setResults(null); }, refresh: false });
  const commit = useAction(commitImportAction, { onSuccess: (d) => setResults(d as Res[]), success: "Import finished" });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Input type="file" accept=".csv,text/csv" className="max-w-xs" onChange={async (e) => { const f = e.target.files?.[0]; if (f) { setCsv(await f.text()); setRows(null); } }} aria-label="CSV file" />
        <Button variant="link" asChild><a href="/api/import/template">Download template</a></Button>
      </div>
      <Textarea value={csv} onChange={(e) => { setCsv(e.target.value); setRows(null); }} rows={8} placeholder="…or paste CSV here" className="font-mono text-xs" aria-label="CSV content" />
      <div className="flex gap-2">
        <Button variant="outline" disabled={!csv.trim() || preview.pending} onClick={() => preview.run(csv)}>{preview.pending && <Loader2 className="animate-spin" />}Validate &amp; preview</Button>
        {rows && <Button disabled={commit.pending || !rows.some((r) => r.status !== "error")} onClick={() => commit.run(csv)}>{commit.pending ? <Loader2 className="animate-spin" /> : <Upload />}Import {rows.filter((r) => r.status === "ok").length} new · {rows.filter((r) => r.status === "duplicate").length} to review</Button>}
      </div>
      {(results ?? rows) && (
        <Table>
          <TableHeader><TableRow><TableHead>Line</TableHead><TableHead>Name</TableHead><TableHead>Status</TableHead><TableHead>Details</TableHead></TableRow></TableHeader>
          <TableBody>{(results ?? rows)!.map((r) => {
            const st = "result" in r ? r.result : r.status;
            return <TableRow key={r.line}><TableCell className="tabular">{r.line}</TableCell><TableCell>{r.name}</TableCell><TableCell><Badge variant={st === "ok" || st === "created" ? "success" : st === "duplicate" || st === "review" ? "warning" : "destructive"}>{st}</Badge></TableCell><TableCell className="text-xs">{r.message}</TableCell></TableRow>;
          })}</TableBody>
        </Table>
      )}
    </div>
  );
}
