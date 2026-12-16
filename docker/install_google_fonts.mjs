#!/usr/bin/env node
/** Install the Google Fonts catalogue from an exact commit; stream the archive. */
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import {
  mkdir,
  readFile,
  writeFile,
  rename,
  rm,
  readdir,
  stat,
  chmod,
} from "node:fs/promises";
import { dirname, join, resolve, relative, isAbsolute } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { parseArgs } from "node:util";
import { pathToFileURL, fileURLToPath } from "node:url";
// Resolve the existing declared dependency, not an undeclared host package.
const require = createRequire(
  new URL("../apps/server/package.json", import.meta.url),
);
const tar = require("tar-stream");
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const maxFileSize = 100 * 1024 * 1024;
async function exists(file) {
  try {
    return (await stat(file)).isFile();
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}
async function atomicWrite(file, data, mode) {
  await mkdir(dirname(file), { recursive: true });
  const temporary = file + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temporary, data, { flag: "wx", ...(mode ? { mode } : {}) });
    if (mode) await chmod(temporary, mode);
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}
function safeTarget(directory, name) {
  const target = resolve(directory, name),
    rel = relative(directory, target);
  if (
    isAbsolute(name) ||
    rel === ".." ||
    rel.startsWith("../") ||
    isAbsolute(rel)
  )
    throw Error("Invalid upstream archive path.");
  return target;
}
async function* walk(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) yield* walk(file);
    else if (entry.isFile()) yield file;
  }
}
export async function indexCatalogue(
  directory,
  revision,
  families,
  {
    bundledDirectory = new URL(
      "../wiki/static/wiki/fonts/office/anton/",
      import.meta.url,
    ),
    print = console.log,
  } = {},
) {
  const result = [];
  for (const family of families.values()) {
    if (!family.name || !family.fonts.length) continue;
    const metadata = family.metadata ?? "";
    delete family.metadata;
    if (!family.licenses.length) {
      const type = /^license:\s*"([^"]+)"/m.exec(metadata)?.[1] ?? "";
      if (!["OFL", "APACHE2"].includes(type))
        throw Error("Unknown upstream font licence.");
      const filename = type === "OFL" ? "OFL.txt" : "LICENSE.txt",
        marker = type === "OFL" ? "SIL OPEN FONT LICENSE" : "Apache License";
      let original;
      for await (const source of walk(join(directory, "google")))
        if (source.endsWith("/" + filename)) {
          const data = await readFile(source, "utf8");
          if (data.includes(marker)) {
            original = data;
            break;
          }
        }
      if (original === undefined) throw Error("Unknown upstream font licence.");
      const copyrights = [
        ...new Set(
          [...metadata.matchAll(/copyright:\s*"([^"]+)"/g)].map(
            (match) => match[1],
          ),
        ),
      ];
      const target = join(
        dirname(safeTarget(directory, family.fonts[0].path)),
        filename,
      );
      await atomicWrite(
        target,
        copyrights.join("\n") +
          "\n\n" +
          original.slice(original.indexOf(marker)),
      );
      family.licenses = [relative(directory, target).split("\\").join("/")];
    }
    const declared = new Set(
      [...metadata.matchAll(/filename:\s*"([^"]+)"/g)].map((match) => match[1]),
    );
    for (const font of family.fonts) {
      font.declared = declared.has(font.filename);
      const block =
        [...metadata.matchAll(/fonts\s*\{([^{}]*)\}/gs)]
          .map((match) => match[1])
          .find((block) => block.includes(`filename: "${font.filename}"`)) ??
        "";
      font.style =
        /style:\s*"([^"]+)"/.exec(block)?.[1] ??
        (font.filename.toLowerCase().includes("italic") ? "italic" : "normal");
      font.weight = font.filename.includes("wght")
        ? "100 900"
        : (/weight:\s*(\d+)/.exec(block)?.[1] ?? "400");
    }
    if (family.name === "Anton") {
      if (!family.subsets.includes("cyrillic")) family.subsets.push("cyrillic");
      const bundled =
        typeof bundledDirectory === "string"
          ? bundledDirectory
          : fileURLToPath(bundledDirectory);
      for (const font of family.fonts)
        if (
          font.filename === "Anton-Regular.ttf" &&
          (await exists(join(bundled, "Anton-Regular.ttf")))
        ) {
          const data = await readFile(join(bundled, "Anton-Regular.ttf")),
            target = safeTarget(directory, font.path);
          await atomicWrite(target, data);
          await atomicWrite(
            join(dirname(target), "OFL.txt"),
            await readFile(join(bundled, "OFL.txt")),
          );
          font.stamp = sha256(data);
          font.source =
            "MuratKaribay/AntonFont@fd0cd06f2bc9602757fe3065e33772ab3b9b7b7f";
        }
    }
    result.push(family);
  }
  result.sort((a, b) => {
    const left = a.name.toLowerCase(),
      right = b.name.toLowerCase();
    return left < right ? -1 : left > right ? 1 : 0;
  });
  if (result.length < 1000)
    throw Error(
      "Incomplete Google Fonts catalogue; existing manifest retained.",
    );
  const manifest = { revision, families: result };
  await atomicWrite(
    join(directory, "google-fonts.json"),
    JSON.stringify(manifest),
    0o644,
  );
  print(
    `Installed ${result.length} licensed families / ${result.reduce((count, family) => count + family.fonts.length, 0)} font files.`,
  );
  return manifest;
}
export async function install(
  directory,
  revision,
  { fetchImpl = fetch, print = console.log, bundledDirectory } = {},
) {
  directory = resolve(directory);
  await mkdir(directory, { recursive: true });
  if (revision === undefined) {
    const response = await fetchImpl(
      "https://api.github.com/repos/google/fonts/commits/main",
      { signal: AbortSignal.timeout(30000) },
    );
    if (!response.ok)
      throw Error(
        "Google Fonts revision lookup failed: HTTP " + response.status,
      );
    revision = (await response.json()).sha;
  }
  if (typeof revision !== "string" || !/^[0-9a-f]{40}$/.test(revision))
    throw Error("Use a full Google Fonts commit SHA.");
  const manifestPath = join(directory, "google-fonts.json");
  if (await exists(manifestPath)) {
    const old = JSON.parse(await readFile(manifestPath, "utf8"));
    if (old.revision === revision) {
      let complete = true;
      for (const family of old.families)
        for (const font of family.fonts)
          if (!(await exists(safeTarget(directory, font.path))))
            complete = false;
      if (complete) {
        print(
          `Already installed: ${old.families.length} families at ${revision}`,
        );
        return old;
      }
    }
  }
  print(
    `Downloading Google Fonts revision ${revision} (approximately 2.3 GiB of fonts)…`,
  );
  const controller = new AbortController();
  let timer;
  const deadline = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(
      () => controller.abort(Error("Google Fonts download timed out")),
      ms,
    );
    timer.unref?.();
  };
  deadline(30000);
  const families = new Map();
  let count = 0;
  try {
    const response = await fetchImpl(
      `https://codeload.github.com/google/fonts/tar.gz/${revision}`,
      { signal: controller.signal },
    );
    if (!response.ok)
      throw Error("Google Fonts download failed: HTTP " + response.status);
    if (!response.body) throw Error("Missing Google Fonts archive stream.");
    deadline(120000);
    const extract = tar.extract();
    extract.on("entry", (header, stream, next) => {
      stream.on("error", (error) => extract.destroy(error));
      (async () => {
        const parts = header.name.split("/").filter(Boolean);
        if (
          header.type !== "file" ||
          parts.length < 4 ||
          !["ofl", "apache", "ufl"].includes(parts[1])
        ) {
          for await (const ignored of stream) void ignored;
          return;
        }
        const segments = parts.slice(1);
        if (header.name.startsWith("/") || segments.includes(".."))
          throw Error("Invalid upstream archive path.");
        const name = segments.at(-1),
          isFont = /\.(ttf|otf)$/i.test(name);
        if (
          !isFont &&
          ![
            "METADATA.pb",
            "OFL.txt",
            "LICENSE.txt",
            "LICENCE.txt",
            "UFL.txt",
            "LICENSE",
          ].includes(name)
        ) {
          for await (const ignored of stream) void ignored;
          return;
        }
        if (
          !Number.isSafeInteger(header.size) ||
          header.size < 0 ||
          header.size > maxFileSize
        )
          throw Error("Unexpectedly large upstream file.");
        const chunks = [];
        let size = 0;
        for await (const chunk of stream) {
          size += chunk.length;
          if (size > maxFileSize || size > header.size)
            throw Error("Unexpectedly large upstream file.");
          chunks.push(chunk);
        }
        const data = Buffer.concat(chunks, size);
        if (
          isFont &&
          !["00010000", "4f54544f", "74746366"].includes(
            data.subarray(0, 4).toString("hex"),
          )
        )
          throw Error("Invalid upstream font.");
        const relativePath = "google/" + segments.join("/"),
          target = safeTarget(directory, relativePath);
        await atomicWrite(target, data);
        const key = parts.slice(1, 3).join("/");
        if (!families.has(key)) families.set(key, { fonts: [], licenses: [] });
        const family = families.get(key);
        if (name === "METADATA.pb") {
          const metadata = new TextDecoder("utf-8", { fatal: true }).decode(
            data,
          );
          family.name = /^name:\s*"([^"]+)"/m.exec(metadata)?.[1] ?? parts[2];
          family.subsets = [
            ...metadata.matchAll(/^subsets:\s*"([^"]+)"/gm),
          ].map((match) => match[1]);
          family.metadata = metadata;
        } else if (isFont) {
          family.fonts.push({
            path: relativePath,
            stamp: sha256(data),
            filename: name,
          });
          if (++count % 100 === 0) print(`Installed ${count} font files…`);
        } else family.licenses.push(relativePath);
      })().then(
        () => next(),
        (error) => extract.destroy(error),
      );
    });
    const input =
      response.body instanceof Readable
        ? response.body
        : Readable.fromWeb(response.body);
    await pipeline(
      input,
      new Transform({
        transform(chunk, encoding, callback) {
          deadline(120000);
          callback(null, chunk);
        },
      }),
      createGunzip(),
      extract,
      { signal: controller.signal },
    );
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  return indexCatalogue(directory, revision, families, {
    bundledDirectory,
    print,
  });
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const { values } = parseArgs({
    options: {
      directory: { type: "string", default: "instance/office-fonts" },
      revision: { type: "string" },
    },
  });
  try {
    await install(values.directory, values.revision);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
