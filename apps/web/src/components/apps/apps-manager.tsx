"use client";

import { Check, ChevronRight, FileArchive, LoaderCircle, Plus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { Tabs } from "../ui/tabs";
import { type RunRow, changeLabel, isFinished, planAction, runSummary } from "../../server/apps-flow";

interface Review {
  id: string;
  version: string;
  name: string;
  packageName: string;
  platform: string;
  pages: { path: string; public?: boolean; scope?: string }[];
  nav: { label: string }[];
  permissions: { key: string }[];
  jobs: { name: string; every?: string }[];
  events: { name: string; streamed: boolean }[];
  subscriptions: { event: string; job: string }[];
  files: { maxBytes: number; accept: string[] | null; downloadable: boolean } | null;
  llm: { baseUrlSetting: string; apiKeySetting: string | null; modelSetting: string | null } | null;
  dashboard: { stats: number; alerts: number } | null;
  settings: { key: string }[];
  migrations: string[];
  runsHooks: boolean;
  dependsOn: { id: string; range: string; status: string }[];
  dependencies: { name: string; range: string }[];
  scripts: string[];
}

interface PackageRow {
  id: number;
  sha256: string;
  moduleId: string | null;
  version: string | null;
  status: "staged" | "refused";
  problems: string[] | null;
  actor: string;
  receivedAt: string;
}

export interface AppsState {
  operations: RunRow[];
  packages: PackageRow[];
  running: RunRow | null;
}

type Staged = { sha256: string; sizeBytes: number; alreadyStaged: boolean; review: Review };

const when = (iso: string) => new Date(iso).toLocaleString();
const list = (values: string[]) => (values.length === 0 ? "none" : values.join(", "));
const formatBytes = (bytes: number): string => (bytes >= 1024 * 1024 ? `${Math.round(bytes / (1024 * 1024))} MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} bytes`);

export interface InstalledModule {
  id: string;
  name: string;
  version: string;
  state: "enabled" | "disabled";
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function Step({ n, title, summary, state, open, onToggle, children }: { n: number; title: string; summary: string; state: "pending" | "current" | "done"; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  const id = `add-step-${n}`;
  return (
    <li data-state={state} className={`rounded-lg border bg-surface ${state === "current" ? "border-accent" : "border-border"}`}>
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          aria-current={state === "current" ? "step" : undefined}
          onClick={onToggle}
          className="grid min-h-11 w-full grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-2.5 rounded-lg px-3 py-2 text-left transition-colors duration-150 hover:bg-panel-hover"
        >
          <span aria-hidden className={`grid size-6 place-items-center rounded-full text-xs font-bold ${state === "current" ? "bg-accent text-accent-foreground" : "bg-accent-soft text-accent-soft-foreground"}`}>
            {state === "done" ? <Check className="size-3.5" /> : n}
          </span>
          <span className="min-w-0 font-semibold">
            {title}
            <span className="block truncate text-xs font-normal text-muted">{summary}</span>
          </span>
          <span className="hidden text-xs font-semibold text-muted sm:inline">{state === "done" ? "Done" : state === "current" ? "Current" : "Pending"}</span>
          <ChevronRight aria-hidden className={`size-4 text-muted transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
        </button>
      </h3>
      <div id={id} hidden={!open} className="flex flex-col gap-3 px-3 pb-3 pt-1">
        {children}
      </div>
    </li>
  );
}

type Pending = { id: string; action: "enable" | "disable" | "uninstall"; mode?: "keep" | "purge" };

export function AppsManager({ initial, installed, modules, groups }: { initial: AppsState; installed: Record<string, string>; modules: InstalledModule[]; groups: { id: number; name: string }[] }) {
  const router = useRouter();
  const [state, setState] = useState<AppsState>(initial);
  const [tab, setTab] = useState<"apps" | "history">("apps");
  const [adding, setAdding] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [expected, setExpected] = useState("");
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [staged, setStaged] = useState<Staged | null>(null);
  const [problems, setProblems] = useState<string[] | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [starting, setStarting] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [groupId, setGroupId] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [typedId, setTypedId] = useState("");
  const [folds, setFolds] = useState<Record<number, boolean>>({});
  const wasRunning = useRef(initial.running !== null);
  // The apply process takes a moment to record its run, so after confirming the page watches for a while even
  // though nothing is "running" yet.
  const [watchUntil, setWatchUntil] = useState(0);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/apps", { cache: "no-store" });
      if (response.ok) setState((await response.json()) as AppsState);
    } catch {
      // The server restarts at the end of an install; the next poll finds it again.
    }
  }, []);

  const running = state.running;
  useEffect(() => {
    if (running !== null) wasRunning.current = true;
    else if (wasRunning.current) {
      wasRunning.current = false;
      setAdding(false);
      setStaged(null);
      setAcknowledged(false);
      setFile(null);
      setFolds({});
      void refresh();
      // The installed list and the versions come from the server render: reload them now that the run is over.
      router.refresh();
    }
    if (running === null && Date.now() >= watchUntil) return;
    const timer = setInterval(() => {
      void refresh();
      if (running === null && Date.now() >= watchUntil) clearInterval(timer);
    }, 2000);
    return () => clearInterval(timer);
  }, [running, refresh, watchUntil, router]);

  function send(body: File, headers: Record<string, string>): Promise<{ status: number; data: unknown }> {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open("POST", "/api/apps/packages");
      for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
      request.upload.onprogress = (event) => {
        if (event.lengthComputable) setProgress(Math.round((event.loaded / event.total) * 100));
      };
      request.onload = () => {
        let data: unknown = {};
        try {
          data = JSON.parse(request.responseText);
        } catch {
          data = {};
        }
        resolve({ status: request.status, data });
      };
      request.onerror = () => reject(new Error("network"));
      request.send(body);
    });
  }

  async function upload() {
    if (file === null) return;
    setUploading(true);
    setProgress(0);
    setMessage(null);
    setStaged(null);
    setProblems(null);
    try {
      const headers = { "content-type": "application/gzip", ...(expected.trim() === "" ? {} : { "x-expected-sha256": expected.trim().toLowerCase() }) };
      const response = await send(file, headers);
      const data = response.data as Partial<Staged> & { status?: string; error?: string; problems?: string[] };
      if (response.status >= 200 && response.status < 300 && data.status === "staged") setStaged(data as Staged);
      else if (response.status === 422 && data.problems) setProblems(data.problems);
      else setMessage({ kind: "error", text: data.error ?? "The package could not be uploaded." });
      void refresh();
    } catch {
      setMessage({ kind: "error", text: "Could not reach the server." });
    }
    setProgress(null);
    setUploading(false);
  }

  async function start(sha256: string) {
    setStarting(true);
    setMessage(null);
    try {
      const response = await fetch("/api/apps/operations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sha256, acknowledge: true, ...(groupId === "" ? {} : { groupId: Number(groupId) }) }) });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (response.ok) {
        setStaged(null);
        setAcknowledged(false);
        setGroupId("");
        setFolds({});
        setWatchUntil(Date.now() + 60_000);
        setMessage({ kind: "ok", text: "Started. The web app is rebuilt and the server restarts at the end; this page keeps following the run." });
        await refresh();
      } else setMessage({ kind: "error", text: data.error ?? "Could not start the run." });
    } catch {
      setMessage({ kind: "error", text: "Could not reach the server." });
    }
    setStarting(false);
  }

  async function change(request: Pending) {
    setStarting(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/apps/modules/${encodeURIComponent(request.id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request.action === "uninstall" ? { action: request.action, mode: request.mode } : { action: request.action }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (response.ok) {
        setPending(null);
        setTypedId("");
        setWatchUntil(Date.now() + 60_000);
        setMessage({ kind: "ok", text: "Started. The web app is rebuilt for the new state and the server restarts at the end." });
        await refresh();
      } else setMessage({ kind: "error", text: data.error ?? "Could not start the change." });
    } catch {
      setMessage({ kind: "error", text: "Could not reach the server." });
    }
    setStarting(false);
  }

  const action = staged === null ? null : planAction(staged.review, installed[staged.review.id]);
  const busy = running !== null;
  const current = running !== null && adding ? 4 : staged !== null ? 3 : 1;
  const stepState = (n: number): "pending" | "current" | "done" => (n < current ? "done" : n === current ? "current" : "pending");
  const stepOpen = (n: number) => folds[n] ?? (n === current || (current === 3 && n === 2));
  const toggle = (n: number) => setFolds({ ...folds, [n]: !stepOpen(n) });

  const appsContent = (
    <>
      <p role="status" className={`text-sm empty:hidden ${message?.kind === "error" ? "text-danger" : "text-muted"}`}>
        {message?.text ?? ""}
      </p>

      {adding && tab === "apps" ? (
      <section aria-labelledby="add-heading" className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-5">
        <div className="flex items-start justify-between gap-3">
          <h2 id="add-heading" className="text-lg font-semibold tracking-tight">
            Add an app manually
          </h2>
          <button
            type="button"
            onClick={() => {
              setAdding(false);
              setStaged(null);
              setProblems(null);
            }}
            disabled={uploading || starting}
            aria-label="Close"
            className="inline-flex size-9 items-center justify-center rounded-md text-muted transition-colors duration-150 hover:bg-panel-hover hover:text-foreground disabled:opacity-60"
          >
            <X aria-hidden className="size-5" />
          </button>
        </div>
        <p className="max-w-xl text-sm text-muted">
          Upload a module archive made with <code className="font-mono text-foreground">modules pack</code>. It is read as data and nothing is installed until you
          confirm. Installing runs the module&apos;s migrations and hooks with access to the database.
        </p>
        <ol aria-label="Add app steps" className="flex flex-col gap-2">
        <Step n={1} title="Upload" summary={file !== null ? `${file.name} · ${formatSize(file.size)}` : "Choose the .tgz archive"} state={stepState(1)} open={stepOpen(1)} onToggle={() => toggle(1)}>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="package-file" className="text-sm font-medium">
              Archive (.tgz)
            </label>
            <input
              ref={fileInput}
              id="package-file"
              type="file"
              accept=".tgz,.tar.gz,application/gzip"
              disabled={uploading || busy}
              className="sr-only"
              onChange={(event) => {
                setPicking(false);
                setFile(event.target.files?.[0] ?? null);
              }}
            />
            <div className="flex max-w-xl items-center gap-3 rounded-md border border-dashed border-border-strong bg-surface px-3 py-3" aria-live="polite">
              {picking ? <LoaderCircle aria-hidden className="size-5 shrink-0 animate-spin text-muted motion-reduce:animate-none" /> : <FileArchive aria-hidden className="size-5 shrink-0 text-muted" />}
              <div className="min-w-0 flex-1 text-sm">
                {picking ? (
                  <span className="text-muted">Waiting for the file dialog&hellip;</span>
                ) : file !== null ? (
                  <>
                    <span className="block truncate font-medium">{file.name}</span>
                    <span className="text-muted">{formatSize(file.size)}</span>
                  </>
                ) : (
                  <span className="text-muted">No file selected</span>
                )}
              </div>
              <button
                type="button"
                disabled={uploading || busy || picking}
                onClick={() => {
                  setPicking(true);
                  fileInput.current?.click();
                  window.addEventListener("focus", () => setTimeout(() => setPicking(false), 400), { once: true });
                }}
                className="h-9 shrink-0 rounded-md border border-border-strong px-3 text-sm transition-colors duration-150 hover:bg-panel-hover disabled:cursor-not-allowed disabled:opacity-60"
              >
                {file === null ? "Choose file" : "Change"}
              </button>
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="package-sha" className="text-sm font-medium">
              SHA-256 from the publisher (optional)
            </label>
            <input
              id="package-sha"
              value={expected}
              disabled={uploading || busy}
              onChange={(event) => setExpected(event.target.value)}
              placeholder="64 hexadecimal characters"
              className="max-w-xl rounded-md border border-border-strong bg-surface px-3 py-2 font-mono text-sm outline-none transition-colors duration-150 focus-visible:border-accent disabled:opacity-60"
            />
          </div>
          <div>
            <button
              type="button"
              onClick={() => void upload()}
              disabled={file === null || uploading || busy}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-accent px-4 font-medium text-accent-foreground transition-colors duration-150 hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-70"
            >
              {uploading ? <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> : null}
              {uploading ? (progress !== null && progress < 100 ? `Uploading ${progress}%` : "Reviewing package\u2026") : "Upload and review"}
            </button>
            {uploading ? (
              <div
                role="progressbar"
                aria-label="Upload progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress !== null && progress < 100 ? progress : undefined}
                className="mt-3 h-1.5 max-w-xl overflow-hidden rounded-full bg-border-strong"
              >
                <div
                  className={`h-full rounded-full bg-accent transition-[width] duration-150 ${progress !== null && progress < 100 ? "" : "w-full animate-pulse motion-reduce:animate-none"}`}
                  style={progress !== null && progress < 100 ? { width: `${progress}%` } : undefined}
                />
              </div>
            ) : null}
          </div>
        </div>

        {problems !== null ? (
          <div role="alert" data-guard className="flex flex-col gap-2 rounded-md bg-danger-soft px-3 py-2 text-danger-soft-foreground">
            <p className="font-medium">This package was refused:</p>
            <ul className="list-disc pl-5 text-sm">
              {problems.map((problem) => (
                <li key={problem} className="break-words">
                  {problem}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        </Step>
        <Step n={2} title="Review" summary={staged !== null ? `${staged.review.id} · ${staged.review.version} · ${staged.review.permissions.length} permissions` : "Read what the package does"} state={stepState(2)} open={stepOpen(2)} onToggle={() => toggle(2)}>
        {staged !== null && action !== null ? (
          <>
            <h4 className="text-base font-semibold">
              {staged.review.name} <span className="font-normal text-muted">{staged.review.id} · {staged.review.version}</span>
            </h4>
            <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-muted">Package</dt>
              <dd>{staged.review.packageName}</dd>
              <dt className="text-muted">SHA-256</dt>
              <dd className="break-all font-mono text-xs">{staged.sha256}</dd>
              <dt className="text-muted">Platform</dt>
              <dd>{staged.review.platform}</dd>
              <dt className="text-muted">Pages</dt>
              <dd>{list(staged.review.pages.map((page) => page.path))}</dd>
              {staged.review.pages.some((page) => page.scope !== undefined) ? (
                <>
                  <dt className="text-muted">Token routes</dt>
                  <dd>
                    {list(staged.review.pages.filter((page) => page.scope !== undefined).map((page) => `${page.path} (${page.scope})`))}
                    <span className="block text-xs text-muted">These answer to a service token without a sign-in, guarded by the token and its scope.</span>
                  </dd>
                </>
              ) : null}
              {staged.review.pages.some((page) => page.public) ? (
                <>
                  <dt className="text-muted">Public routes</dt>
                  <dd>
                    {list(staged.review.pages.filter((page) => page.public).map((page) => page.path))}
                    <span className="block text-xs text-muted">These answer without a sign-in and are guarded only by their signature.</span>
                  </dd>
                </>
              ) : null}
              <dt className="text-muted">Navigation</dt>
              <dd>{list(staged.review.nav.map((item) => item.label))}</dd>
              {staged.review.jobs.length > 0 ? (
                <>
                  <dt className="text-muted">Background jobs</dt>
                  <dd>
                    {list(staged.review.jobs.map((job) => (job.every === undefined ? job.name : `${job.name} (every ${job.every})`)))}
                    <span className="block text-xs text-muted">These run in the worker process, with the platform&apos;s database access.</span>
                  </dd>
                </>
              ) : null}
              {staged.review.events.length > 0 ? (
                <>
                  <dt className="text-muted">Events</dt>
                  <dd>
                    {list(staged.review.events.map((event) => (event.streamed ? `${event.name} (streamed)` : event.name)))}
                    <span className="block text-xs text-muted">A streamed event is sent to signed-in browsers that hold its permission.</span>
                  </dd>
                </>
              ) : null}
              {staged.review.subscriptions.length > 0 ? (
                <>
                  <dt className="text-muted">Subscribes to</dt>
                  <dd>
                    {list(staged.review.subscriptions.map((subscription) => `${subscription.event} → ${subscription.job}`))}
                    <span className="block text-xs text-muted">The job runs in the worker process for every such event.</span>
                  </dd>
                </>
              ) : null}
              {staged.review.files !== null ? (
                <>
                  <dt className="text-muted">Stored files</dt>
                  <dd>
                    {`up to ${formatBytes(staged.review.files.maxBytes)} each; ${staged.review.files.accept === null ? "any type" : staged.review.files.accept.join(", ")}`}
                    <span className="block text-xs text-muted">
                      {staged.review.files.downloadable ? "Signed-in browsers that hold its permission can download them." : "No browser can download them."}
                    </span>
                  </dd>
                </>
              ) : null}
              {staged.review.llm !== null ? (
                <>
                  <dt className="text-muted">Language model</dt>
                  <dd>
                    {`endpoint from ${staged.review.llm.baseUrlSetting}${staged.review.llm.apiKeySetting === null ? "" : `, key from ${staged.review.llm.apiKeySetting}`}${staged.review.llm.modelSetting === null ? "" : `, model from ${staged.review.llm.modelSetting}`}`}
                    <span className="block text-xs text-muted">The module sends its prompts to the endpoint you set; the key goes only there.</span>
                  </dd>
                </>
              ) : null}
              <dt className="text-muted">Dashboard</dt>
              <dd>
                {staged.review.dashboard === null
                  ? "none"
                  : `${staged.review.dashboard.stats} ${staged.review.dashboard.stats === 1 ? "figure" : "figures"}, ${staged.review.dashboard.alerts} ${staged.review.dashboard.alerts === 1 ? "alert" : "alerts"}`}
                {staged.review.dashboard === null ? <span className="block text-xs text-muted">This module contributes nothing to the dashboard.</span> : null}
              </dd>
              <dt className="text-muted">Permissions</dt>
              <dd>{list(staged.review.permissions.map((permission) => permission.key))}</dd>
              <dt className="text-muted">Settings</dt>
              <dd>{list(staged.review.settings.map((setting) => setting.key))}</dd>
              <dt className="text-muted">Migrations</dt>
              <dd>{list(staged.review.migrations)}</dd>
              <dt className="text-muted">Hooks</dt>
              <dd>{staged.review.runsHooks ? "Yes: the package's own code runs inside the platform when it is installed." : "None"}</dd>
              <dt className="text-muted">Depends on</dt>
              <dd>{list(staged.review.dependsOn.map((need) => `${need.id} ${need.range} (${need.status})`))}</dd>
              <dt className="text-muted">Libraries</dt>
              <dd>{list(staged.review.dependencies.map((dependency) => `${dependency.name} ${dependency.range}`))}</dd>
              <dt className="text-muted">Scripts</dt>
              <dd>{staged.review.scripts.length === 0 ? "None (scripts are never run)" : `${staged.review.scripts.join(", ")} (never run)`}</dd>
            </dl>
            {action.blocked !== null ? (
              <p role="alert" data-guard className="rounded-md bg-warning-soft px-3 py-2 text-sm">
                {action.blocked}
              </p>
            ) : null}
          </>
        ) : null}
        </Step>
        <Step n={3} title="Acknowledge" summary={acknowledged ? "Trust confirmed" : "Confirm you trust the source"} state={stepState(3)} open={stepOpen(3)} onToggle={() => toggle(3)}>
        {staged !== null && action !== null ? (
          <>
            {installed[staged.review.id] === undefined && groups.length > 0 ? (
              <div className="flex max-w-xs flex-col gap-1.5">
                <label htmlFor="install-group" className="text-sm font-medium">
                  Menu group
                </label>
                <select
                  id="install-group"
                  value={groupId}
                  onChange={(event) => setGroupId(event.target.value)}
                  className="h-10 rounded-md border border-border-strong bg-surface px-3 text-sm outline-none transition-colors duration-150 focus-visible:border-accent"
                >
                  <option value="">No group</option>
                  {groups.map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            <label className="flex max-w-xl items-start gap-2 text-sm">
              <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} className="mt-1 size-4 accent-[var(--accent)]" />
              <span>
                I trust the source of this package. It runs with full access to the platform and its database, and a package from an unknown source can read or change everything stored here.
              </span>
            </label>
            <div>
              <button
                type="button"
                onClick={() => void start(staged.sha256)}
                disabled={action.blocked !== null || starting || busy || !acknowledged}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-accent px-4 font-medium text-accent-foreground transition-colors duration-150 hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-70"
              >
                {starting ? <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> : null}
                {action.label}
              </button>
            </div>
          </>
        ) : null}
        </Step>
        <Step n={4} title="Run" summary={running !== null ? runSummary(running) : "Starts after you confirm"} state={stepState(4)} open={stepOpen(4)} onToggle={() => toggle(4)}>
          {running !== null ? (
            <p role="status" className="text-sm">
              {runSummary(running)}
              <span className="block text-xs text-muted">The web app is rebuilt and the server restarts at the end; this page keeps following the run.</span>
            </p>
          ) : (
            <p className="text-sm text-muted">Nothing is running.</p>
          )}
        </Step>
        </ol>
      </section>
      ) : null}

      <section className="flex flex-col gap-3">
        <h2 className="sr-only">Installed apps</h2>
        {modules.length === 0 ? (
          <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border-strong p-6">
            <p className="text-sm text-muted">No app is installed yet.</p>
            <button type="button" onClick={() => setAdding(true)} disabled={adding} className="h-9 rounded-md border border-border-strong px-3 text-sm hover:bg-panel-hover disabled:opacity-60">
              Add your first app
            </button>
          </div>
        ) : null}
        {modules.length > 0 ? (
          <div className="overflow-x-auto rounded-lg border border-border bg-surface">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs font-semibold uppercase tracking-wide text-muted">
                  <th scope="col" className="px-3 py-2">App</th>
                  <th scope="col" className="px-3 py-2">Version</th>
                  <th scope="col" className="px-3 py-2">Status</th>
                  <th scope="col" className="px-3 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {modules.map((module) => {
                  const open = pending !== null && pending.id === module.id;
                  const enabled = module.state === "enabled";
                  const quiet = "h-9 rounded-md border border-border-strong px-3 text-sm transition-colors duration-150 hover:bg-panel-hover disabled:cursor-not-allowed disabled:opacity-60";
                  return (
                    <Fragment key={module.id}>
                      <tr className="border-b border-border last:border-b-0 even:bg-panel-hover">
                        <th scope="row" className="px-3 py-2 text-left font-medium">
                          {module.name} <code className="font-mono text-xs font-normal text-muted">{module.id}</code>
                        </th>
                        <td className="px-3 py-2 font-mono text-xs" data-numeric>{module.version}</td>
                        <td className="px-3 py-2">
                          <span className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-xs font-medium ${enabled ? "bg-success-soft text-foreground" : "bg-panel text-muted"}`}>
                            <span aria-hidden className={`size-1.5 rounded-full ${enabled ? "bg-success" : "bg-muted"}`} />
                            {enabled ? "Enabled" : "Disabled"}
                          </span>
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap justify-end gap-2">
                            <button type="button" disabled={busy || starting || open} onClick={() => setPending({ id: module.id, action: enabled ? "disable" : "enable" })} className={quiet}>
                              {enabled ? "Disable" : "Enable"}
                            </button>
                            <button type="button" disabled={busy || starting || open} onClick={() => setPending({ id: module.id, action: "uninstall", mode: "keep" })} className={`${quiet} text-danger`}>
                              Uninstall…
                            </button>
                          </div>
                        </td>
                      </tr>
                      {open ? (
                        <tr className="border-b border-border last:border-b-0">
                          <td colSpan={4} className="px-3 py-3">
                            <div className="flex flex-col gap-3 rounded-md border border-border p-3">
                              {pending.action === "uninstall" ? (
                                <fieldset className="flex flex-col gap-2">
                                  <legend className="mb-1 text-sm font-medium">What happens to {module.name}&apos;s data?</legend>
                                  <div className="grid gap-3 sm:grid-cols-2">
                                    <label className={`flex cursor-pointer items-start gap-2 rounded-md border p-3 text-sm ${pending.mode === "keep" ? "border-accent bg-accent-soft text-accent-soft-foreground" : "border-border-strong"}`}>
                                      <input type="radio" name={`mode-${module.id}`} checked={pending.mode === "keep"} onChange={() => setPending({ ...pending, mode: "keep" })} className="mt-0.5" />
                                      <span>
                                        <strong className="block">Keep data</strong>
                                        The schema and its migration history stay, so adding the app again finds its data.
                                      </span>
                                    </label>
                                    <label className={`flex cursor-pointer items-start gap-2 rounded-md border-2 border-danger bg-danger-soft p-3 text-sm text-danger-soft-foreground ${pending.mode === "purge" ? "outline outline-2 outline-offset-2 outline-danger" : ""}`}>
                                      <input type="radio" name={`mode-${module.id}`} checked={pending.mode === "purge"} onChange={() => setPending({ ...pending, mode: "purge" })} className="mt-0.5 accent-[var(--danger)]" />
                                      <span>
                                        <strong className="block">Purge data · Irreversible</strong>
                                        The module&apos;s schema and migration history are dropped. This cannot be undone.
                                      </span>
                                    </label>
                                  </div>
                                  {pending.mode === "purge" ? (
                                    <div className="flex flex-col gap-1.5">
                                      <label htmlFor={`confirm-${module.id}`} className="text-sm">
                                        Type <code className="font-mono">{module.id}</code> to confirm
                                      </label>
                                      <input
                                        id={`confirm-${module.id}`}
                                        value={typedId}
                                        onChange={(event) => setTypedId(event.target.value)}
                                        autoComplete="off"
                                        className="max-w-xs rounded-md border border-border-strong bg-surface px-3 py-2 font-mono text-sm outline-none focus-visible:border-accent"
                                      />
                                    </div>
                                  ) : null}
                                </fieldset>
                              ) : (
                                <p className="text-sm">
                                  {pending.action === "disable"
                                    ? `Disable ${module.name}? Its pages leave the app; its data is kept.`
                                    : `Enable ${module.name}? Its pages come back after the web app is rebuilt.`}
                                </p>
                              )}
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  disabled={starting || busy || (pending.action === "uninstall" && (pending.mode === undefined || (pending.mode === "purge" && typedId !== module.id)))}
                                  onClick={() => void change(pending)}
                                  className={`inline-flex h-9 items-center gap-2 rounded-md px-3 text-sm font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-60 ${pending.mode === "purge" ? "bg-danger text-white" : "bg-accent text-accent-foreground hover:bg-accent-hover"}`}
                                >
                                  {starting ? <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> : null}
                                  {changeLabel(pending.action, pending.mode)}
                                </button>
                                <button
                                  type="button"
                                  disabled={starting}
                                  onClick={() => {
                                    setPending(null);
                                    setTypedId("");
                                  }}
                                  className="h-9 rounded-md border border-border-strong px-3 text-sm transition-colors duration-150 hover:bg-panel-hover"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>
    </>
  );

  const historyContent = (
    <>
      <section className="flex flex-col gap-3">
        <h2 className="sr-only">History</h2>
        {state.operations.length === 0 && state.packages.length === 0 ? <p className="text-sm text-muted">Nothing has been added or installed from here yet.</p> : null}
        {state.operations.length > 0 ? (
          <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
            {state.operations.map((run) => (
              <li key={`run-${run.id}`} className="flex flex-col gap-0.5 px-4 py-3">
                <span className="text-sm">{runSummary(run)}</span>
                <span className="text-xs text-muted" data-numeric>
                  {when(run.startedAt)} · {run.actor}
                  {isFinished(run) ? "" : " · running"}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {state.packages.length > 0 ? (
          <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
            {state.packages.map((pkg) => (
              <li key={`pkg-${pkg.id}`} className="flex flex-col gap-0.5 px-4 py-3">
                <span className="text-sm">
                  {pkg.status === "staged" ? "Received" : "Refused"} {pkg.moduleId ?? "a package"} {pkg.version ?? ""}
                </span>
                <span className="break-all font-mono text-xs text-muted">{pkg.sha256}</span>
                <span className="text-xs text-muted" data-numeric>
                  {when(pkg.receivedAt)} · {pkg.actor}
                </span>
                {pkg.problems !== null ? <span className="text-xs text-danger">{pkg.problems.join("; ")}</span> : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </>
  );

  return (
    <div className="flex flex-col gap-8">
      {running !== null ? (
        <section aria-labelledby="run-heading" className="flex flex-col gap-2 rounded-lg border border-border bg-accent-soft p-4 text-accent-soft-foreground">
          <h2 id="run-heading" className="flex items-center gap-2 text-base font-semibold">
            <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
            Run in progress
          </h2>
          <p role="status">{runSummary(running)}</p>
          <p className="text-sm">Started {when(running.startedAt)} by {running.actor}. A build takes a few minutes on this machine.</p>
        </section>
      ) : null}

      <Tabs
        label="Apps"
        value={tab}
        onValueChange={(id) => setTab(id as "apps" | "history")}
        actions={
          <button
            type="button"
            onClick={() => {
              setTab("apps");
              setAdding(true);
            }}
            disabled={adding}
            className="inline-flex h-9 items-center gap-2 rounded-md bg-accent px-3 text-sm font-medium text-accent-foreground transition-colors duration-150 hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Plus aria-hidden className="size-4" />
            Add app
          </button>
        }
        tabs={[
          { id: "apps", label: "Apps", content: appsContent },
          { id: "history", label: "History", content: historyContent },
        ]}
      />
    </div>
  );
}
