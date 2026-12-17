// lib/mail/transport.ts
// The seam between the mailer and a provider. Tests inject a recording stub;
// production uses the Gmail transport (gmail-transport.ts).

/** What a transport receives: the final raw message and the signal to stop on. */
export type TransportRequest = {
  /** The RFC 5322 message, base64url encoded, as the Gmail API takes it. */
  raw: string
  /** Aborts when the send deadline passes. A transport must pass it to its I/O. */
  signal: AbortSignal
}

export interface MailTransport {
  /** Deliver the message; resolve with the provider's message id, or throw. */
  send(request: TransportRequest): Promise<string>
}
