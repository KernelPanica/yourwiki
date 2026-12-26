import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  mkdtemp,
  readFile,
  writeFile,
  rm,
  mkdir,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip, gzipSync } from "node:zlib";
import { install } from "../../docker/install_google_fonts.mjs";
const require = createRequire(
  new URL("../../apps/server/package.json", import.meta.url),
);
const tar = require("tar-stream");
const revision = "a".repeat(40),
  older = "b".repeat(40),
  font = Buffer.from([0, 1, 0, 0, 12, 34, 56, 78]);
const sha = (data) => createHash("sha256").update(data).digest("hex");
async function archive(entries) {
  const pack = tar.pack(),
    chunks = [];
  const consume = (pipeline(
    pack,
    createGzip(),
    new Writable({
      write(chunk, encoding, next) {
        chunks.push(chunk);
        next();
      },
    }),
  ));
  for (const entry of entries)
    await new Promise((resolve, reject) =>
      pack.entry(
        { name: entry.name, type: entry.type ?? "file", ...entry.header },
        entry.data ?? "",
        (error) => (error ? reject(error) : resolve()),
      ),
    );
  pack.finalize();
  await consume;
  return Buffer.concat(chunks);
}
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "google-fonts-test-"));
  t.after(async () => (await rm(root, { recursive: true, force: true })));
  return root;
}
const response = (body) => ({
  ok: true,
  status: 200,
  body: Readable.from([
    ...(function* () {
      for (let i = 0; i < body.length; i += 113)
        yield body.subarray(i, i + 113);
    })(),
  ]),
});
function metadata(name, filename = "Regular.ttf", license = "OFL") {
  return `name: "${name}"\nlicense: "${license}"\ncopyright: "Fixture copyright"\nsubsets: "latin"\nfonts {\n filename: "${filename}"\n style: "normal"\n weight: 600\n}\n`;
}
test("bounded synthetic 1000-family stream preserves pinned SHA, hashes, licences, metadata, Anton and cache", async (t) => {
  const root = await fixture(t),
    bundled = join(root, "bundled"),
    directory = join(root, "catalogue");
  await mkdir(bundled);
  const anton = Buffer.from([0, 1, 0, 0, 11, 22, 33]);
  await writeFile(join(bundled, "Anton-Regular.ttf"), anton);
  await writeFile(
    join(bundled, "OFL.txt"),
    "SIL OPEN FONT LICENSE bundled Cyrillic",
  );
  const entries = [];
  for (let i = 0; i < 1000; i++) {
    const family = "family" + String(i).padStart(4, "0"),
      name = i === 0 ? "Anton" : "Family " + i,
      filename =
        i === 0
          ? "Anton-Regular.ttf"
          : i === 1
            ? "Variable[wght].ttf"
            : "Regular.ttf",
      prefix = "fonts-" + revision + "/ofl/" + family + "/";
    entries.push(
      { name: prefix + "METADATA.pb", data: metadata(name, filename) },
      { name: prefix + filename, data: font },
    );
    if (i !== 2)
      entries.push({
        name: prefix + "OFL.txt",
        data: "Fixture copyright\nSIL OPEN FONT LICENSE fixture terms",
      });
  }
  entries.push(
    { name: "fonts-" + revision + "/README.md", data: "ignored" },
    {
      name: "fonts-" + revision + "/ofl/ignored/link.ttf",
      type: "symlink",
      header: { linkname: "/private" },
    },
  );
  const compressed = await archive(entries);
  assert.ok(compressed.length < 500000);
  let calls = 0;
  const result = await install(directory, revision, {
    bundledDirectory: bundled,
    fetchImpl: async (url) => {
      calls++;
      assert.equal(
        url,
        "https://codeload.github.com/google/fonts/tar.gz/" + revision,
      );
      return response(compressed);
    },
    print: () => {},
  });
  assert.equal(result.revision, revision);
  assert.equal(result.families.length, 1000);
  assert.equal(calls, 1);
  const antonFamily = result.families.find((f) => f.name === "Anton");
  assert.ok(antonFamily.subsets.includes("cyrillic"));
  assert.equal(antonFamily.fonts[0].stamp, sha(anton));
  assert.equal(
    antonFamily.fonts[0].source,
    "MuratKaribay/AntonFont@fd0cd06f2bc9602757fe3065e33772ab3b9b7b7f",
  );
  assert.deepEqual(
    await readFile(join(directory, antonFamily.fonts[0].path)),
    anton,
  );
  const fallback = result.families.find((f) => f.name === "Family 2");
  assert.match(
    await readFile(join(directory, fallback.licenses[0]), "utf8"),
    /^Fixture copyright\n\nSIL OPEN FONT LICENSE/,
  );
  assert.equal(fallback.fonts[0].stamp, sha(font));
  assert.equal(fallback.fonts[0].declared, true);
  assert.equal(fallback.fonts[0].style, "normal");
  assert.equal(fallback.fonts[0].weight, "600");
  assert.equal(
    result.families.find((f) => f.name === "Family 1").fonts[0].weight,
    "100 900",
  );
  assert.equal(
    (await stat(join(directory, "google-fonts.json"))).mode & 0o777,
    0o644,
  );
  assert.equal(JSON.stringify(result).includes("metadata"), false);
  assert.deepEqual(
    JSON.parse(await readFile(join(directory, "google-fonts.json"), "utf8")),
    result,
  );
  const cached = await install(directory, revision, {
    fetchImpl: () => assert.fail("Cached revision must not download"),
    print: () => {},
  });
  assert.deepEqual(cached, result);
});
test("incomplete or corrupt archive keeps existing manifest atomic and removes temporary files", async (t) => {
  const root = await fixture(t),
    manifest = join(root, "google-fonts.json"),
    saved = JSON.stringify({ revision: older, families: [] });
  await writeFile(manifest, saved);
  for (const entries of [
    [
      { name: "root/ofl/test/METADATA.pb", data: metadata("Test") },
      { name: "root/ofl/test/Regular.ttf", data: font },
      { name: "root/ofl/test/OFL.txt", data: "SIL OPEN FONT LICENSE" },
    ],
    [{ name: "root/ofl/test/Regular.ttf", data: "not a font" }],
    [{ name: "root/ofl/../escape.ttf", data: font }],
  ]) {
    const body = await archive(entries);
    await assert.rejects(
      install(root, revision, {
        fetchImpl: async () => response(body),
        print: () => {},
      }),
      /Incomplete|Invalid upstream/,
    );
    assert.equal(await readFile(manifest, "utf8"), saved);
  }
});
test("invalid revision and HTTP/truncated download are rejected without publishing a manifest", async (t) => {
  const root = await fixture(t);
  for (const value of ["main", "a".repeat(39), null])
    await assert.rejects(
      install(root, value, {
        fetchImpl: () => assert.fail("No request"),
        print: () => {},
      }),
      /full Google Fonts commit SHA/,
    );
  await assert.rejects(
    install(root, revision, {
      fetchImpl: async () => ({ ok: false, status: 503 }),
      print: () => {},
    }),
    /HTTP 503/,
  );
  await assert.rejects(
    install(root, revision, {
      fetchImpl: async () => response(Buffer.from("not gzip")),
      print: () => {},
    }),
  );
  await assert.rejects(
    stat(join(root, "google-fonts.json")),
    (error) => error.code === "ENOENT",
  );
});
test("oversized upstream entry is refused from its header without allocating its body", async (t) => {
  const root = await fixture(t),
    header = Buffer.alloc(512);
  header.write("root/ofl/test/large.ttf");
  header.write("0000644\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write(
    (100 * 1024 * 1024 + 1).toString(8).padStart(11, "0") + "\0",
    124,
  );
  header.write("00000000000\0", 136);
  header.fill(32, 148, 156);
  header[156] = 48;
  header.write("ustar\0", 257);
  header.write("00", 263);
  header.write(
    [...header]
      .reduce((a, b) => a + b, 0)
      .toString(8)
      .padStart(6, "0") + "\0 ",
    148,
  );
  await assert.rejects(
    install(root, revision, {
      fetchImpl: async () => response(gzipSync(header)),
      print: () => {},
    }),
    /Unexpectedly large upstream file/,
  );
});
