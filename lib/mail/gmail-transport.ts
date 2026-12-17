// lib/mail/gmail-transport.ts
// Gmail API transport: a service account with domain-wide delegation,
// impersonating `delegatedUser` — the platform's pattern (web-app
// app/services/gmail_service.ts), on google-auth-library and a REST call so the
// request carries our AbortSignal.

import { JWT } from "google-auth-library"
import { z } from "zod"

import { MAIL_ERROR_KIND, MailError } from "./errors"
import type { ServiceAccountKey } from "./config"
import type { MailTransport, TransportRequest } from "./transport"

export const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send"
export const GMAIL_SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send"

const sendResponseSchema = z.object({ id: z.string().min(1) })

export type GmailTransportOptions = {
  /** Hard bound on EVERY HTTP request the client makes: the token exchange and the send. */
  timeoutMs: number
  /**
   * TEST SEAM: replaces the HTTP layer (the global fetch) so the token endpoint
   * and Gmail can be simulated without a network. Production never sets it.
   */
  fetchImplementation?: typeof fetch
}

/** The HTTP status carried by a gaxios error, when the failure was an HTTP answer. */
function httpStatusOf(err: unknown): number | undefined {
  if (typeof err !== "object" || err === null) return undefined
  const { status } = err as { status?: unknown }
  return typeof status === "number" && Number.isInteger(status) ? status : undefined
}

export class GmailTransport implements MailTransport {
  private readonly client: JWT

  constructor(key: ServiceAccountKey, delegatedUser: string, options: GmailTransportOptions) {
    this.client = new JWT({
      email: key.clientEmail,
      key: key.privateKey,
      scopes: [GMAIL_SEND_SCOPE],
      subject: delegatedUser,
      // google-auth-library shares one token request in flight and the client's
      // transporter has no timeout by default: without this bound one hung
      // exchange holds every later send until the process restarts.
      transporterOptions: {
        timeout: options.timeoutMs,
        ...(options.fetchImplementation ? { fetchImplementation: options.fetchImplementation } : {}),
      },
    })
  }

  async send({ raw, signal }: TransportRequest): Promise<string> {
    let data: unknown
    try {
      const response = await this.client.request<unknown>({
        url: GMAIL_SEND_URL,
        method: "POST",
        data: { raw },
        signal,
      })
      data = response.data
    } catch (err) {
      // Only the message: a gaxios error object carries the request config,
      // which holds the bearer token.
      const reason = err instanceof Error ? err.message : String(err)
      throw new MailError(MAIL_ERROR_KIND.TRANSPORT, `gmail send failed: ${reason}`, httpStatusOf(err))
    }
    const parsed = sendResponseSchema.safeParse(data)
    if (!parsed.success) {
      throw new MailError(MAIL_ERROR_KIND.TRANSPORT, "gmail send answered without a message id")
    }
    return parsed.data.id
  }
}
