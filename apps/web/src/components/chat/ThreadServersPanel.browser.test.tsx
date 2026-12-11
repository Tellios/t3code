import {
  EnvironmentId,
  ThreadId,
  type DiscoveredLocalServer,
  type NxtvironInstance,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const shell = vi.hoisted(() => ({
  openExternal: vi.fn(async (_url: string, _browserId?: string) => undefined),
  listExternalBrowsers: vi.fn(),
}));
const showContextMenu = vi.hoisted(() => vi.fn());

vi.mock("~/env", () => ({ isElectron: true }));
vi.mock(import("../../state/portForwards"), async (importOriginal) => ({
  ...(await importOriginal()),
  canForwardPorts: () => true,
  useForwardLocality: () => "remote" as const,
  usePortForwards: () => [],
  forwardPort: (async (environmentId: string, remotePort: number) => ({
    environmentId,
    remotePort,
    localPort: 45000,
  })) as never,
}));
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
}));
vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironment: (() => ({
    connection: { phase: "connected" },
    entry: { target: { _tag: "BearerConnectionTarget", connectionId: "saved:remote" } },
    serverConfig: null,
  })) as never,
}));
vi.mock(import("../../localApi"), async (importOriginal) => ({
  ...(await importOriginal()),
  readLocalApi: (() => ({ shell, contextMenu: { show: showContextMenu } })) as never,
}));

const mocks = vi.hoisted(() => ({
  servers: [] as ReadonlyArray<DiscoveredLocalServer>,
  instances: [] as ReadonlyArray<NxtvironInstance>,
  run: vi.fn(),
}));

vi.mock(import("../../portDiscoveryState"), async (importOriginal) => ({
  ...(await importOriginal()),
  useThreadDiscoveredPorts: () => mocks.servers,
  useThreadNxtvironInstances: () => mocks.instances,
}));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() => mocks.run) as never,
}));
vi.mock(import("../../state/preview"), async () => {
  const { Atom } = await import("effect/reactivity");
  const denied = Atom.make(false);
  const granted = Atom.make(true);
  return {
    previewEnvironment: {
      open: {},
      stopLocalServer: { permissionAtom: () => denied },
      nxtvironInstanceAction: { permissionAtom: () => granted },
    } as never,
  };
});

import { render } from "../../../test/render";
import { ThreadServersPanel } from "./ThreadServersPanel";

const setup = (input: {
  readonly servers?: ReadonlyArray<DiscoveredLocalServer>;
  readonly instances?: ReadonlyArray<NxtvironInstance>;
}) => {
  mocks.servers = input.servers ?? [];
  mocks.instances = input.instances ?? [];
  mocks.run.mockReset();
  mocks.run.mockResolvedValue({ _tag: "Success", value: undefined });
  shell.openExternal.mockClear();
  shell.listExternalBrowsers.mockReset().mockResolvedValue([]);
  showContextMenu.mockReset().mockResolvedValue(null);
};

const panel = (threadId: string) => (
  <ThreadServersPanel
    environmentId={EnvironmentId.make("env")}
    threadId={ThreadId.make(threadId)}
  />
);

const instance = (
  ref: string,
  state: NxtvironInstance["state"],
  ports: Record<string, number> = {},
): NxtvironInstance => ({
  ref,
  process: ref.split("#")[0]!,
  id: ref.split("#")[1]!,
  branch: "main",
  status: state,
  state,
  ports,
  proxyHostname: null,
  url: null,
  workingDir: "/work/repo",
  configPath: "/work/repo/nxtviron.yaml",
});

it("pages servers four at a time, collapses back, and resets on thread switch", async () => {
  setup({
    servers: Array.from(
      { length: 10 },
      (_, index) =>
        ({
          pid: index,
          port: 3000 + index,
          url: `http://localhost:${3000 + index}`,
          terminal: null,
          processName: "node",
        }) as DiscoveredLocalServer,
    ),
  });
  await using screen = await render(panel("a"));
  const count = (selector: string) => screen.container.querySelectorAll(selector).length;
  const expectRows = (rows: number) => vi.waitFor(() => expect(count("li")).toBe(rows));

  await expectRows(4);
  await page.getByRole("button", { name: "Show 4 more" }).click();
  await expectRows(8);
  expect(count("[data-thread-details-server-overflow]")).toBe(4);
  await page.getByRole("button", { name: "Show 2 more" }).click();
  await expectRows(10);
  await page.getByRole("button", { name: "Show less" }).click();
  await expectRows(4);

  await page.getByRole("button", { name: "Show 4 more" }).click();
  await expectRows(8);
  await screen.rerender(panel("b"));
  await expectRows(4);
  await screen.rerender(panel("a"));
  await expectRows(4);
});

it("opens a remote server in the system browser through the forward a modified click starts", async () => {
  setup({
    servers: [
      { pid: 1, port: 3000, url: "http://localhost:3000", terminal: null, processName: "node" },
    ] as DiscoveredLocalServer[],
  });
  await using _screen = await render(panel("a"));
  await page.getByText("localhost:3000", { exact: true }).click({ modifiers: ["ControlOrMeta"] });
  await vi.waitFor(() =>
    expect(shell.openExternal).toHaveBeenCalledWith("http://localhost:45000/"),
  );
});

it("offers the link menu on a running nxtviron instance and leaves other right-clicks to Thread Details", async () => {
  setup({
    instances: [instance("api#main", "running", { http: 4100 })],
    servers: [
      {
        host: "127.0.0.1",
        pid: 7,
        port: 4200,
        url: "http://localhost:4200",
        terminal: null,
        processName: "node",
      },
    ],
  });
  shell.listExternalBrowsers.mockResolvedValue([{ id: "chromium.desktop", name: "Chromium" }]);
  showContextMenu
    .mockResolvedValueOnce("open-in-browser:chromium.desktop")
    .mockResolvedValueOnce("copy-link");
  const onDetailsContextMenu = vi.fn((event: React.MouseEvent) => event.preventDefault());
  using copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await using _screen = await render(<div onContextMenu={onDetailsContextMenu}>{panel("a")}</div>);
  const row = page.getByText("nxtviron - api", { exact: true });

  await row.click({ button: "right" });
  await vi.waitFor(() =>
    expect(shell.openExternal).toHaveBeenCalledExactlyOnceWith(
      "http://localhost:45000/",
      "chromium.desktop",
    ),
  );
  expect(showContextMenu.mock.lastCall?.[0]).toEqual([
    { id: "open-in-preview", label: "Open in integrated browser" },
    { id: "open-external", label: "Open in system browser" },
    { id: "open-in-browser:chromium.desktop", label: "Open in Chromium" },
    { id: "copy-link", label: "Copy Link" },
  ]);
  expect(onDetailsContextMenu).not.toHaveBeenCalled();

  await row.click({ button: "right" });
  await vi.waitFor(() => expect(copy).toHaveBeenCalledExactlyOnceWith("http://localhost:4100"));
  await page.getByText("localhost:4200", { exact: true }).click({ button: "right" });
  expect(onDetailsContextMenu).toHaveBeenCalledTimes(1);
  expect(showContextMenu).toHaveBeenCalledTimes(2);
});

it("offers each nxtviron instance the actions its state allows", async () => {
  setup({
    servers: [
      {
        host: "127.0.0.1",
        pid: 7,
        port: 4100,
        url: "http://localhost:4100",
        terminal: null,
        processName: "node",
      },
    ],
    instances: [
      instance("api#main", "running", { http: 4100 }),
      instance("web#main", "stopped"),
      instance("job#main", "missing"),
    ],
  });
  await using screen = await render(panel("a"));
  const actionNames = () =>
    Array.from(screen.container.querySelectorAll("li [aria-label]"), (node) =>
      node.getAttribute("aria-label"),
    );

  await vi.waitFor(() =>
    expect(actionNames()).toEqual([
      "Forward localhost:4100 to this machine",
      "Restart api#main",
      "Stop api#main",
      "Resume web#main",
      "Delete web#main",
      "Resume job#main",
      "Delete job#main",
    ]),
  );
  // The discovered server on the instance's port is the same server, so it is not listed twice.
  expect(screen.container.querySelectorAll("li")).toHaveLength(3);
  expect(screen.container.querySelector("li")?.textContent).toContain("nxtviron - api");
  expect(screen.container.querySelector("li")?.textContent).toContain("Running");

  await page.getByRole("button", { name: "Resume web#main" }).click();
  await vi.waitFor(() =>
    expect(mocks.run).toHaveBeenCalledWith({
      environmentId: EnvironmentId.make("env"),
      input: { ref: "web#main", action: "resume" },
    }),
  );

  await page.getByRole("button", { name: "Restart api#main" }).click();
  await vi.waitFor(() =>
    expect(mocks.run).toHaveBeenCalledWith({
      environmentId: EnvironmentId.make("env"),
      input: { ref: "api#main", action: "restart" },
    }),
  );
});
