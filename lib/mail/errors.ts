// lib/mail/errors.ts
// The one typed failure every mail path raises. A send never returns null or
// false: the caller either holds a Gmail message id or catches a MailError.

export const MAIL_ERROR_KIND = {
  /** The message cannot be built: a header value carries a line break, or the recipient is not an address. */
  INVALID_MESSAGE: "invalid_message",
  /** The caller's own AbortSignal fired before Gmail answered. */
  ABORTED: "aborted",
  /** The send deadline (BNF_MAIL.sendTimeoutMs) passed before Gmail answered. */
  TIMEOUT: "timeout",
  /** Authentication or the Gmail API refused or failed the send. */
  TRANSPORT: "transport",
} as const
export type MailErrorKind = (typeof MAIL_ERROR_KIND)[keyof typeof MAIL_ERROR_KIND]

/**
 * A mail could not be sent. The message never carries the service account key
 * or a token: only a classification and the transport's own short reason.
 */
export class MailError extends Error {
  /**
   * @param status The HTTP status of the provider's answer when there was one
   *   (429/5xx are worth retrying, other 4xx are not). Never headers or a body.
   */
  constructor(
    readonly kind: MailErrorKind,
    detail: string,
    readonly status?: number,
  ) {
    super(`mail ${kind}: ${detail}`)
    this.name = "MailError"
  }
}

/** The configuration (BNF_MAIL or the service account key) is unusable. Names the key, never a value. */
export class MailConfigError extends Error {
  constructor(detail: string) {
    super(`mail not configured: ${detail}`)
    this.name = "MailConfigError"
  }
}
