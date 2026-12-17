// lib/testing/probe-env.ts
// Test helpers for the probe-route tests: the minimum boot env (dummy,
// non-secret values), and a TCP address that refuses or never answers.
import net from "node:net"

/** A localhost port nothing listens on: connecting is refused immediately. */
export async function closedPort(): Promise<number> {
  const server = net.createServer()
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as net.AddressInfo
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

/** A TCP server that accepts connections and never writes a byte: a hung database. */
export async function silentServer(): Promise<{
  port: number
  /** Connections accepted so far. */
  accepted: () => number
  close: () => Promise<void>
}> {
  const sockets = new Set<net.Socket>()
  let acceptedCount = 0
  const server = net.createServer((socket) => {
    acceptedCount += 1
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    socket.on("error", () => undefined)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as net.AddressInfo
  return {
    port,
    accepted: () => acceptedCount,
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

/** Sets the boot env for a probe test; `databasePort` is where DATABASE_URL points. */
export function setProbeBootEnv(databasePort: number, readinessTimeoutMs: number): void {
  Object.assign(process.env, {
    DATABASE_URL: `postgresql://probe:probe@127.0.0.1:${databasePort}/probe`,
    BETTER_AUTH_SECRET: "x".repeat(32),
    BETTER_AUTH_URL: "http://localhost:3000",
    ANTHROPIC_API_KEY: "test-key",
    APP_URL: "http://localhost:3000",
    BNF_API_BASE_URL: "https://openapiproext.bnf.fr",
    READINESS_DB_TIMEOUT_MS: String(readinessTimeoutMs),
  })
}
