import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGzip, gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ARCHIVE_LIMITS, inspectArchive, stageArchive } from "../src/packages/archive.ts";
import { type TarEntry, tarBytes, tgz } from "./helpers/tarball.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "modunexo-archive-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const archive = (entries: TarEntry[], name = "module.tgz") => {
  const file = join(dir, name);
  writeFileSync(file, tgz(entries));
  return file;
};

const GOOD: TarEntry[] = [
  { name: "package/", type: "5" },
  { name: "package/package.json", data: '{"name":"@x/y"}' },
  { name: "package/migrations/", type: "5" },
  { name: "package/migrations/0001_init.sql", data: "create table t (id int);" },
  { name: "package/web/page.tsx", data: "export default () => null;" },
];

const problemsOf = async (entries: TarEntry[], limits = {}) => {
  const result = await inspectArchive(archive(entries), { ...ARCHIVE_LIMITS, ...limits });
  assert.equal(result.ok, false, "expected the archive to be refused");
  return result.ok ? "" : result.problems.join("\n");
};

describe("inspectArchive: what it accepts", () => {
  it("lists a well formed package and names its single top-level folder", async () => {
    const result = await inspectArchive(archive(GOOD));
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.root, "package");
    assert.deepEqual(
      result.entries.map((e) => [e.path, e.type]),
      [
        ["package/", "dir"],
        ["package/package.json", "file"],
        ["package/migrations/", "dir"],
        ["package/migrations/0001_init.sql", "file"],
        ["package/web/page.tsx", "file"],
      ],
    );
    assert.equal(result.unpackedBytes, '{"name":"@x/y"}'.length + "create table t (id int);".length + "export default () => null;".length);
  });

  it("accepts a package whose folder has any name, as long as it is the only one", async () => {
    const result = await inspectArchive(archive([{ name: "my-module-1.0.0/package.json", data: "{}" }]));
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.root, "my-module-1.0.0");
  });
});

describe("inspectArchive: what it refuses", () => {
  it("an absolute path, a parent segment and a dot segment", async () => {
    assert.match(await problemsOf([{ name: "/etc/passwd", data: "x" }]), /absolute/);
    assert.match(await problemsOf([{ name: "package/../evil.txt", data: "x" }]), /"\.\."/);
    assert.match(await problemsOf([{ name: "package/./a.txt", data: "x" }]), /"\."/);
    assert.match(await problemsOf([{ name: "C:/Windows/x", data: "x" }]), /absolute|drive/);
  });

  it("backslashes and control characters in a name", async () => {
    assert.match(await problemsOf([{ name: "package\\evil.txt", data: "x" }]), /backslash/);
    assert.match(await problemsOf([{ name: "package/a\u0007b.txt", data: "x" }]), /control/);
  });

  it("links of both kinds, devices and pipes, naming the entry", async () => {
    for (const [type, word] of [["2", "symbolic link"], ["1", "hard link"], ["3", "device"], ["4", "device"], ["6", "special"]] as const) {
      const linkname = type === "1" || type === "2" ? "/etc/passwd" : undefined;
      const problems = await problemsOf([{ name: "package/", type: "5" }, { name: "package/thing", type, ...(linkname === undefined ? {} : { linkname }) }]);
      assert.match(problems, /package\/thing/, type);
      assert.match(problems, new RegExp(word), type);
    }
  });

  it("more than one top-level folder, and files outside any folder", async () => {
    assert.match(await problemsOf([{ name: "one/a.txt", data: "x" }, { name: "two/b.txt", data: "x" }]), /exactly one top-level folder/);
    assert.match(await problemsOf([{ name: "loose.txt", data: "x" }]), /inside a folder/);
  });

  it("the same path twice, also when only the letter case differs", async () => {
    assert.match(await problemsOf([{ name: "package/a.ts", data: "1" }, { name: "package/a.ts", data: "2" }]), /duplicate/);
    assert.match(await problemsOf([{ name: "package/A.ts", data: "1" }, { name: "package/a.ts", data: "2" }]), /duplicate/);
  });

  it("node_modules and .git anywhere in the tree, in any letter case", async () => {
    assert.match(await problemsOf([{ name: "package/node_modules/x/index.js", data: "x" }]), /node_modules/);
    assert.match(await problemsOf([{ name: "package/web/.git/config", data: "x" }]), /\.git/);
    assert.match(await problemsOf([{ name: "package/Node_Modules/x.js", data: "x" }]), /node_modules/i);
  });

  it("a path or a segment longer than the limit", async () => {
    assert.match(await problemsOf([{ name: `package/${"a".repeat(300)}`, data: "x" }]), /too long/);
  });

  it("more files than the limit, and more bytes than the limit once unpacked", async () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ name: `package/f${i}.txt`, data: "x" }));
    assert.match(await problemsOf(many, { files: 5 }), /more than 5 entries/);
    assert.match(await problemsOf([{ name: "package/big.bin", data: Buffer.alloc(2000, 1) }], { unpackedBytes: 1000 }), /unpacked size/);
  });

  it("an archive over the size limit, before reading it", async () => {
    const result = await inspectArchive(archive(GOOD), { ...ARCHIVE_LIMITS, archiveBytes: 10 });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.problems.join("\n"), /archive is \d+ bytes/);
  });

  it("something that is not a gzip tarball, an empty archive and a truncated one", async () => {
    writeFileSync(join(dir, "plain.txt"), "just text");
    const plain = await inspectArchive(join(dir, "plain.txt"));
    assert.equal(plain.ok, false);
    if (!plain.ok) assert.match(plain.problems.join("\n"), /it is not a readable gzip tarball/);
    const empty = await inspectArchive(archive([]));
    assert.equal(empty.ok, false);
    if (!empty.ok) assert.match(empty.problems.join("\n"), /empty/);
    const whole = tgz(GOOD);
    writeFileSync(join(dir, "cut.tgz"), whole.subarray(0, Math.floor(whole.length / 2)));
    const cut = await inspectArchive(join(dir, "cut.tgz"));
    assert.equal(cut.ok, false);
    if (!cut.ok) assert.doesNotMatch(cut.problems.join("\n"), /empty/);
  });

  it("a decompression bomb, quickly and without reading it all into memory", async () => {
    // Forty megabytes of zeros compress to a few kilobytes and are not a tar at all.
    writeFileSync(join(dir, "bomb.tgz"), gzipSync(Buffer.alloc(40 * 1024 * 1024)));
    const started = Date.now();
    const result = await inspectArchive(join(dir, "bomb.tgz"), { ...ARCHIVE_LIMITS, unpackedBytes: 1024 * 1024 });
    assert.equal(result.ok, false);
    assert.ok(Date.now() - started < 5000, "it gave up early");
  });

  it("reports every problem it finds, not only the first", async () => {
    const problems = await problemsOf([{ name: "/abs.txt", data: "x" }, { name: "package/l", type: "2", linkname: "x" }, { name: "package/node_modules/a", data: "x" }]);
    assert.match(problems, /absolute/);
    assert.match(problems, /symbolic link/);
    assert.match(problems, /node_modules/);
  });
});

describe("stageArchive", () => {
  it("unpacks a good archive without its top-level folder, with fixed modes and nothing executable", async () => {
    const entries: TarEntry[] = [
      { name: "package/", type: "5", mode: 0o777 },
      { name: "package/run.sh", data: "#!/bin/sh\necho hi\n", mode: 0o4755 },
      { name: "package/web/page.tsx", data: "export default () => null;", mode: 0o600 },
    ];
    const target = join(dir, "staged");
    const result = await stageArchive(archive(entries), target);
    assert.equal(result.ok, true);
    assert.equal(readFileSync(join(target, "run.sh"), "utf8"), "#!/bin/sh\necho hi\n");
    assert.equal(statSync(join(target, "run.sh")).mode & 0o7777, 0o644, "no setuid, no executable bit");
    assert.equal(statSync(join(target, "web/page.tsx")).mode & 0o7777, 0o644);
    assert.equal(statSync(join(target, "web")).mode & 0o7777, 0o755);
  });

  it("creates nothing at all when the archive is refused", async () => {
    const target = join(dir, "staged");
    const result = await stageArchive(archive([{ name: "package/../evil.txt", data: "x" }]), target);
    assert.equal(result.ok, false);
    assert.equal(existsSync(target), false);
    assert.equal(existsSync(join(dir, "evil.txt")), false);
  });

  it("will not unpack over something that is already there", async () => {
    const target = join(dir, "staged");
    await stageArchive(archive(GOOD), target);
    await assert.rejects(stageArchive(archive(GOOD), target), /already exists/);
  });
});

describe("inspectArchive: trailing zeros", () => {
  it("a small gzip that inflates to hundreds of megabytes of zeros after the archive ends is read in bounded time", async () => {
    const zeros = gzipSync(Buffer.alloc(64 * 1024 * 1024));
    const file = join(dir, "zeros.tgz");
    writeFileSync(file, zeros);
    const started = Date.now();
    const result = await inspectArchive(file);
    assert.equal(result.ok, false);
    assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
  });

  it("a good archive followed by a long run of zeros is still accepted, and file bodies of zeros are still counted", async () => {
    const good = tarBytes([{ name: "package/", type: "5" }, { name: "package/zeros.bin", data: Buffer.alloc(1024 * 1024) }]);
    const file = join(dir, "padded.tgz");
    writeFileSync(file, gzipSync(Buffer.concat([good, Buffer.alloc(32 * 1024 * 1024)])));
    const result = await inspectArchive(file);
    assert.equal(result.ok, true, JSON.stringify(result));
    if (result.ok) assert.equal(result.unpackedBytes, 1024 * 1024);
  });
});

describe("inspectArchive: what follows a file of zeros is still inspected", () => {
  it("entries after a zero-filled file are listed and checked, whatever the chunk boundaries", async () => {
    for (const size of [4096, 8192, 16384 - 512, 16384, 16384 + 512, 65536, 1024 * 1024]) {
      const archive = tarBytes([
        { name: "package/", type: "5" },
        { name: "package/zeros.bin", data: Buffer.alloc(size) },
        { name: "package/evil-link", type: "2", linkname: "/etc/passwd" },
      ]);
      const file = join(dir, `zeros-${size}.tgz`);
      writeFileSync(file, gzipSync(archive));
      const result = await inspectArchive(file);
      assert.equal(result.ok, false, `size ${size}: the entry after the zeros was not inspected`);
      if (!result.ok) assert.match(result.problems.join("\n"), /symbolic link/);
    }
  });

  it("what follows the end-of-archive marker is not read as entries, like the extractor", async () => {
    const first = tarBytes([{ name: "package/a.txt", data: "a" }]);
    const second = tarBytes([{ name: "package/after.txt", data: "after" }]);
    const file = join(dir, "after-eof.tgz");
    writeFileSync(file, gzipSync(Buffer.concat([first, second])));
    const result = await inspectArchive(file);
    assert.equal(result.ok, true, JSON.stringify(result));
    if (result.ok) assert.deepEqual(result.entries.map((entry) => entry.path), ["package/a.txt"]);
  });
});


// The node-tar advisories fixed in tar 8 (PAX record parsing, linkpath injection, symlink escapes): whatever a PAX
// header says, a path is judged as the reader resolves it, and nothing but files and folders reaches the disk.
describe("PAX headers", () => {
  it("judges the path a PAX header gives, not the one in the plain header", async () => {
    const parent = await problemsOf([{ name: "package/", type: "5" }, { name: "package/ok.txt", data: "x", pax: { path: "package/../../escape.txt" } }]);
    assert.match(parent, /"\.\."/);
    const absolute = await problemsOf([{ name: "package/", type: "5" }, { name: "package/ok.txt", data: "x", pax: { path: "/etc/escape.txt" } }]);
    assert.match(absolute, /absolute/);
  });

  it("keeps a newline inside a PAX value as part of the path, and refuses it as a control character", async () => {
    const problems = await problemsOf([{ name: "package/", type: "5" }, { name: "package/ok.txt", data: "x", pax: { path: "package/a\n30 path=package/forged.txt" } }]);
    assert.match(problems, /control/);
  });

  it("refuses an archive whose global PAX header sets a link target, and writes nothing", async () => {
    const destination = join(dir, "staged");
    const result = await stageArchive(archive([{ name: "pax_global_header", type: "g", pax: { linkpath: "/etc/passwd" } }, ...GOOD]), destination);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.problems.join("\n"), /the archive is damaged: .*global PAX header/);
    assert.equal(existsSync(destination), false);
  });
});

// What follows the end-of-archive marker is never inflated: neither the inspector nor the extractor reads past it, so a
// small trailer that would inflate to hundreds of megabytes costs nothing, at inspection or when unpacking.
describe("the end-of-archive marker", () => {
  const goodThenZeros = async (megabytes: number): Promise<string> => {
    const file = join(dir, "trailer.tgz");
    const gzip = createGzip();
    const chunks: Buffer[] = [];
    gzip.on("data", (chunk: Buffer) => chunks.push(chunk));
    const done = new Promise((resolve) => gzip.on("end", resolve));
    gzip.write(tarBytes(GOOD));
    const zeros = Buffer.alloc(1024 * 1024);
    for (let i = 0; i < megabytes; i += 1) if (!gzip.write(zeros)) await new Promise((resolve) => gzip.once("drain", resolve));
    gzip.end();
    await done;
    writeFileSync(file, Buffer.concat(chunks));
    return file;
  };

  it("inspects and unpacks a good archive followed by 512 MiB of zeros quickly, without counting them", async () => {
    const file = await goodThenZeros(512);
    assert.ok(statSync(file).size < 2 * 1024 * 1024, "the trailer compresses to almost nothing");
    const started = Date.now();
    const destination = join(dir, "staged");
    const result = await stageArchive(file, destination);
    const took = Date.now() - started;
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.ok(took < 5000, `took ${took} ms`);
    assert.equal(readFileSync(join(destination, "migrations", "0001_init.sql"), "utf8"), "create table t (id int);");
  });
});

describe("follow-ups of the tar 8 review", () => {
  it("refuses an empty segment in a path, which the extractor would refuse only after inspection", async () => {
    const problems = await problemsOf([{ name: "package/", type: "5" }, { name: "package//x.txt", data: "x" }]);
    assert.match(problems, /empty segment/);
  });

  it("never calls an archive cut inside its first header empty", async () => {
    const file = join(dir, "cut-header.tgz");
    writeFileSync(file, gzipSync(tarBytes(GOOD).subarray(0, 300)));
    const result = await inspectArchive(file);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.doesNotMatch(result.problems.join("\n"), /empty/);
      assert.match(result.problems.join("\n"), /damaged/);
    }
  });

  it("still calls an archive of only end-of-archive blocks empty", async () => {
    const result = await inspectArchive(archive([]));
    assert.equal(result.ok, false);
    if (!result.ok) assert.deepEqual(result.problems, ["the archive is empty"]);
  });

  it("accepts a global PAX comment, as git archive writes", async () => {
    const result = await inspectArchive(archive([{ name: "pax_global_header", type: "g", pax: { comment: "0123456789abcdef" } }, ...GOOD]));
    assert.equal(result.ok, true, JSON.stringify(result));
  });

  it("inspects a long name given by a PAX path, not the short one in the plain header", async () => {
    const long = `package/${"a".repeat(120)}.txt`;
    const result = await inspectArchive(archive([...GOOD, { name: "package/short.txt", data: "x", pax: { path: long } }]));
    assert.equal(result.ok, true, JSON.stringify(result));
    if (result.ok) {
      assert.ok(result.entries.some((entry) => entry.path === long));
      assert.ok(!result.entries.some((entry) => entry.path === "package/short.txt"));
    }
  });
});
