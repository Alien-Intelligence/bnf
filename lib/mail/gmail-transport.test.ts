// The Gmail transport against a simulated HTTP layer (no network): a token
// exchange that hangs must not wedge later sends. The token request is shared
// in flight by google-auth-library, so a request with no timeout of its own
// keeps every later send waiting on it until the process restarts.

import assert from "node:assert/strict"
import { generateKeyPairSync } from "node:crypto"
import { describe, it } from "node:test"

import type { MailConfig } from "./config"
import { createMailer } from "./index"
import { GmailTransport } from "./gmail-transport"

const TIMEOUT_MS = 150

const CONFIG: MailConfig = {
  senderAddress: "noreply@alien.club",
  senderName: "Alien Intelligence × BnF",
  replyTo: "noreply@alien.club",
  delegatedUser: "noreply@alien.club",
  sendTimeoutMs: TIMEOUT_MS,
}

const MAIL = { to: "reader@example.org", subject: "Test", text: "t", html: "<p>t</p>" }

const PRIVATE_KEY = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString()

const KEY = { clientEmail: "sa@project.iam.gserviceaccount.com", privateKey: PRIVATE_KEY }

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
}

/** Rejects when the request's signal aborts, as the real fetch does. */
function hangUntilAborted(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true })
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe("GmailTransport token exchange", () => {
  it("a hung token request times out and does not wedge the sends after it", async () => {
    let tokenCalls = 0
    let hang = true
    const fetchImplementation: typeof fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url.includes("oauth2.googleapis.com/token")) {
        tokenCalls++
        if (hang) return hangUntilAborted(init?.signal)
        return Promise.resolve(json({ access_token: "tok", expires_in: 3600, token_type: "Bearer" }))
      }
      return Promise.resolve(json({ id: "gmail-id-9" }))
    }
    const mailer = createMailer(
      CONFIG,
      new GmailTransport(KEY, CONFIG.delegatedUser, { timeoutMs: TIMEOUT_MS, fetchImplementation }),
    )

    await assert.rejects(() => mailer.sendMail(MAIL), /timeout/)

    // The endpoint recovers; wait out the first exchange's own bound.
    hang = false
    await sleep(TIMEOUT_MS * 2)

    assert.equal(await mailer.sendMail(MAIL), "gmail-id-9")
    assert.equal(tokenCalls, 2, "the timed-out exchange was not reused: a second one was issued")
  })
})
