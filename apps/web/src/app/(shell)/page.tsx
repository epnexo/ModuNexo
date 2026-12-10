import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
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

      <div className="stats" aria-label="Summary">
        <div className={`kpi ${view.alerts.length === 0 ? "kpi-success" : "kpi-warning"}`}>
          <div>
            <p className="stat-label">Open alerts</p>
            <p className="text-2xl font-bold leading-tight">{view.alerts.length}</p>
            <p className="stat-sub">{view.alerts.filter((alert) => alert.act !== null).length} need action</p>
          </div>
        </div>
        <div className="kpi">
          <div>
            <p className="stat-label">Modules reporting</p>
            <p className="text-2xl font-bold leading-tight">{view.modules.length}</p>
            <p className="stat-sub">{view.silent.length === 0 ? "all report here" : `${view.silent.length} not reporting`}</p>
          </div>
        </div>
      </div>

      {view.alerts.length === 0 ? null : (
        <Section id="alerts" title="Needs attention" guard>
          <AlertsList alerts={view.alerts} />
        </Section>
      )}

      {view.charts.length === 0 ? null : (
        <FoldSection id="charts" title="Charts">
          <div className="flex flex-col gap-4">
            {view.charts.map((chart) => (
              <BarChart key={chart.key} chart={chart} />
            ))}
          </div>
        </FoldSection>
      )}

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

      {view.platform === null ? null : (
        <FoldSection id="platform" title="Platform">
          <dl className="grid max-w-xl grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-sm">
            <dt className="text-muted">Modules</dt>
            <dd>{view.platform.modules}</dd>
            <dt className="text-muted">Jobs</dt>
            <dd>{view.platform.jobs}</dd>
          </dl>
          {view.activity.length === 0 ? (
            <p className="text-sm text-muted">No activity yet.</p>
          ) : (
            <ul className="card-raised flex flex-col divide-y divide-border rounded-lg border border-border bg-surface">
              {view.activity.map((entry, index) => (
                <li key={index} className="flex flex-wrap items-center gap-x-3 px-4 py-2 text-sm">
                  <Link className={`${link} min-w-0 flex-1 break-all`} href={entry.href}>
                    {entry.text}
                  </Link>
                  <span className="text-muted">{entry.when}</span>
                </li>
              ))}
            </ul>
          )}
        </FoldSection>
      )}
    </div>
  );
}
