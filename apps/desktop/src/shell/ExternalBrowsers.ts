import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { parseWebExternalUrl } from "../electron/ElectronShell.ts";

const desktopFiles = Effect.fn("ExternalBrowsers.desktopFiles")(function* (
  ids: ReadonlySet<string>,
) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const env = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const dataHome = env.XDG_DATA_HOME || path.join(home, ".local/share");
  const dataDirs = env.XDG_DATA_DIRS || "/usr/local/share:/usr/share";
  const roots = new Set(
    [dataHome, ...dataDirs.split(":")].filter(path.isAbsolute).map(path.normalize),
  );
  const files = new Map<string, string>();
  for (const root of roots) {
    const dir = path.join(root, "applications");
    const entries = yield* fs
      .readDirectory(dir, { recursive: true })
      .pipe(Effect.orElseSucceed(() => []));
    for (const relativePath of entries) {
      const id = relativePath.split(path.sep).join("-");
      if (ids.has(id) && !files.has(id)) files.set(id, path.join(dir, relativePath));
    }
    if (files.size === ids.size) break;
  }
  return files;
});

function readDesktopEntry(text: string) {
  const section = text.split(/^\[/m).find((part) => part.startsWith("Desktop Entry]"));
  const fields = new Map<string, string>();
  for (const line of section?.split(/\r?\n/) ?? []) {
    const equals = line.indexOf("=");
    if (equals > 0) fields.set(line.slice(0, equals), line.slice(equals + 1).trim());
  }
  return fields;
}

const browserNameKey = (name: string) => name.toLowerCase().replace(/ browser$/, "");

const discover = Effect.fn("ExternalBrowsers.discover")(function* (safeUrl: string) {
  const platform = yield* HostProcess.Platform;
  if (platform !== "linux") return [];
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const scheme = new URL(safeUrl).protocol.slice(0, -1);
  const stdout = yield* Effect.scoped(
    spawner.string(
      ChildProcess.make("gio", ["mime", `x-scheme-handler/${scheme}`], {
        env: { LC_ALL: "C" },
        extendEnv: true,
        stdin: "ignore",
        stderr: "ignore",
      }),
    ),
  );
  const defaultId = /^Default application for .*: (.+\.desktop)$/m.exec(stdout)?.[1];
  const registered = stdout.match(/^Registered applications:\r?\n((?:\t[^\r\n]+\r?\n?)*)/m)?.[1];
  const ids = new Set(registered?.match(/^\t[^\r\n]+\.desktop$/gm)?.map((line) => line.trim()));
  if (defaultId) ids.add(defaultId);
  if (ids.size === 0) return [];

  const files = yield* desktopFiles(ids);
  const entries = yield* Effect.forEach(
    files,
    ([id, path]) =>
      fs.readFileString(path).pipe(
        Effect.orElseSucceed(() => ""),
        Effect.map((text) => ({ id, path, fields: readDesktopEntry(text) })),
      ),
    { concurrency: "unbounded" },
  );
  const defaultName = entries.find(({ id }) => id === defaultId)?.fields.get("Name");
  // Generated default entries can use a shorter name than the system-wide browser entry.
  const seen = new Set(defaultName ? [browserNameKey(defaultName)] : []);
  return entries
    .flatMap(({ id, path, fields }) => {
      const name = fields.get("Name");
      if (
        id === defaultId ||
        !name ||
        fields.get("Type") !== "Application" ||
        fields.get("Hidden") === "true" ||
        fields.get("NoDisplay") === "true" ||
        !fields.get("Categories")?.split(";").includes("WebBrowser")
      ) {
        return [];
      }
      const nameKey = browserNameKey(name);
      if (seen.has(nameKey)) return [];
      seen.add(nameKey);
      return [{ id, name, path }];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
});

export const listExternalBrowsers = Effect.fn("ExternalBrowsers.list")(function* (url: string) {
  const safeUrl = Option.getOrNull(parseWebExternalUrl(url));
  if (safeUrl === null) return [];
  const browsers = yield* discover(safeUrl).pipe(
    Effect.timeout("2 seconds"),
    Effect.orElseSucceed(() => []),
  );
  return browsers.map(({ id, name }) => ({ id, name }));
});

export const openInExternalBrowser = Effect.fn("ExternalBrowsers.open")(function* (
  url: string,
  browserId: string,
) {
  const safeUrl = Option.getOrNull(parseWebExternalUrl(url));
  if (safeUrl === null) return false;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.gen(function* () {
    const browsers = yield* discover(safeUrl);
    const browser = browsers.find(({ id }) => id === browserId);
    if (!browser) return false;
    const exitCode = yield* spawner.exitCode(
      ChildProcess.make("gio", ["launch", browser.path, safeUrl], {
        // GIO exits after handing off the URL. Its browser child must survive Effect scope cleanup.
        detached: false,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      }),
    );
    return exitCode === 0;
  }).pipe(
    Effect.timeout("5 seconds"),
    Effect.orElseSucceed(() => false),
  );
});
