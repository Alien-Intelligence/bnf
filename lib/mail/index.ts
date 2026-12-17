// lib/mail/index.ts
// sendMail: the one way the app sends email. Every send runs under the
// BNF_MAIL.sendTimeoutMs ceiling (token exchange included) and either returns
// the Gmail message id or raises a MailError. Every send is logged: id and
// recipient count on success, kind and HTTP status on failure — never the
// recipient address, subject or body (they carry personal data).

import "server-only"

import { randomUUID } from "node:crypto"

import { DeadlineExceededError, withDeadline } from "@/lib/async/deadline"

import { parseMailConfig, parseServiceAccountKey, type MailConfig } from "./config"
import { MAIL_ERROR_KIND, MailError } from "./errors"
import { GmailTransport } from "./gmail-transport"
import { buildRawMessage, type OutgoingMail } from "./message"
import type { MailTransport } from "./transport"

export { MAIL_ERROR_KIND, MailConfigError, MailError } from "./errors"
export type { OutgoingMail } from "./message"
export type { MailTransport } from "./transport"

export type SendMailOptions = {
  /** The caller's own cancellation, combined with the send deadline. */
  signal?: AbortSignal
}

export type Mailer = {
  /** Send one multipart message; resolves with the Gmail message id. */
  sendMail(mail: OutgoingMail, options?: SendMailOptions): Promise<string>
}

export type MailLog = {
  info(message: string): void
  error(message: string): void
}

const CONSOLE_LOG: MailLog = {
  info: (message) => console.info(message),
  error: (message) => console.error(message),
}

/** The one-line failure log: classification and status only. */
function failureLine(err: MailError): string {
  return `[mail] send failed kind=${err.kind}${err.status === undefined ? "" : ` status=${err.status}`}`
}

/**
 * Classify whatever the send raised into a MailError. A MailError (the
 * transport's own, with its status) passes through.
 */
function toMailError(err: unknown): MailError {
  if (err instanceof MailError) return err
  if (err instanceof DeadlineExceededError) {
    const kind = err.reason === "timeout" ? MAIL_ERROR_KIND.TIMEOUT : MAIL_ERROR_KIND.ABORTED
    return new MailError(kind, err.message)
  }
  return new MailError(MAIL_ERROR_KIND.TRANSPORT, err instanceof Error ? err.message : String(err))
}

/**
 * A mailer over an explicit config and transport. The default `sendMail`
 * below wires the environment; tests wire a recording stub.
 */
export function createMailer(config: MailConfig, transport: MailTransport, log: MailLog = CONSOLE_LOG): Mailer {
  return {
    async sendMail(mail, options = {}) {
      const controller = new AbortController()
      try {
        const raw = buildRawMessage(config, mail, `bnf-${randomUUID()}`)
        const id = await withDeadline(transport.send({ raw, signal: controller.signal }), {
          label: "mail send",
          ms: config.sendTimeoutMs,
          signal: options.signal,
        })
        log.info(`[mail] sent id=${id} recipients=1`)
        return id
      } catch (err) {
        const mailError = toMailError(err)
        controller.abort(mailError)
        log.error(failureLine(mailError))
        throw mailError
      }
    },
  }
}

let _mailer: Mailer | null = null

/**
 * The environment-wired mailer, built on first use. The boot check
 * (assertBootMailEnv, lib/env.ts) has already proven both variables parse.
 */
function envMailer(): Mailer {
  if (_mailer === null) {
    const config = parseMailConfig(process.env)
    const key = parseServiceAccountKey(process.env)
    _mailer = createMailer(
      config,
      new GmailTransport(key, config.delegatedUser, { timeoutMs: config.sendTimeoutMs }),
    )
  }
  return _mailer
}

/** Async, so a configuration error is a rejected promise, never a synchronous throw. */
export async function sendMail(mail: OutgoingMail, options?: SendMailOptions): Promise<string> {
  return envMailer().sendMail(mail, options)
}
