/**
 * Shared marks for the playoff race (SPEC §3.7): the clinch chip on
 * /standings and on /playoffs. Display only — a team marked "out" still plays
 * out the regular season; only the seeding eliminates anyone (§9.1).
 */
import type { ClinchStatus } from "@league/engine";

export const CLINCH_LABEL: Record<Exclude<ClinchStatus, "alive">, string> = {
  top_seed: "Clinched the No. 1 seed",
  bye: "Clinched a bye",
  playoffs: "Clinched a playoff place",
  out: "Out of the playoff race",
};

export function ClinchChip({ status }: { status: ClinchStatus | undefined }) {
  if (!status || status === "alive") return null;
  const tone =
    status === "out"
      ? "bg-[rgba(138,59,48,0.08)] text-danger"
      : status === "playoffs"
        ? "bg-accent-soft text-accent"
        : "bg-[rgba(47,93,52,0.16)] text-accent";
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${tone}`}>
      {CLINCH_LABEL[status]}
    </span>
  );
}
