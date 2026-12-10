import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { CSSProperties, ReactNode } from "react";
import { Activity, Clock, LayoutGrid, TriangleAlert, type LucideIcon } from "lucide-react";
import { BarChart } from "../../components/dashboard/bar-chart";
import { AlertsList } from "../../components/dashboard/alerts-list";
import { FoldSection } from "../../components/dashboard/fold-section";
import { ModuleFigures } from "../../components/dashboard/module-figures";
import { LiveRefresh } from "../../components/dashboard/live-refresh";
import { loadDashboard } from "../../server/dashboard-data";
import type { DashboardView } from "../../server/dashboard";
import { resolveViewer } from "../../server/viewer";

export const metadata: Metadata = { title: "Dashboard" };
export const dynamic = "force-dynamic";

const link = "font-medium text-accent underline-offset-4 hover:underline";
const TONE: Record<DashboardView["headline"]["tone"], string> = {
  ok: "bg-success-soft",
  info: "bg-surface border border-border",
  warning: "bg-warning-soft",
  error: "bg-danger-soft text-danger-soft-foreground",
};

function Kpi({ icon: Icon, label, value, sub, tone, ring }: { icon: LucideIcon; label: string; value: string; sub: string; tone?: "success" | "warning" | "danger"; ring?: number }) {
  return (
    <div className={`kpi${tone === undefined ? "" : ` kpi-${tone}`}`}>
      <span className="kpi-tile">
        <Icon aria-hidden className="size-5" />
      </span>
      <div className="min-w-0">
        <p className="stat-label">{label}</p>
        <p className="kpi-value">{value}</p>
        <p className="stat-sub">{sub}</p>
      </div>
      {ring === undefined ? null : (
        <span className="kpi-ring" role="img" aria-label={`${ring}%`} style={{ "--kpi-ring": `${ring}%` } as CSSProperties}>
          {ring}%
        </span>
      )}
    </div>
  );
}

/** `guard` marks a part no customization may hide or restyle: what needs the visitor's attention. */
function Section({ id, title, guard = false, children }: { id: string; title: string; guard?: boolean; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-heading`} data-guard={guard ? "" : undefined} className="flex flex-col gap-3">
      <h2 id={`${id}-heading`} className="text-lg font-semibold tracking-tight">
        {title}
      </h2>
      {children}
    </section>
  );
}

export default async function DashboardPage() {
  const viewer = await resolveViewer(await headers());
  if (viewer === null) redirect("/login");
  const view = await loadDashboard(viewer);

  if (view.empty) {
    return (
      <div className="flex max-w-xl flex-col gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
        <p className="text-muted">
          No modules are installed yet. Modules add pages to this sidebar and report their figures here.
          {viewer.canWrite ? (
            <>
              {" "}
              Install the first one from the{" "}
              <Link className={link} href="/apps">
                Apps
              </Link>{" "}
              screen.
            </>
          ) : null}
        </p>
      </div>
    );
  }

  if (view.hidden) {
    return (
      <div className="flex max-w-xl flex-col gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
        <p className="text-muted">Nothing to show you yet. The enabled modules report only to people who hold their permissions.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-3">
        <div className="page-header">
          <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
          <div className="page-header-tools">
            <LiveRefresh />
          </div>
        </div>
        <p role="status" className={`max-w-xl rounded-md px-3 py-2 text-sm font-medium ${TONE[view.headline.tone]}`}>
          {view.headline.text}
        </p>
      </div>

      <div className="kpi-grid" aria-label="Summary">
        <Kpi icon={TriangleAlert} label="Open alerts" value={String(view.alerts.length)} sub={`${view.alerts.filter((alert) => alert.act !== null).length} need action`} tone={view.alerts.length === 0 ? "success" : "warning"} />
        {view.platform === null ? null : (
          <Kpi
            icon={LayoutGrid}
            label="Apps enabled"
            value={`${view.platform.enabled} of ${view.platform.enabled + view.platform.disabled}`}
            sub={`${view.platform.disabled} disabled`}
            ring={Math.round((view.platform.enabled / Math.max(1, view.platform.enabled + view.platform.disabled)) * 100)}
          />
        )}
        {view.platform === null ? null : <Kpi icon={Clock} label="Jobs queued" value={String(view.platform.queued)} sub={`${view.platform.running} running`} />}
        <Kpi icon={Activity} label="Modules reporting" value={String(view.modules.length)} sub={view.silent.length === 0 ? "all report here" : `${view.silent.length} not reporting`} tone={view.silent.length === 0 ? "success" : "warning"} />
      </div>

      {view.alerts.length === 0 ? null : (
        <Section id="alerts" title="Needs attention" guard>
          <AlertsList alerts={view.alerts} />
        </Section>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-3">
        <div className="min-w-0 lg:col-span-2">
      {view.charts.length === 0 ? null : (
          <FoldSection id="charts" title="Charts">
            <div className="flex flex-col gap-4">
              {view.charts.map((chart) => (
                <BarChart key={chart.key} chart={chart} />
              ))}
            </div>
          </FoldSection>
        )}
        </div>
        {view.platform === null ? null : (
          <section aria-labelledby="activity-heading" className="card-raised flex flex-col gap-3 rounded-lg border border-border bg-surface p-5">
            <h2 id="activity-heading" className="text-lg font-semibold tracking-tight">
              Recent activity
            </h2>
            {view.activity.length === 0 ? (
              <p className="text-sm text-muted">No activity yet.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border">
                {view.activity.map((entry, index) => (
                  <li key={index} className="flex flex-col gap-0.5 py-2 text-sm first:pt-0 last:pb-0">
                    <Link className={`${link} break-all`} href={entry.href}>
                      {entry.text}
                    </Link>
                    <span className="text-xs text-muted">{entry.when}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>

      {view.modules.length === 0 ? null : (
        <FoldSection id="figures" title="Modules">
          <ModuleFigures modules={view.modules} />
        </FoldSection>
      )}

      {view.silent.length === 0 ? null : (
        <p className="max-w-2xl text-sm text-muted">
          Not reporting to the dashboard: {view.silent.join(", ")}. A module opts in by declaring a <code>dashboard</code> in its manifest.
        </p>
      )}

    </div>
  );
}
