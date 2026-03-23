import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserServerState } from "./server-context.js";

vi.mock("./chrome-mcp.js", () => ({
  closeChromeMcpSession: vi.fn(async () => true),
  ensureChromeMcpAvailable: vi.fn(async () => {}),
  focusChromeMcpTab: vi.fn(async () => {}),
  listChromeMcpTabs: vi.fn(async () => [
    { targetId: "7", title: "", url: "https://example.com", type: "page" },
  ]),
  openChromeMcpTab: vi.fn(async () => ({
    targetId: "8",
    title: "",
    url: "https://openclaw.ai",
    type: "page",
  })),
  closeChromeMcpTab: vi.fn(async () => {}),
  getChromeMcpPid: vi.fn(() => 4321),
}));

let createBrowserRouteContext: typeof import("./server-context.js").createBrowserRouteContext;
let chromeMcp: typeof import("./chrome-mcp.js");

function makeState(): BrowserServerState {
  return {
    server: null,
    port: 0,
    resolved: {
      enabled: true,
      evaluateEnabled: true,
      controlPort: 18791,
      cdpPortRangeStart: 18800,
      cdpPortRangeEnd: 18899,
      cdpProtocol: "http",
      cdpHost: "127.0.0.1",
      cdpIsLoopback: true,
      remoteCdpTimeoutMs: 1500,
      remoteCdpHandshakeTimeoutMs: 3000,
      color: "#FF4500",
      headless: false,
      noSandbox: false,
      attachOnly: false,
      defaultProfile: "chrome-live",
      profiles: {
        "chrome-live": {
          cdpPort: 18801,
          color: "#0066CC",
          driver: "existing-session",
          attachOnly: true,
          userDataDir: "/tmp/brave-profile",
        },
      },
      extraArgs: [],
      ssrfPolicy: { dangerouslyAllowPrivateNetwork: true },
    },
    profiles: new Map(),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

beforeEach(async () => {
  vi.resetModules();
  ({ createBrowserRouteContext } = await import("./server-context.js"));
  chromeMcp = await import("./chrome-mcp.js");
  vi.mocked(chromeMcp.closeChromeMcpSession).mockResolvedValue(true);
  vi.mocked(chromeMcp.ensureChromeMcpAvailable).mockResolvedValue(undefined);
  vi.mocked(chromeMcp.focusChromeMcpTab).mockResolvedValue(undefined);
  vi.mocked(chromeMcp.listChromeMcpTabs).mockResolvedValue([
    { targetId: "7", title: "", url: "https://example.com", type: "page" },
  ]);
  vi.mocked(chromeMcp.openChromeMcpTab).mockResolvedValue({
    targetId: "8",
    title: "",
    url: "https://openclaw.ai",
    type: "page",
  });
  vi.mocked(chromeMcp.closeChromeMcpTab).mockResolvedValue(undefined);
  vi.mocked(chromeMcp.getChromeMcpPid).mockReturnValue(4321);
});

describe("browser server-context existing-session profile", () => {
  it("routes tab operations through the Chrome MCP backend", async () => {
    fs.mkdirSync("/tmp/brave-profile", { recursive: true });
    const state = makeState();
    const ctx = createBrowserRouteContext({ getState: () => state });
    const live = ctx.forProfile("chrome-live");

    vi.mocked(chromeMcp.listChromeMcpTabs)
      .mockResolvedValueOnce([
        { targetId: "7", title: "", url: "https://example.com", type: "page" },
      ])
      .mockResolvedValueOnce([
        { targetId: "7", title: "", url: "https://example.com", type: "page" },
      ])
      .mockResolvedValueOnce([
        { targetId: "7", title: "", url: "https://example.com", type: "page" },
        { targetId: "8", title: "", url: "https://openclaw.ai", type: "page" },
      ])
      .mockResolvedValueOnce([
        { targetId: "7", title: "", url: "https://example.com", type: "page" },
        { targetId: "8", title: "", url: "https://openclaw.ai", type: "page" },
      ])
      .mockResolvedValueOnce([
        { targetId: "7", title: "", url: "https://example.com", type: "page" },
        { targetId: "8", title: "", url: "https://openclaw.ai", type: "page" },
      ]);

    await live.ensureBrowserAvailable();
    const tabs = await live.listTabs();
    expect(tabs.map((tab) => tab.targetId)).toEqual(["7"]);

    const opened = await live.openTab("https://openclaw.ai");
    expect(opened.targetId).toBe("8");

    const selected = await live.ensureTabAvailable();
    expect(selected.targetId).toBe("8");

    await live.focusTab("7");
    await live.stopRunningBrowser();

    expect(chromeMcp.ensureChromeMcpAvailable).toHaveBeenCalledWith(
      "chrome-live",
      "/tmp/brave-profile",
    );
    expect(chromeMcp.listChromeMcpTabs).toHaveBeenCalledWith("chrome-live", "/tmp/brave-profile");
    expect(chromeMcp.openChromeMcpTab).toHaveBeenCalledWith(
      "chrome-live",
      "https://openclaw.ai",
      "/tmp/brave-profile",
    );
    expect(chromeMcp.focusChromeMcpTab).toHaveBeenCalledWith(
      "chrome-live",
      "7",
      "/tmp/brave-profile",
    );
    expect(chromeMcp.closeChromeMcpSession).toHaveBeenCalledWith("chrome-live");
  });

  it("waits for tabs to become available after existing-session attach succeeds", async () => {
    vi.useFakeTimers();
    fs.mkdirSync("/tmp/brave-profile", { recursive: true });
    const state = makeState();
    const ctx = createBrowserRouteContext({ getState: () => state });
    const live = ctx.forProfile("chrome-live");

    vi.mocked(chromeMcp.listChromeMcpTabs)
      .mockRejectedValueOnce(new Error("attach prompt still pending"))
      .mockRejectedValueOnce(new Error("tabs not ready yet"))
      .mockResolvedValueOnce([
        { targetId: "7", title: "", url: "https://example.com", type: "page" },
      ]);

    const promise = live.ensureBrowserAvailable();
    await vi.advanceTimersByTimeAsync(400);
    await expect(promise).resolves.toBeUndefined();

    expect(chromeMcp.ensureChromeMcpAvailable).toHaveBeenCalledWith(
      "chrome-live",
      "/tmp/brave-profile",
    );
    expect(chromeMcp.listChromeMcpTabs).toHaveBeenCalledTimes(3);
  });

  it("waits for tabs to become available when probing existing-session reachability", async () => {
    vi.useFakeTimers();
    fs.mkdirSync("/tmp/brave-profile", { recursive: true });
    const state = makeState();
    const ctx = createBrowserRouteContext({ getState: () => state });
    const live = ctx.forProfile("chrome-live");

    vi.mocked(chromeMcp.listChromeMcpTabs)
      .mockRejectedValueOnce(new Error("attach prompt still pending"))
      .mockResolvedValueOnce([
        { targetId: "7", title: "", url: "https://example.com", type: "page" },
      ]);

    const promise = live.isReachable(300);
    await vi.advanceTimersByTimeAsync(200);
    await expect(promise).resolves.toBe(true);
    expect(chromeMcp.listChromeMcpTabs).toHaveBeenCalledTimes(2);
  });

  it("respects short probe timeouts when tabs never become available", async () => {
    vi.useFakeTimers();
    fs.mkdirSync("/tmp/brave-profile", { recursive: true });
    const state = makeState();
    const ctx = createBrowserRouteContext({ getState: () => state });
    const live = ctx.forProfile("chrome-live");

    vi.mocked(chromeMcp.listChromeMcpTabs)
      .mockRejectedValueOnce(new Error("attach still pending"))
      .mockRejectedValueOnce(new Error("attach still pending"));

    const promise = live.isReachable(300);
    let settled = false;
    void promise.finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(400);
    await Promise.resolve();
    expect(settled).toBe(true);
    await expect(promise).resolves.toBe(false);
    expect(chromeMcp.listChromeMcpTabs).toHaveBeenCalledTimes(2);
  });

  it("waits for tabs to become available when listing Chrome MCP profiles", async () => {
    vi.useFakeTimers();
    fs.mkdirSync("/tmp/brave-profile", { recursive: true });
    const state = makeState();
    const ctx = createBrowserRouteContext({ getState: () => state });

    vi.mocked(chromeMcp.listChromeMcpTabs)
      .mockRejectedValueOnce(new Error("attach prompt still pending"))
      .mockResolvedValueOnce([
        { targetId: "7", title: "", url: "https://example.com", type: "page" },
      ])
      .mockResolvedValueOnce([
        { targetId: "7", title: "", url: "https://example.com", type: "page" },
      ]);

    const promise = ctx.listProfiles();
    let settled = false;
    void promise.finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(400);
    await Promise.resolve();
    expect(settled).toBe(true);
    await expect(promise).resolves.toEqual([
      expect.objectContaining({
        name: "chrome-live",
        running: true,
        tabCount: 1,
        transport: "chrome-mcp",
      }),
    ]);
    expect(chromeMcp.listChromeMcpTabs).toHaveBeenCalledTimes(3);
  });

  it("keeps profile listing probes bounded when attach never becomes ready", async () => {
    vi.useFakeTimers();
    fs.mkdirSync("/tmp/brave-profile", { recursive: true });
    const state = makeState();
    const ctx = createBrowserRouteContext({ getState: () => state });

    vi.mocked(chromeMcp.listChromeMcpTabs).mockRejectedValue(new Error("attach still pending"));

    const promise = ctx.listProfiles();
    await vi.advanceTimersByTimeAsync(400);
    await expect(promise).resolves.toEqual([
      expect.objectContaining({
        name: "chrome-live",
        running: false,
        tabCount: 0,
        transport: "chrome-mcp",
      }),
    ]);
    expect(chromeMcp.listChromeMcpTabs).toHaveBeenCalledTimes(2);
  });
});
