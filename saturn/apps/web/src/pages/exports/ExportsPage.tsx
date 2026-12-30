import { useApprovedPolicy, useCan } from "../../lib/auth/use-can";
import { useState } from "react";

import { Button, Card, PageHeader, useToast } from "../../components/ui";
import { problemMessage } from "../../lib/api/problem-message";
import {
  downloadExport,
  EXPORT_RESOURCES,
  type ExportResource,
  saveBlob,
} from "../../lib/api/exports";
import { useT } from "../../lib/i18n";


export function ExportsPage() {
  const t = useT();
  const toast = useToast();
  const approved = useApprovedPolicy();
  const mayCustomers = useCan("customers:export");
  const mayOrders = useCan("orders:export");
  const [busy, setBusy] = useState<ExportResource | null>(null);

  const download = async (resource: ExportResource) => {
    setBusy(resource);
    try {
      const { blob, filename } = await downloadExport(resource);
      saveBlob(blob, filename);
    } catch (error) {
      toast.showToast("error", problemMessage(error, t("exports.failed")));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-content flex-col gap-4">
      <PageHeader
        title={t("exports.title")}
        description={t("exports.description")}
      />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {EXPORT_RESOURCES.filter((r) => !approved || (r === "customers" ? mayCustomers : r === "orders" ? mayOrders : true)).map((resource) => (
          <Card key={resource}>
            <h2 className="text-subtitle1 font-semibold text-ink-900">
              {t(`exports.${resource}.title`)}
            </h2>
            <p className="mt-1 text-body2 text-ink-700">
              {t(`exports.${resource}.body`)}
            </p>
            <div className="mt-4 flex justify-end">
              <Button
                variant="outlined"
                loading={busy === resource}
                disabled={busy !== null && busy !== resource}
                onClick={() => void download(resource)}
              >
                {t("exports.download")}
              </Button>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
