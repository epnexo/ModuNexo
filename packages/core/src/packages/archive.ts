import { chmodSync, createReadStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { createGunzip } from "node:zlib";
import { entries as tarEntries, extract } from "tar";

export interface ArchiveLimits {
  /** Size of the compressed archive on disk, in bytes. */
  archiveBytes: number;
  /** Sum of the sizes of everything in it once unpacked, in bytes. */
  unpackedBytes: number;
  /** Files and folders together. */
  files: number;
  /** Length of a whole path inside the archive. */
  pathLength: number;
}

export const ARCHIVE_LIMITS: ArchiveLimits = {
  archiveBytes: 50 * 1024 * 1024,
  unpackedBytes: 200 * 1024 * 1024,
  files: 5000,
  pathLength: 255,
};

export interface ArchiveEntry {
  /** As stored; a folder ends with a slash. */
  path: string;
  type: "file" | "dir";
  size: number;
}

export type Inspection =
  | { ok: true; root: string; entries: ArchiveEntry[]; unpackedBytes: number }
  | { ok: false; problems: string[] };

const MAX_PROBLEMS = 50;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

const KINDS: Record<string, string> = {
  SymbolicLink: "symbolic link",
  Link: "hard link",
  CharacterDevice: "device",
  BlockDevice: "device",
  FIFO: "special file",
};

/** What is wrong with a name, if anything. Names are shown quoted, with control characters made visible. */
function pathProblem(path: string, limits: ArchiveLimits): string | null {
  const shown = JSON.stringify(path);
  if (CONTROL.test(path)) return `${shown}: control characters are not allowed in a path`;
  if (path.includes("\\")) return `${shown}: backslashes are not allowed in a path`;
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return `${shown}: absolute paths are not allowed`;
  if (path.length > limits.pathLength) return `${shown}: the path is too long (over ${limits.pathLength} characters)`;
  // A folder ends with one slash; any other empty segment ("a//b") is refused here, not later by the extractor.
  if (path.replace(/\/$/, "").split("/").includes("")) return `${shown}: a path must not contain an empty segment`;
  const segments = path.split("/").filter((segment) => segment !== "");
  if (segments.includes("..")) return `${shown}: a path must not contain a ".." segment`;
  if (segments.includes(".")) return `${shown}: a path must not contain a "." segment`;
  const hidden = segments.find((segment) => ["node_modules", ".git"].includes(segment.toLowerCase()));
  if (hidden !== undefined) return `${shown}: ${hidden.toLowerCase()} is not accepted in a package`;
  return null;
}

class TooBig extends Error {}

/**
 * The archive's bytes, gunzipped here and counted: it stops with TooBig when they pass a ceiling, so a bomb is never
 * inflated to the end. The tar reader asks for input only as it needs it and stops at the end-of-archive marker; it
 * then closes this generator, which destroys both streams, so what follows the marker is never inflated at all.
 */
async function* inflated(file: string, ceiling: number, state: { tooBig: boolean; sawData: boolean }): AsyncGenerator<Uint8Array> {
  const source = createReadStream(file);
  const gunzip = createGunzip();
  source.on("error", (error) => gunzip.destroy(error));
  source.pipe(gunzip);
  let seen = 0;
  try {
    for await (const chunk of gunzip as AsyncIterable<Buffer>) {
      seen += chunk.length;
      if (seen > ceiling) {
        // Flagged too, since the tar reader may wrap what this throws.
        state.tooBig = true;
        throw new TooBig();
      }
      // Only zeros (end-of-archive blocks) make an empty archive; anything else that yields no entry is damaged.
      if (!state.sawData && chunk.some((byte) => byte !== 0)) state.sawData = true;
      yield chunk;
    }
  } finally {
    source.destroy();
    gunzip.destroy();
  }
}

/**
 * Reads an archive's table of contents without writing anything and without keeping any file's content, and says
 * what is wrong with it. The rules are the ones a package must meet before any of it touches the disk: one
 * top-level folder; only files and folders; no absolute path, `..`, links, devices or duplicate names; no
 * `node_modules` or `.git`; and the limits. Every problem found is returned, up to a cap.
 */
export async function inspectArchive(file: string, limits: ArchiveLimits = ARCHIVE_LIMITS): Promise<Inspection> {
  const problems: string[] = [];
  const note = (problem: string) => {
    if (problems.length < MAX_PROBLEMS) problems.push(problem);
  };

  const onDisk = statSync(file).size;
  if (onDisk > limits.archiveBytes) return { ok: false, problems: [`the archive is ${onDisk} bytes, over the limit of ${limits.archiveBytes}`] };

  const entries: ArchiveEntry[] = [];
  const seen = new Set<string>();
  const roots = new Set<string>();
  let unpacked = 0;
  let count = 0;
  let overFiles = false;
  let overBytes = false;

  // Headers and padding are not counted in the declared sizes, so the ceiling leaves room for them.
  const ceiling = limits.unpackedBytes + Math.min(limits.files * 1024, 8 * 1024 * 1024) + 1024 * 1024;
  // Reading reports every entry exactly as stored (nothing here is ever written), so each refusal can name its entry.
  // Bodies are never read: the reader skips them when it moves on.
  const inspect = (entry: { path: string; type: string; size: number }): void => {
    count += 1;
    if (count > limits.files) {
      overFiles = true;
      return;
    }
    const path = String(entry.path);
    const kind = KINDS[entry.type];
    if (kind !== undefined) {
      note(`${JSON.stringify(path)}: a ${kind} is not allowed`);
      return;
    }
    if (entry.type !== "File" && entry.type !== "Directory") {
      note(`${JSON.stringify(path)}: entries of type ${entry.type} are not allowed`);
      return;
    }
    const problem = pathProblem(path, limits);
    if (problem !== null) {
      note(problem);
      return;
    }
    const segments = path.split("/").filter((segment) => segment !== "");
    const isDir = entry.type === "Directory";
    if (segments.length === 0) return;
    roots.add(segments[0]!);
    if (!isDir && segments.length === 1) note(`${JSON.stringify(path)}: files must be inside a folder`);
    const key = segments.join("/").toLowerCase();
    if (seen.has(key)) note(`${JSON.stringify(path)}: is a duplicate (names are compared without regard to letter case)`);
    seen.add(key);
    const size = isDir ? 0 : Number(entry.size);
    unpacked += size;
    if (unpacked > limits.unpackedBytes) overBytes = true;
    entries.push({ path: isDir ? `${segments.join("/")}/` : segments.join("/"), type: isDir ? "dir" : "file", size });
  };

  const state = { tooBig: false, sawData: false };
  // The archive could not be read to its end: what was found is not the whole story, so it is never called empty.
  let unreadable = false;
  try {
    const reader = tarEntries(inflated(file, ceiling, state), { onwarn: (_code: string, message: string) => note(`the archive is damaged: ${message}`) });
    for await (const entry of reader) {
      inspect({ path: String(entry.path), type: String(entry.type), size: Number(entry.size) });
      // Past the cap nothing more is recorded; stop reading instead of walking the rest of a huge table.
      if (overFiles) break;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof TooBig || state.tooBig) overBytes = true;
    else {
      unreadable = true;
      // The tar reader names its own refusals TAR_*: the gzip was fine, the archive inside it is not.
      if (String((error as { code?: unknown }).code ?? "").startsWith("TAR_")) note(`the archive is damaged: ${message}`);
      else note(`it is not a readable gzip tarball: ${message}`);
    }
  }

  if (overFiles) note(`the archive has more than ${limits.files} entries`);
  if (overBytes) note(`the unpacked size exceeds ${limits.unpackedBytes} bytes`);
  if (count === 0 && !unreadable && !state.sawData) {
    problems.length = 0;
    note("the archive is empty");
  } else if (count === 0 && !unreadable && problems.length === 0) {
    note("the archive is damaged: no entry could be read");
  }
  if (roots.size > 1) note(`a package has exactly one top-level folder; this one has ${roots.size}: ${[...roots].map((r) => JSON.stringify(r)).join(", ")}`);
  if (problems.length >= MAX_PROBLEMS) problems.push("(more problems were found and are not listed)");
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, root: [...roots][0]!, entries, unpackedBytes: unpacked };
}

export type StageResult = Inspection;

/** Files 0644 and folders 0755, whatever the archive said: nothing it brings is executable or writable by others. */
function normalizeModes(root: string): void {
  chmodSync(root, 0o755);
  for (const name of readdirSync(root)) {
    const path = join(root, name);
    if (lstatSync(path).isDirectory()) normalizeModes(path);
    else chmodSync(path, 0o644);
  }
}

/**
 * Inspects an archive and, only if it passes, unpacks it without its top-level folder into `destination`, which
 * must not exist. Modes are normalised afterwards (files 0644, folders 0755, so nothing is executable or setuid)
 * and the tree is written into a temporary sibling and renamed into place, so a failure leaves nothing at
 * `destination`.
 */
export async function stageArchive(file: string, destination: string, limits: ArchiveLimits = ARCHIVE_LIMITS): Promise<StageResult> {
  if (existsSync(destination)) throw new Error(`"${destination}" already exists`);
  const inspection = await inspectArchive(file, limits);
  if (!inspection.ok) return inspection;

  mkdirSync(dirname(destination), { recursive: true });
  const temporary = mkdtempSync(join(dirname(destination), ".incoming-"));
  try {
    await extract({
      file,
      cwd: temporary,
      strip: 1,
      strict: true,
      preservePaths: false,
      umask: 0o022,
      filter: (_path, entry) => ("type" in entry ? entry.type === "File" || entry.type === "Directory" : true),
    });
    normalizeModes(temporary);
    renameSync(temporary, destination);
  } catch (error) {
    rmSync(temporary, { recursive: true, force: true });
    throw error;
  }
  return inspection;
}
