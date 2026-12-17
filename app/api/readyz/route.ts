/**
 * GET /api/readyz
 *
 * Kubernetes readiness probe. UNAUTHENTICATED by design: kubelet carries no
 * session. Answers 200 when the database answers `SELECT 1` and 503 when it
 * fails or does not answer within READINESS_DB_TIMEOUT_MS, which pulls the pod
 * out of the Service endpoints without restarting it. The body is a constant
 * status word — no error text, no config — since anyone who can reach the app
 * can read it; the cause goes to the server log (ReadinessService).
 *
 * Deliberate exception to withAuth → Policy → Service (playbook/api-routes.md,
 * "Probe routes"). /api/health stays behind withAuth.
 */
import { ok, serviceUnavailable } from "@/lib/api-response"
import { ReadinessService } from "@/models/health/readiness"
import type { ReadinessStatus } from "@/models/health/schema"

export const dynamic = "force-dynamic"

export async function GET(): Promise<Response> {
  const readiness: ReadinessStatus = await ReadinessService.check()
  return readiness.status === "ready" ? ok<ReadinessStatus>(readiness) : serviceUnavailable<ReadinessStatus>(readiness)
}
