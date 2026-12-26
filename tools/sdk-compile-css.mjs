import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Each Docker build stage installs either web or server dependencies in isolation.
const manifests = ["web","server"].map(name => new URL("../apps/" + name + "/package.json", import.meta.url));
const root = manifests.find(manifest => existsSync(new URL("./node_modules/@yourworkspace/client/package.json", manifest)));
if (!root) throw new Error("Install the Wiki web or server dependencies before compiling its theme");
const entry = createRequire(root).resolve("@yourworkspace/client/compile-css");
export const { apiKeyPaletteModule, compileInstallationCss } = await import(pathToFileURL(entry).href);
