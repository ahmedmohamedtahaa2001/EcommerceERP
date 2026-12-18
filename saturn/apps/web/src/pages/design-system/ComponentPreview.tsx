import { useState, type ReactNode } from "react";

import {
  AreaChart,
  Button,
  Card,
  CardHeader,
  Input,
  Modal,
  Segmented,
  Select,
  StatusPill,
  Table,
  Tag,
  TD,
  TH,
  THead,
  TR,
} from "../../components/ui";
import { useT } from "../../lib/i18n";
import { formatNumber } from "../../lib/format";
import { AlertTriangleIcon, CheckCircleIcon, LayoutDashboardIcon, PackageIcon, ShoppingCartIcon, SparklesIcon } from "../../layout/icons";
import type { ThemeName } from "../../design-system/themes";
import { SectionAnchor } from "./parts";

/** A fixed illustrative series for the chart preview; labelled "Sample data" on screen. */
const SAMPLE = Array.from({ length: 14 }, (_, i) => ({
  key: String(i + 1),
  value: Math.round(60 + 25 * Math.sin(i / 2.2) + i * 3),
  previous: Math.round(52 + 18 * Math.sin(i / 2.6 + 1) + i * 2),
}));

export function ComponentPreview() {
  const t = useT();
  return (
    <SectionAnchor id="components">
      <CardHeader
        id="components-title"
        eyebrow={t("ds.cmp.eyebrow")}
        title={t("ds.cmp.title")}
        hint={t("ds.cmp.hint")}
        className="mb-4"
      />
      <div className="grid grid-cols-1 gap-4 2xl:grid-cols-2">
        <ThemePane theme="light" />
        <ThemePane theme="dark" />
      </div>
    </SectionAnchor>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="eyebrow mb-2 text-ink-500">{title}</p>
      {children}
    </div>
  );
}

function ThemePane({ theme }: { theme: ThemeName }) {
  const t = useT();
  const [range, setRange] = useState<"week" | "month" | "quarter">("month");
  const [open, setOpen] = useState(false);

  return (
    <div
      data-theme={theme}
      className="min-w-0 rounded-xl bg-bg p-4 text-ink-900 shadow-[inset_0_0_0_1px_rgb(var(--color-ink-900)/0.08)] sm:p-5"
    >
      <p className="mb-4 flex items-center gap-2 text-body2 font-semibold">
        <span className="h-2.5 w-2.5 rounded-full bg-primary" aria-hidden="true" />
        {t(theme === "light" ? "ds.cmp.lightTheme" : "ds.cmp.darkTheme")}
      </p>

      <div className="flex flex-col gap-5">
        <Block title={t("ds.cmp.buttons")}>
          <div className="flex flex-wrap gap-2">
            <Button>{t("ds.cmp.save")}</Button>
            <Button variant="outlined">{t("ds.cmp.cancel")}</Button>
            <Button variant="ghost">{t("ds.cmp.details")}</Button>
            <Button variant="danger">{t("ds.cmp.delete")}</Button>
            <Button disabled>{t("ds.cmp.disabled")}</Button>
          </div>
        </Block>

        <Block title={t("ds.cmp.inputs")}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input label={t("ds.cmp.input.name")} placeholder={t("ds.cmp.input.placeholder")} />
            <Input
              label={t("ds.cmp.input.name")}
              defaultValue={t("ds.cmp.row.customer1")}
              className="!border-primary ring-4 ring-primary/15"
            />
            <Input label={t("ds.cmp.input.phone")} defaultValue="+20 100 12" error={t("ds.cmp.input.phoneError")} />
            <Input label={t("ds.cmp.input.disabled")} disabled defaultValue={t("ds.cmp.row.customer2")} />
            <Select
              label={t("ds.cmp.select")}
              defaultValue="cairo"
              options={[
                { value: "cairo", label: t("ds.cmp.select.cairo") },
                { value: "giza", label: t("ds.cmp.select.giza") },
              ]}
            />
            <div className="flex flex-col gap-1">
              <span className="text-body2 font-semibold text-ink-800">{t("ds.cmp.segmented")}</span>
              <Segmented
                ariaLabel={t("ds.cmp.segmented")}
                value={range}
                onChange={setRange}
                options={[
                  { value: "week", label: t("ds.cmp.week") },
                  { value: "month", label: t("ds.cmp.month") },
                  { value: "quarter", label: t("ds.cmp.quarter") },
                ]}
              />
            </div>
          </div>
        </Block>

        <Block title={t("ds.cmp.cards")}>
          <div className="grid grid-cols-2 gap-3">
            <Card className="p-3 text-small">{t("ds.cmp.card.panel")}</Card>
            <Card variant="hero" className="p-3 text-small font-semibold">{t("ds.cmp.card.hero")}</Card>
            <Card variant="sunken" className="p-3 text-small text-ink-600">{t("ds.cmp.card.sunken")}</Card>
            <Card variant="alert" className="p-3 ps-4 text-small">{t("ds.cmp.card.alert")}</Card>
          </div>
        </Block>

        <Block title={t("ds.cmp.badges")}>
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill kind={{ type: "order", status: "delivered" }} />
            <StatusPill kind={{ type: "order", status: "shipped" }} />
            <StatusPill kind={{ type: "order", status: "cancelled" }} />
            <Tag tone="success">{t("ds.cmp.badge.success")}</Tag>
            <Tag tone="warning">{t("ds.cmp.badge.warning")}</Tag>
            <Tag tone="alert">{t("ds.cmp.badge.error")}</Tag>
            <Tag tone="info">{t("ds.cmp.badge.info")}</Tag>
            <span className="inline-flex items-center gap-1 rounded-pill bg-pending-light px-2 py-0.5 text-caption font-medium text-pending-dark ring-1 ring-inset ring-pending-border">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 7v5l3 2" />
              </svg>
              {t("ds.cmp.badge.pending")}
            </span>
            <span className="inline-flex items-center gap-1 rounded-pill bg-premium-light px-2 py-0.5 text-caption font-semibold text-premium ring-1 ring-inset ring-premium-accent/40">
              <span aria-hidden="true">★</span>
              {t("ds.cmp.badge.premium")}
            </span>
            <span className="inline-flex items-center gap-1 rounded-pill bg-ai-light px-2 py-0.5 text-caption font-semibold text-ai ring-1 ring-inset ring-ai-border">
              <SparklesIcon size={12} />
              {t("ds.cmp.badge.ai")}
            </span>
          </div>
        </Block>

        <Block title={t("ds.cmp.table")}>
          <div className="overflow-x-auto rounded-lg bg-surface shadow-sm">
            <Table ariaLabel={t("ds.cmp.table")}>
              <THead>
                <tr>
                  <TH>{t("ds.cmp.col.order")}</TH>
                  <TH>{t("ds.cmp.col.customer")}</TH>
                  <TH>{t("ds.cmp.col.status")}</TH>
                </tr>
              </THead>
              <tbody>
                <TR>
                  <TD className="font-semibold text-primary">#1012</TD>
                  <TD>{t("ds.cmp.row.customer1")}</TD>
                  <TD><StatusPill kind={{ type: "order", status: "pending" }} /></TD>
                </TR>
                <TR className="bg-surface-selected">
                  <TD className="font-semibold text-primary">#1011</TD>
                  <TD>
                    {t("ds.cmp.row.customer2")}
                    <span className="block text-caption text-ink-500">{t("ds.cmp.selected")}</span>
                  </TD>
                  <TD><StatusPill kind={{ type: "order", status: "shipped" }} /></TD>
                </TR>
                <TR>
                  <TD className="font-semibold text-primary">#1010</TD>
                  <TD>{t("ds.cmp.row.customer3")}</TD>
                  <TD><StatusPill kind={{ type: "order", status: "delivered" }} /></TD>
                </TR>
              </tbody>
            </Table>
          </div>
        </Block>

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <Block title={t("ds.cmp.nav")}>
            <nav aria-label={t("ds.cmp.nav")} className="relative rounded-lg bg-shell p-2 text-shell-fg">
              {[
                { key: "ds.cmp.nav.dashboard", icon: <LayoutDashboardIcon size={16} />, active: false },
                { key: "ds.cmp.nav.orders", icon: <ShoppingCartIcon size={16} />, active: true },
                { key: "ds.cmp.nav.products", icon: <PackageIcon size={16} />, active: false },
              ].map((item) => (
                <span
                  key={item.key}
                  aria-current={item.active ? "page" : undefined}
                  className={`relative flex items-center gap-2.5 rounded-md px-3 py-2 text-small ${
                    item.active ? "bg-shell-raised font-medium text-shell-fg" : "text-shell-muted"
                  }`}
                >
                  {item.active ? <span className="absolute inset-y-1.5 -start-1 w-[3px] rounded-pill bg-shell-indicator" aria-hidden="true" /> : null}
                  {item.icon}
                  {t(item.key)}
                </span>
              ))}
            </nav>
          </Block>

          <Block title={t("ds.cmp.tooltip")}>
            <div className="flex h-full flex-col items-start gap-3">
              <span className="relative rounded-md bg-surface-inverse px-2.5 py-1.5 text-caption font-medium text-on-inverse shadow-lg">
                {t("ds.cmp.tooltipText")}
              </span>
              <Button variant="outlined" onClick={() => setOpen(true)}>
                {t("ds.cmp.modal.open")}
              </Button>
            </div>
          </Block>
        </div>

        <Block title={t("ds.cmp.banner")}>
          <div className="flex flex-col gap-2">
            {(
              [
                ["info", "ds.cmp.banner.info", <CheckCircleIcon key="i" size={16} />],
                ["warning", "ds.cmp.banner.warning", <AlertTriangleIcon key="w" size={16} />],
                ["alert", "ds.cmp.banner.error", <AlertTriangleIcon key="e" size={16} />],
              ] as const
            ).map(([tone, key, icon]) => (
              <p
                key={key}
                role="status"
                className={`flex items-start gap-2 rounded-lg px-3 py-2.5 text-small ring-1 ring-inset ${
                  tone === "info"
                    ? "bg-info-light text-info-dark ring-info-border"
                    : tone === "warning"
                      ? "bg-warning-light text-warning-dark ring-warning-border"
                      : "bg-alert-light text-alert-dark ring-alert-border"
                }`}
              >
                <span className={`mt-px shrink-0 ${tone === "info" ? "text-info" : tone === "warning" ? "text-warning" : "text-alert"}`}>{icon}</span>
                {t(key)}
              </p>
            ))}
          </div>
        </Block>

        <Block title={t("ds.cmp.chart")}>
          <Card className="p-4">
            <div className="mb-2 flex justify-end">
              <Tag tone="neutral">{t("ds.cmp.sample")}</Tag>
            </div>
            <AreaChart
              points={SAMPLE}
              height={150}
              ariaLabel={t("ds.cmp.chart.aria")}
              formatKey={(k) => t("ds.cmp.chart.day", { n: formatNumber(Number(k)) })}
              formatValue={(v) => formatNumber(v)}
              currentLabel={t("ds.cmp.chart.current")}
              previousLabel={t("ds.cmp.chart.previous")}
            />
          </Card>
        </Block>
      </div>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={t("ds.cmp.modal.title")}
        footer={
          <Button variant="outlined" onClick={() => setOpen(false)}>
            {t("ds.cmp.modal.close")}
          </Button>
        }
      >
        <p className="text-body2 text-ink-700">{t("ds.cmp.modal.body")}</p>
      </Modal>
    </div>
  );
}
