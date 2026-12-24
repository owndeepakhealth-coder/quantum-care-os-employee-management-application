import { load, perms } from "@/server/page";
import { getWallet, ledgerFor } from "@/server/services/rewards";
import { listRedemptions, monthlyBudgetUsage } from "@/server/services/redemptions";
import { getSettings } from "@/server/settings";
import { lookups } from "@/server/services/lookups";
import { PageHeader, StatCard, StatusBadge, TabLinks, EmptyState, Meter } from "@/components/common";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FormDialog, ActionButton } from "@/components/form-dialog";
import { LedgerVerify } from "@/components/wallet/ledger-verify";
import { adjustmentForm, approveForm, clarificationResponseForm, clarifyForm, failedForm, paidForm, processingForm, redeemForm, rejectForm, startReviewAction } from "@/actions/misc";
import { Clock, Coins, Hourglass, IndianRupee, Lock, Wallet, CheckCircle2, Banknote } from "lucide-react";
import { fmtDate, fmtDateTime, toLocalInput } from "@/lib/time";
import { num, rupees } from "@/lib/format";
import { randomUUID } from "node:crypto";

export const metadata = { title: "Reward Wallet" };

const METHODS = [{ value: "upi", label: "UPI" }, { value: "bank_transfer", label: "Bank transfer" }, { value: "payroll", label: "Payroll" }, { value: "cash", label: "Cash" }, { value: "cheque", label: "Cheque" }];

export default async function WalletPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { actor, data } = await load(async (tx, actor) => {
    const p = await perms(tx, actor, ["rewards.redeem", "rewards.approve_redemptions", "rewards.adjust"]);
    const settings = await getSettings(tx);
    return {
      p, settings,
      wallet: await getWallet(tx, actor.id),
      ledger: await ledgerFor(tx, actor.id, 100),
      mine: await listRedemptions(tx, actor, "mine"),
      all: p["rewards.approve_redemptions"] ? await listRedemptions(tx, actor, "all") : [],
      budget: p["rewards.approve_redemptions"] ? await monthlyBudgetUsage(tx) : null,
      staff: (await lookups(tx)).staff,
    };
  });
  const admin = data.p["rewards.approve_redemptions"];
  const tab = (await searchParams).tab ?? (actor.role === "super_admin" ? "approvals" : "wallet");
  const w = data.wallet;
  const pv = data.settings.rewards.paisePerPoint;
  const sum = (s: string[]) => data.mine.filter((r) => s.includes(r.status)).reduce((a, r) => a + r.amountPaise, 0);
  const tabs: [string, string, number?][] = [["wallet", "My wallet"], ["ledger", "Points ledger"]];
  if (admin) tabs.push(["approvals", "Redemption approvals", data.all.filter((r) => ["requested", "under_review", "approved", "processing", "failed"].includes(r.status)).length]);
  return (
    <>
      <PageHeader title="Reward wallet" description={`Points are earned for verified, timely, documented patient care. Conversion: 100 points = ${rupees(100 * pv)}. Payouts are recorded manually by the Super Admin — this app never transfers money or stores bank details.`} />
      <TabLinks active={tab} base="/wallet" tabs={tabs} />
      {tab === "wallet" && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <StatCard label="Available (approved) points" value={num(w.availablePoints)} icon={Coins} tone="success" hint={`Cash value ${rupees(w.availablePoints * pv)}`} />
            <StatCard label="Pending verification" value={num(w.pendingPoints)} icon={Hourglass} hint="Awaiting team leader review" />
            <StatCard label="Reserved for requests" value={num(w.reservedPoints)} icon={Lock} hint={rupees(w.reservedPoints * pv)} />
            <StatCard label="Redeemed (paid)" value={num(w.redeemedPoints)} icon={CheckCircle2} hint={rupees(w.redeemedPoints * pv)} />
            <StatCard label="Lifetime points" value={num(w.lifetimePoints)} icon={Wallet} hint="All confirmed points ever earned" />
            <StatCard label="Pending payout requests" value={rupees(sum(["requested", "under_review"]))} icon={Clock} />
            <StatCard label="Approved payouts" value={rupees(sum(["approved", "processing"]))} icon={IndianRupee} />
            <StatCard label="Completed payouts" value={rupees(sum(["paid"]))} icon={Banknote} tone="success" />
          </div>
          {data.p["rewards.redeem"] && (
            <Card>
              <CardHeader><CardTitle>Request a cash redemption</CardTitle><CardDescription>Minimum {num(data.settings.rewards.minRedemptionPoints)} points ({rupees(data.settings.rewards.minRedemptionPoints * pv)}). The points are reserved immediately so they cannot be spent twice.</CardDescription></CardHeader>
              <CardContent className="flex flex-wrap items-center gap-3">
                <p className="text-sm">Eligible now: <span className="font-semibold text-success">{rupees(w.availablePoints * pv)}</span></p>
                <FormDialog trigger={<Button disabled={w.availablePoints < data.settings.rewards.minRedemptionPoints}><IndianRupee />Request redemption</Button>} title="Request redemption" description={`Available: ${num(w.availablePoints)} points = ${rupees(w.availablePoints * pv)}`} action={redeemForm} submitLabel="Submit request"
                  fields={[{ name: "amountRupees", label: "Amount (₹)", type: "number", required: true, min: 1, step: "1", defaultValue: String(Math.floor((w.availablePoints * pv) / 100)) }, { name: "note", label: "Note for the approver", type: "textarea" }, { name: "idempotencyKey", label: "Request reference", type: "hidden", defaultValue: randomUUID() }]} />
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader><CardTitle>My redemption requests</CardTitle></CardHeader>
            <CardContent>
              {data.mine.length ? (
                <div className="space-y-3">
                  {data.mine.map((r) => (
                    <div key={r.id} className="rounded-lg border p-3 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">{r.requestCode} · {rupees(r.amountPaise)} ({num(r.points)} pts)</span><StatusBadge status={r.status} /></div>
                      <p className="text-xs text-muted-foreground">Requested {fmtDateTime(r.requestedAt)}{r.payouts.find((p) => p.status === "paid") ? ` · Paid ${fmtDate(r.payouts.find((p) => p.status === "paid")!.paidAt)} · ref ${r.payouts.find((p) => p.status === "paid")!.paymentReference}` : ""}</p>
                      {r.rejectionReason && <p className="mt-1 text-xs text-destructive">Reason: {r.rejectionReason}</p>}
                      {r.clarificationRequest && (
                        <Alert variant="warning" className="mt-2"><AlertDescription><p><span className="font-medium">Clarification requested:</span> {r.clarificationRequest}</p>{r.clarificationResponse ? <p>Your response: {r.clarificationResponse}</p> : <FormDialog trigger={<Button size="sm" variant="outline" className="mt-1">Respond</Button>} title="Respond to clarification" action={clarificationResponseForm.bind(null, r.id)} fields={[{ name: "response", label: "Response", type: "textarea", required: true }]} />}</AlertDescription></Alert>
                      )}
                      <ol className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">{r.history.map((h) => <li key={h.id}>{h.toStatus.replace("_", " ")} · {fmtDate(h.createdAt)}</li>)}</ol>
                    </div>
                  ))}
                </div>
              ) : <EmptyState title="No redemption requests yet" />}
            </CardContent>
          </Card>
        </div>
      )}
      {tab === "ledger" && (
        <Card className="py-0">
          <Table>
            <TableHeader><TableRow><TableHead>#</TableHead><TableHead>When</TableHead><TableHead>Entry</TableHead><TableHead>Reason</TableHead><TableHead className="text-right">Points</TableHead><TableHead className="hidden xl:table-cell">Hash</TableHead></TableRow></TableHeader>
            <TableBody>
              {data.ledger.map((l) => (
                <TableRow key={l.id}>
                  <TableCell className="tabular text-xs">{l.seq}</TableCell>
                  <TableCell className="text-xs whitespace-nowrap">{fmtDateTime(l.createdAt)}</TableCell>
                  <TableCell><StatusBadge status={l.entryType === "award_confirmed" || l.entryType === "confirm_pending" || l.entryType === "appeal_award" ? "approved" : l.entryType === "award_pending" ? "pending" : l.entryType === "reject_pending" ? "rejected" : "secondary"} label={l.entryType.replace(/_/g, " ")} /></TableCell>
                  <TableCell className="max-w-96 text-xs">{l.reason}</TableCell>
                  <TableCell className="text-right tabular font-medium">{l.entryType === "reject_pending" || l.entryType === "reserve" || l.entryType === "redeem" ? "−" : l.points < 0 ? "" : "+"}{l.points}</TableCell>
                  <TableCell className="hidden font-mono text-[10px] text-muted-foreground xl:table-cell">{l.hash.slice(0, 12)}…</TableCell>
                </TableRow>
              ))}
              {!data.ledger.length && <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground">No ledger entries yet.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </Card>
      )}
      {tab === "approvals" && admin && (
        <div className="space-y-6">
          <div className="grid gap-4 lg:grid-cols-3">
            <Card><CardHeader><CardTitle>Monthly reward budget</CardTitle></CardHeader><CardContent className="space-y-1"><Meter value={data.budget!.budgetPaise ? data.budget!.usedPaise / data.budget!.budgetPaise : null} label="Budget" /><p className="text-xs text-muted-foreground">{rupees(data.budget!.usedPaise)} of {rupees(data.budget!.budgetPaise)} committed this month</p></CardContent></Card>
            <Card><CardHeader><CardTitle>Ledger integrity</CardTitle><CardDescription>Recomputes every hash chain and wallet balance</CardDescription></CardHeader><CardContent><LedgerVerify /></CardContent></Card>
            {data.p["rewards.adjust"] && <Card><CardHeader><CardTitle>Manual adjustment</CardTitle><CardDescription>Documented, append-only correction</CardDescription></CardHeader><CardContent><FormDialog trigger={<Button variant="outline">Post adjustment</Button>} title="Manual ledger adjustment" description="Positive or negative whole points. Recorded permanently with your name and reason." action={adjustmentForm} fields={[{ name: "employeeId", label: "Employee", type: "select", required: true, options: data.staff.filter((s) => s.role !== "super_admin").map((s) => ({ value: s.id, label: s.name })) }, { name: "points", label: "Points (e.g. 25 or -25)", type: "number", required: true }, { name: "reason", label: "Reason", type: "textarea", required: true }, { name: "requestId", label: "Reference", type: "hidden", defaultValue: randomUUID() }]} /></CardContent></Card>}
          </div>
          <Card className="py-0">
            <Table>
              <TableHeader><TableRow><TableHead>Request</TableHead><TableHead>Employee</TableHead><TableHead className="text-right">Amount</TableHead><TableHead>Status</TableHead><TableHead>Details</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
              <TableBody>
                {data.all.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell><span className="font-medium">{r.requestCode}</span><span className="block text-xs text-muted-foreground">{fmtDateTime(r.requestedAt)}</span></TableCell>
                    <TableCell>{r.employeeName}</TableCell>
                    <TableCell className="text-right tabular">{rupees(r.amountPaise)}<span className="block text-xs text-muted-foreground">{num(r.points)} pts @ {r.ratePaisePerPoint}p</span></TableCell>
                    <TableCell><StatusBadge status={r.status} /></TableCell>
                    <TableCell className="max-w-64 text-xs text-muted-foreground">{r.employeeNote}{r.clarificationRequest && <span className="block">Q: {r.clarificationRequest}</span>}{r.clarificationResponse && <span className="block">A: {r.clarificationResponse}</span>}{r.payouts.filter((p) => p.status === "paid").map((p) => <span key={p.id} className="block">Paid {fmtDate(p.paidAt)} · {p.method} · {p.paymentReference}</span>)}</TableCell>
                    <TableCell className="text-right">
                      {r.employeeId !== actor.id && (
                        <div className="flex flex-wrap justify-end gap-1">
                          {r.status === "requested" && <ActionButton action={startReviewAction.bind(null, r.id)} variant="ghost">Review</ActionButton>}
                          {["requested", "under_review"].includes(r.status) && <>
                            <FormDialog trigger={<Button size="sm" variant="ghost">Clarify</Button>} title={`Request clarification · ${r.requestCode}`} action={clarifyForm.bind(null, r.id)} fields={[{ name: "question", label: "Question for the employee", type: "textarea", required: true }]} />
                            <FormDialog trigger={<Button size="sm" variant="success">Approve</Button>} title={`Approve ${r.requestCode} · ${rupees(r.amountPaise)}`} action={approveForm.bind(null, r.id)} submitLabel="Approve" fields={[{ name: "note", label: "Note", type: "textarea" }, { name: "overrideBudget", label: "Override monthly budget (document reason in note)", type: "checkbox", wide: true }]} />
                          </>}
                          {["approved", "failed"].includes(r.status) && <FormDialog trigger={<Button size="sm" variant="outline">Processing</Button>} title="Mark payout as processing" action={processingForm.bind(null, r.id)} fields={[{ name: "method", label: "Payment method", type: "select", required: true, options: METHODS }]} />}
                          {["approved", "processing"].includes(r.status) && <FormDialog trigger={<Button size="sm" variant="success">Mark paid</Button>} title={`Record payment · ${r.requestCode}`} description="Record the payment you made outside this application." action={paidForm.bind(null, r.id)} submitLabel="Record payment" fields={[{ name: "method", label: "Payment method", type: "select", required: true, options: METHODS }, { name: "paymentReference", label: "Payment reference / UTR", required: true }, { name: "paidAt", label: "Paid at", type: "datetime", required: true, defaultValue: toLocalInput(new Date()) }]} />}
                          {r.status === "processing" && <FormDialog destructive trigger={<Button size="sm" variant="ghost">Failed</Button>} title="Mark payment failed" action={failedForm.bind(null, r.id)} fields={[{ name: "reason", label: "Failure reason", type: "textarea", required: true }]} />}
                          {["requested", "under_review", "approved", "failed"].includes(r.status) && <FormDialog destructive trigger={<Button size="sm" variant="ghost" className="text-destructive">Reject</Button>} title={`Reject ${r.requestCode}`} description="Reserved points are released back to the employee." action={rejectForm.bind(null, r.id)} submitLabel="Reject" fields={[{ name: "reason", label: "Reason (shared with employee)", type: "textarea", required: true }]} />}
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
                {!data.all.length && <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground">No redemption requests.</TableCell></TableRow>}
              </TableBody>
            </Table>
          </Card>
        </div>
      )}
    </>
  );
}
