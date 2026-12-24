"use client";
import { ActionButton } from "@/components/form-dialog";
import { verifyMetricAction } from "@/actions/patients";

export function VerifyMetricButton({ id }: { id: string }) {
  return <ActionButton action={() => verifyMetricAction(id)} variant="ghost" confirm="Mark this reading as clinically verified?">Verify</ActionButton>;
}
