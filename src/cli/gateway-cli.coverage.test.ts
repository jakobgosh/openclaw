import { Command } from "commander";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { withEnvOverride } from "../config/test-helpers.js";
import { GatewayLockError } from "../infra/gateway-lock.js";
import { SUPERVISOR_HINT_ENV_VARS } from "../infra/supervisor-markers.js";
import { createCliRuntimeCapture } from "./test-runtime-capture.js";

type DiscoveredBeacon = Awaited<
  ReturnType<typeof import("../infra/bonjour-discovery.js").discoverGatewayBeacons>
>[number];

const callGateway = vi.fn<(opts: unknown) => Promise<{ ok: true }>>(async () => ({ ok: true }));
const startGatewayServer = vi.fn<
  (port: number, opts?: unknown) => Promise<{ close: () => Promise<void> }>
>(async () => ({
  close: vi.fn(async () => {}),
}));
const setVerbose = vi.fn();
const forceFreePortAndWait = vi.fn<
  (port: number) => Promise<{ killed: unknown[]; waitedMs: number; escalatedToSigkill: boolean }>
>(async () => ({
  killed: [],
  waitedMs: 0,
  escalatedToSigkill: false,
}));
const serviceIsLoaded = vi.fn().mockResolvedValue(true);
const discoverGatewayBeacons = vi.fn<(opts: unknown) => Promise<DiscoveredBeacon[]>>(
  async () => [],
);
const gatewayStatusCommand = vi.fn<(opts: unknown) => Promise<void>>(async () => {});
const inspectPortUsage = vi.fn<(port: number) => Promise<import("../infra/ports.js").PortUsage>>(
  async (port: number) => ({
    port,
    status: "free",
    listeners: [],
    hints: [],
  }),
);
const formatPortDiagnostics = vi.fn((_diagnostics: unknown) => [] as string[]);
const runGatewayLoop = vi.fn(
  async (params: { start: () => Promise<{ close: () => Promise<void> }> }) => await params.start(),
);

const { runtimeLogs, runtimeErrors, defaultRuntime, resetRuntimeCapture } =
  createCliRuntimeCapture();

vi.mock(
  new URL("../../gateway/call.ts", new URL("./gateway-cli/call.ts", import.meta.url)).href,
  () => ({
    callGateway: (opts: unknown) => callGateway(opts),
    randomIdempotencyKey: () => "rk_test",
  }),
);

vi.mock("../gateway/server.js", () => ({
  startGatewayServer: (port: number, opts?: unknown) => startGatewayServer(port, opts),
}));

vi.mock("../globals.js", () => ({
  info: (msg: string) => msg,
  isVerbose: () => false,
  setVerbose: (enabled: boolean) => setVerbose(enabled),
}));

vi.mock("../runtime.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../runtime.js")>()),
  defaultRuntime,
}));

vi.mock("./ports.js", () => ({
  forceFreePortAndWait: (port: number) => forceFreePortAndWait(port),
}));

vi.mock("../daemon/service.js", () => ({
  resolveGatewayService: () => ({
    label: "LaunchAgent",
    loadedText: "loaded",
    notLoadedText: "not loaded",
    install: vi.fn(),
    uninstall: vi.fn(),
    stop: vi.fn(),
    restart: vi.fn(),
    isLoaded: serviceIsLoaded,
    readCommand: vi.fn(),
    readRuntime: vi.fn().mockResolvedValue({ status: "running" }),
  }),
}));

vi.mock("../daemon/program-args.js", () => ({
  resolveGatewayProgramArguments: async () => ({
    programArguments: ["/bin/node", "cli", "gateway", "--port", "18789"],
  }),
}));

vi.mock("../infra/bonjour-discovery.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../infra/bonjour-discovery.js")>()),
  discoverGatewayBeacons: (opts: unknown) => discoverGatewayBeacons(opts),
}));

vi.mock("../commands/gateway-status.js", () => ({
  gatewayStatusCommand: (opts: unknown) => gatewayStatusCommand(opts),
}));

vi.mock("../infra/ports.js", () => ({
  inspectPortUsage: (port: number) => inspectPortUsage(port),
  formatPortDiagnostics: (diagnostics: unknown) => formatPortDiagnostics(diagnostics),
}));

vi.mock("./gateway-cli/run-loop.js", () => ({
  runGatewayLoop: (params: { start: () => Promise<{ close: () => Promise<void> }> }) =>
    runGatewayLoop(params),
}));

const { registerGatewayCli } = await import("./gateway-cli.js");
let gatewayProgram: Command;

function createGatewayProgram() {
  const program = new Command();
  program.exitOverride();
  registerGatewayCli(program);
  return program;
}

async function runGatewayCommand(args: string[]) {
  await gatewayProgram.parseAsync(args, { from: "user" });
}

async function expectGatewayExit(args: string[]) {
  await expect(runGatewayCommand(args)).rejects.toThrow("__exit__:1");
}

const clearedSupervisorEnv = Object.fromEntries(
  SUPERVISOR_HINT_ENV_VARS.map((key) => [key, undefined]),
) as Record<string, undefined>;

describe("gateway-cli coverage", () => {
  beforeEach(() => {
    gatewayProgram = createGatewayProgram();
    inspectPortUsage.mockClear();
    formatPortDiagnostics.mockClear();
    startGatewayServer.mockReset();
    startGatewayServer.mockImplementation(async () => ({
      close: vi.fn(async () => {}),
    }));
    runGatewayLoop.mockReset();
    runGatewayLoop.mockImplementation(
      async (params: { start: () => Promise<{ close: () => Promise<void> }> }) =>
        await params.start(),
    );
  });

  it("registers call/health commands and routes to callGateway", async () => {
    resetRuntimeCapture();
    callGateway.mockClear();

    await runGatewayCommand(["gateway", "call", "health", "--params", '{"x":1}', "--json"]);

    expect(callGateway).toHaveBeenCalledTimes(1);
    expect(runtimeLogs.join("\n")).toContain('"ok": true');
  });

  it("registers gateway probe and routes to gatewayStatusCommand", async () => {
    resetRuntimeCapture();
    gatewayStatusCommand.mockClear();

    await runGatewayCommand(["gateway", "probe", "--json"]);

    expect(gatewayStatusCommand).toHaveBeenCalledTimes(1);
  });

  it("registers gateway discover and prints json output", async () => {
    resetRuntimeCapture();
    discoverGatewayBeacons.mockClear();
    discoverGatewayBeacons.mockResolvedValueOnce([
      {
        instanceName: "Studio (OpenClaw)",
        displayName: "Studio",
        domain: "openclaw.internal.",
        host: "studio.openclaw.internal",
        port: 18789,
        lanHost: "studio.local",
        tailnetDns: "studio.tailnet.ts.net",
        gatewayPort: 18789,
        sshPort: 22,
      },
    ]);

    await runGatewayCommand(["gateway", "discover", "--json"]);

    expect(discoverGatewayBeacons).toHaveBeenCalledTimes(1);
    const out = runtimeLogs.join("\n");
    expect(out).toContain('"beacons"');
    expect(out).toContain("ws://");
  });

  it("validates gateway discover timeout", async () => {
    resetRuntimeCapture();
    discoverGatewayBeacons.mockClear();
    await expectGatewayExit(["gateway", "discover", "--timeout", "0"]);

    expect(runtimeErrors.join("\n")).toContain("gateway discover failed:");
    expect(discoverGatewayBeacons).not.toHaveBeenCalled();
  });

  it("fails gateway call on invalid params JSON", async () => {
    resetRuntimeCapture();
    callGateway.mockClear();
    await expectGatewayExit(["gateway", "call", "status", "--params", "not-json"]);

    expect(callGateway).not.toHaveBeenCalled();
    expect(runtimeErrors.join("\n")).toContain("Gateway call failed:");
  });

  it("validates gateway ports and handles force/start errors", async () => {
    resetRuntimeCapture();

    // Invalid port
    await expectGatewayExit(["gateway", "--port", "0", "--token", "test-token"]);

    // Force free failure
    forceFreePortAndWait.mockImplementationOnce(async () => {
      throw new Error("boom");
    });
    await expectGatewayExit([
      "gateway",
      "--port",
      "18789",
      "--token",
      "test-token",
      "--force",
      "--allow-unconfigured",
    ]);

    // Start failure (generic)
    startGatewayServer.mockRejectedValueOnce(new Error("nope"));
    const beforeSigterm = new Set(process.listeners("SIGTERM"));
    const beforeSigint = new Set(process.listeners("SIGINT"));
    await expectGatewayExit([
      "gateway",
      "--port",
      "18789",
      "--token",
      "test-token",
      "--allow-unconfigured",
    ]);
    for (const listener of process.listeners("SIGTERM")) {
      if (!beforeSigterm.has(listener)) {
        process.removeListener("SIGTERM", listener);
      }
    }
    for (const listener of process.listeners("SIGINT")) {
      if (!beforeSigint.has(listener)) {
        process.removeListener("SIGINT", listener);
      }
    }
  });

  it("prints stop hints on GatewayLockError when service is loaded", async () => {
    resetRuntimeCapture();
    serviceIsLoaded.mockResolvedValue(true);
    startGatewayServer.mockRejectedValueOnce(
      new GatewayLockError("another gateway instance is already listening"),
    );
    await withEnvOverride(clearedSupervisorEnv, async () => {
      await expectGatewayExit(["gateway", "--token", "test-token", "--allow-unconfigured"]);
    });

    expect(startGatewayServer).toHaveBeenCalled();
    expect(runtimeErrors.join("\n")).toContain("Gateway failed to start:");
    expect(runtimeErrors.join("\n")).toContain("gateway stop");
  });

  it("retries supervised gateway lock races instead of exiting immediately", async () => {
    resetRuntimeCapture();
    vi.useFakeTimers();
    const close = vi.fn(async () => {});
    startGatewayServer.mockResolvedValueOnce({ close });
    runGatewayLoop
      .mockRejectedValueOnce(new GatewayLockError("gateway already running"))
      .mockImplementationOnce(
        async (params: { start: () => Promise<{ close: () => Promise<void> }> }) =>
          await params.start(),
      );

    try {
      const commandPromise = withEnvOverride(
        { LAUNCH_JOB_LABEL: "ai.openclaw.gateway" },
        async () =>
          await runGatewayCommand(["gateway", "--token", "test-token", "--allow-unconfigured"]),
      );

      await vi.advanceTimersByTimeAsync(0);
      expect(runGatewayLoop).toHaveBeenCalledTimes(1);
      expect(runtimeErrors.join("\n")).toBe("");

      await vi.advanceTimersByTimeAsync(5000);
      await expect(commandPromise).resolves.toBeUndefined();

      expect(runGatewayLoop).toHaveBeenCalledTimes(2);
      expect(startGatewayServer).toHaveBeenCalledTimes(1);
      expect(runtimeErrors.join("\n")).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries supervised bind races when another gateway instance is already listening", async () => {
    resetRuntimeCapture();
    vi.useFakeTimers();
    const close = vi.fn(async () => {});
    startGatewayServer.mockResolvedValueOnce({ close });
    runGatewayLoop
      .mockRejectedValueOnce(
        new GatewayLockError(
          "another gateway instance is already listening on ws://127.0.0.1:18789",
        ),
      )
      .mockImplementationOnce(
        async (params: { start: () => Promise<{ close: () => Promise<void> }> }) =>
          await params.start(),
      );

    try {
      const commandPromise = withEnvOverride(
        { LAUNCH_JOB_LABEL: "ai.openclaw.gateway" },
        async () =>
          await runGatewayCommand(["gateway", "--token", "test-token", "--allow-unconfigured"]),
      );

      await vi.advanceTimersByTimeAsync(0);
      expect(runGatewayLoop).toHaveBeenCalledTimes(1);
      expect(runtimeErrors.join("\n")).toBe("");

      await vi.advanceTimersByTimeAsync(5000);
      await expect(commandPromise).resolves.toBeUndefined();

      expect(runGatewayLoop).toHaveBeenCalledTimes(2);
      expect(startGatewayServer).toHaveBeenCalledTimes(1);
      expect(runtimeErrors.join("\n")).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("exits after bounded supervised lock retries when the lock error persists", async () => {
    resetRuntimeCapture();
    vi.useFakeTimers();
    inspectPortUsage.mockResolvedValue({
      port: 18789,
      status: "busy",
      listeners: [],
      hints: [],
    });
    formatPortDiagnostics.mockReturnValue(["port 18789 is already in use"]);
    runGatewayLoop.mockRejectedValue(
      new GatewayLockError("another gateway instance is already listening"),
    );

    try {
      const commandPromise = withEnvOverride(
        { LAUNCH_JOB_LABEL: "ai.openclaw.gateway" },
        async () =>
          await runGatewayCommand(["gateway", "--token", "test-token", "--allow-unconfigured"]),
      );
      const completion = commandPromise.then(
        () => ({ ok: true as const }),
        (error) => ({ ok: false as const, error }),
      );
      let settled = false;
      void completion.finally(() => {
        settled = true;
      });

      await vi.advanceTimersByTimeAsync(15_000);
      await Promise.resolve();
      expect(settled).toBe(true);
      await expect(completion).resolves.toEqual({
        ok: false,
        error: expect.objectContaining({ message: "__exit__:1" }),
      });

      expect(runGatewayLoop).toHaveBeenCalledTimes(3);
      expect(runtimeErrors.join("\n")).toContain("Gateway failed to start:");
      expect(runtimeErrors.join("\n")).toContain("port 18789 is already in use");
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses env/config port when --port is omitted", async () => {
    await withEnvOverride({ OPENCLAW_GATEWAY_PORT: "19001" }, async () => {
      resetRuntimeCapture();
      startGatewayServer.mockClear();

      startGatewayServer.mockRejectedValueOnce(new Error("nope"));
      await expectGatewayExit(["gateway", "--token", "test-token", "--allow-unconfigured"]);

      expect(startGatewayServer).toHaveBeenCalledWith(19001, expect.anything());
    });
  });
});
