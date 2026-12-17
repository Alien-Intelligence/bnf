/**
 * Shared bootstrap for the broker's one-process-per-file server tests: a free
 * port, the env the broker reads at import time, an undici MockAgent in place
 * of the network, and the logger sink. Test-only; never imported by server code.
 */
import { createServer as createProbe } from "node:net";
import type { Server } from "node:http";

import { MockAgent, setGlobalDispatcher } from "undici";

export const BUCKET_KEYS = ["global", "manifest", "external", "presentation", "image", "iiifLegacy", "catalogue", "gallicaSru", "grapheData", "datePeriodique", "documentTdm"];

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createProbe();
    probe.once("error", reject);
    probe.listen(0, () => {
      const address = probe.address();
      if (address === null || typeof address === "string") {
        reject(new Error("probe has no TCP address"));
        return;
      }
      probe.close(() => resolve(address.port));
    });
  });
}

export interface Harness {
  mock: MockAgent;
  server: Server;
  baseUrl: string;
  /** Every JSON log line the broker emitted since the last `clearLines()`. */
  lines: Array<Record<string, unknown>>;
  clearLines(): void;
  close(): Promise<void>;
}

/** Start the broker in this process. `env` overrides are applied before the broker module loads. */
export async function startBroker(env: Record<string, string>): Promise<Harness> {
  const port = await freePort();
  const bucket = { rpm: 600, burst: 20 };
  process.env.PORT = String(port);
  process.env.BNF_CLIENT_KEY = "test-key";
  process.env.BNF_CLIENT_SECRET = "test-secret";
  process.env.BNF_RATES = JSON.stringify(Object.fromEntries(BUCKET_KEYS.map((b) => [b, bucket])));
  process.env.BNF_ACQUIRE_MAX_WAIT_MS = "50";
  Object.assign(process.env, env);

  const mock = new MockAgent();
  mock.disableNetConnect();
  mock.enableNetConnect(/^127\.0\.0\.1(:\d+)?$/);
  setGlobalDispatcher(mock);

  const harness: Harness = {
    mock,
    server: undefined as unknown as Server,
    baseUrl: `http://127.0.0.1:${port}`,
    lines: [],
    clearLines: () => {
      harness.lines.length = 0;
    },
    close: async () => {
      await new Promise<void>((resolve, reject) => harness.server.close((e) => (e ? reject(e) : resolve())));
      await mock.close();
    },
  };
  const { useSink: setLogSink } = await import("./logger.js");
  setLogSink((line) => harness.lines.push(JSON.parse(line) as Record<string, unknown>));
  ({ server: harness.server } = await import("./server.js"));
  if (!harness.server.listening) await new Promise<void>((resolve) => harness.server.once("listening", resolve));
  await new Promise<void>((resolve) => setImmediate(resolve)); // let the broker's own `listening` line land before the first reset
  return harness;
}
