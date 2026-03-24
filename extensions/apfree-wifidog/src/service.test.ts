import { once } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { resolveApFreeWifidogConfig } from "./config.js";
import { ApFreeWifidogBridge } from "./manager.js";

function createLogger() {
  return {
    info() {},
    warn() {},
    error() {},
    debug() {},
  };
}

const bridges: ApFreeWifidogBridge[] = [];

afterEach(async () => {
  while (bridges.length > 0) {
    const bridge = bridges.pop();
    if (bridge) {
      await bridge.stop();
    }
  }
});

describe("ApFreeWifidogBridge", () => {
  it("tracks device connect and resolves req_id-correlated responses", async () => {
    const bridge = new ApFreeWifidogBridge({
      config: resolveApFreeWifidogConfig({
        enabled: true,
        bind: "127.0.0.1",
        port: 19190,
        path: "/ws/wifidogx",
        requestTimeoutMs: 5000,
      }),
      logger: createLogger(),
    });
    bridges.push(bridge);
    await bridge.start();

    const ws = new WebSocket("ws://127.0.0.1:19190/ws/wifidogx");
    await once(ws, "open");
    ws.send(
      JSON.stringify({
        op: "connect",
        device_id: "dev-1",
        device_info: { ap_device_id: "ap-1" },
        gateway: [{ gw_id: "gw-1" }],
      }),
    );

    await new Promise((resolve) => setTimeout(resolve, 50));
    const devices = bridge.listDevices();
    expect(devices).toHaveLength(1);
    expect(devices[0]?.deviceId).toBe("dev-1");

    const responsePromise = bridge.callDevice({
      deviceId: "dev-1",
      op: "get_status",
    });

    const [messageEvent] = (await once(ws, "message")) as [Buffer];
    const outbound = JSON.parse(messageEvent.toString("utf8")) as Record<string, unknown>;
    expect(outbound.op).toBe("get_status");
    expect(outbound.device_id).toBe("dev-1");
    expect(typeof outbound.req_id).toBe("number");

    ws.send(
      JSON.stringify({
        op: "get_status_response",
        req_id: outbound.req_id,
        data: { service: "apfree-wifidog" },
      }),
    );

    const response = await responsePromise;
    expect(response.op).toBe("get_status_response");
    expect(response.data).toEqual({ service: "apfree-wifidog" });

    ws.close();
    await once(ws, "close");
  });

  it("resolves one-way operations without waiting for a response", async () => {
    const bridge = new ApFreeWifidogBridge({
      config: resolveApFreeWifidogConfig({
        enabled: true,
        bind: "127.0.0.1",
        port: 19191,
        path: "/ws/wifidogx",
      }),
      logger: createLogger(),
    });
    bridges.push(bridge);
    await bridge.start();

    const ws = new WebSocket("ws://127.0.0.1:19191/ws/wifidogx");
    await once(ws, "open");
    ws.send(JSON.stringify({ op: "connect", device_id: "dev-2", gateway: [] }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    const responsePromise = bridge.callDevice({
      deviceId: "dev-2",
      op: "auth",
      payload: {
        client_ip: "192.168.1.10",
        client_mac: "AA:BB:CC:DD:EE:FF",
        token: "token-1",
        gw_id: "gw-1",
      },
    });

    const [messageEvent] = (await once(ws, "message")) as [Buffer];
    const outbound = JSON.parse(messageEvent.toString("utf8")) as Record<string, unknown>;
    expect(outbound.op).toBe("auth");

    const response = await responsePromise;
    expect(response.status).toBe("sent");
    expect(response.type).toBe("auth");

    ws.close();
    await once(ws, "close");
  });

  it("normalizes envelope responses and rejects envelope data.type *_error", async () => {
    const bridge = new ApFreeWifidogBridge({
      config: resolveApFreeWifidogConfig({
        enabled: true,
        bind: "127.0.0.1",
        port: 19192,
        path: "/ws/wifidogx",
        requestTimeoutMs: 3000,
      }),
      logger: createLogger(),
    });
    bridges.push(bridge);
    await bridge.start();

    const ws = new WebSocket("ws://127.0.0.1:19192/ws/wifidogx");
    await once(ws, "open");
    ws.send(JSON.stringify({ op: "connect", device_id: "dev-3", gateway: [] }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    const successPromise = bridge.callDevice({
      deviceId: "dev-3",
      op: "get_clients",
    });

    const [successEvent] = (await once(ws, "message")) as [Buffer];
    const successReq = JSON.parse(successEvent.toString("utf8")) as Record<string, unknown>;
    ws.send(
      JSON.stringify({
        req_id: successReq.req_id,
        response: "200",
        data: {
          type: "get_clients_response",
          clients: [{ mac: "AA:BB:CC:DD:EE:FF", ip: "192.168.1.10" }],
          req_id: successReq.req_id,
        },
      }),
    );

    const success = await successPromise;
    expect(success.op).toBe("get_clients_response");
    expect(Array.isArray(success.clients)).toBe(true);

    const errorPromise = bridge.callDevice({
      deviceId: "dev-3",
      op: "kickoff",
      payload: {
        client_ip: "192.168.1.10",
        client_mac: "AA:BB:CC:DD:EE:FF",
        gw_id: "gw-1",
      },
    });

    const [errorEvent] = (await once(ws, "message")) as [Buffer];
    const errorReq = JSON.parse(errorEvent.toString("utf8")) as Record<string, unknown>;
    ws.send(
      JSON.stringify({
        req_id: errorReq.req_id,
        response: "200",
        data: {
          type: "kickoff_error",
          error: "Client not found",
          req_id: errorReq.req_id,
        },
      }),
    );

    await expect(errorPromise).rejects.toThrow("Client not found");

    ws.close();
    await once(ws, "close");
  });
});
