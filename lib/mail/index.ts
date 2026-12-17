// lib/mail/index.ts
// sendMail: the one way the app sends email. Every send runs under the
// BNF_MAIL.sendTimeoutMs ceiling (token exchange included) and either returns
// the Gmail message id or raises a MailError.

import "server-only"

import { randomUUID } from "node:crypto"

import { withDeadline, DeadlineExceededError } from "@/lib/async/deadline"

import { parseMailConfig, parseServiceAccountKey, type MailConfig } from "./config"
import { MAIL_ERROR_KIND, MailError } from "./errors"
import { GmailTransport } from "./gmail-transport"
import { buildRawMessage, type OutgoingMail } from "./message"
import type { MailTransport } from "./transport"

export { MAIL_ERROR_KIND, MailConfigError, MailError } from "./errors"
export type { OutgoingMail } from "./message"
export type { MailTransport } from "./transport"

export type Mailer = {
  /** Send one multipart message; resolves with the Gmail message id. */
  sendMail(mail: OutgoingMail): Promise<string>
}

/**
 * A mailer over an explicit config and transport. The default `sendMail`
 * below wires the environment; tests wire a recording stub.
 */
export function createMailer(config: MailConfig, transport: MailTransport): Mailer {
  return {
    async sendMail(mail) {
      const raw = buildRawMessage(config, mail, `bnf-${randomUUID()}`)
      const controller = new AbortController()
      try {
        return await withDeadline(transport.send({ raw, signal: controller.signal }), {
          label: "mail send",
          ms: config.sendTimeoutMs,
        })
      } catch (err) {
        controller.abort(err)
        if (err instanceof MailError) throw err
        if (err instanceof DeadlineExceededError) {
          throw new MailError(MAIL_ERROR_KIND.TIMEOUT, err.message)
        }
        const reason = err instanceof Error ? err.message : String(err)
        throw new MailError(MAIL_ERROR_KIND.TRANSPORT, reason)
      }
    },
  }
}

let _mailer: Mailer | null = null

/**
 * The environment-wired mailer, built on first use: BNF_MAIL plus the service
 * account key. Throws MailConfigError naming the variable when either is bad.
 */
function envMailer(): Mailer {
  if (_mailer === null) {
    const config = parseMailConfig(process.env)
    const key = parseServiceAccountKey(process.env)
    _mailer = createMailer(config, new GmailTransport(key, config.delegatedUser, { timeoutMs: config.sendTimeoutMs }))
  }
  return _mailer
}

export function sendMail(mail: OutgoingMail): Promise<string> {
  return envMailer().sendMail(mail)
}
