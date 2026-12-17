/**
 * GET /api/livez
 *
 * Kubernetes liveness probe. UNAUTHENTICATED by design and touches NO
 * dependency — not the database, not an MCP server: a liveness failure
 * restarts the pod, and a dependency outage must never do that. 200 means the
 * process is up and its event loop answers; nothing more.
 *
 * Deliberate exception to withAuth → Policy → Service (playbook/api-routes.md,
 * "Probe routes"): kubelet carries no session, and the body is a constant.
 */
import { ok } from "@/lib/api-response"
import type { LivenessStatus } from "@/models/health/schema"

export const dynamic = "force-dynamic"

export function GET(): Response {
  return ok<LivenessStatus>({ status: "ok" })
}
