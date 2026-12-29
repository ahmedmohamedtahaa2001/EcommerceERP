import type { ReturnDetail } from "../../lib/api/returns";

/** The units still to decide: all of them, or only those that went for repair. */
export function openUnits(detail: Pick<ReturnDetail, "lines" | "inspections">) {
  const afterRepair = detail.inspections.length > 0;
  const lines = detail.lines
    .map((line) => {
      const open = detail.inspections
        .filter((i) => i.orderLineId === line.orderLineId)
        .reduce((n, i) => n + (i.afterRepair ? -i.quantity : i.outcome === "needs_repair" ? i.quantity : 0), 0);
      return { ...line, open: afterRepair ? open : line.quantity };
    })
    .filter((line) => line.open > 0);
  return { afterRepair, lines };
}
