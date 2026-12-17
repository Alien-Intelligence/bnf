// lib/mail/message.ts
// Build the RFC 5322 message the Gmail API takes (base64url of the raw text).
// Pure. Header values are checked for line breaks before they are written:
// a CR or LF in a subject or address is header injection.

import { MAIL_ERROR_KIND, MailError } from "./errors"
import type { MailConfig } from "./config"

/** What a caller hands to sendMail. */
export type OutgoingMail = {
  to: string
  subject: string
  text: string
  html: string
}

const LINE_BREAK = /[\r\n]/
const ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+$/

/** Longest encoded-word RFC 2047 allows, delimiters included. */
const ENCODED_WORD_MAX = 75
const ENCODED_WORD_OVERHEAD = "=?utf-8?B??=".length
/** Source bytes per word: base64 grows 4/3 and must stay a whole number of 4-char groups. */
const BYTES_PER_WORD = Math.floor((ENCODED_WORD_MAX - ENCODED_WORD_OVERHEAD) / 4) * 3

/**
 * RFC 2047 encoded-words for any UTF-8 header text: each at most 75 characters,
 * split only on character boundaries, joined with a folding CRLF + space.
 */
export function encodeHeaderText(value: string): string {
  const words: string[] = []
  let chunk = ""
  let chunkBytes = 0
  for (const char of value) {
    const bytes = Buffer.byteLength(char, "utf8")
    if (chunkBytes + bytes > BYTES_PER_WORD) {
      words.push(chunk)
      chunk = ""
      chunkBytes = 0
    }
    chunk += char
    chunkBytes += bytes
  }
  if (chunk !== "") words.push(chunk)
  return words.map((w) => `=?utf-8?B?${Buffer.from(w, "utf8").toString("base64")}?=`).join("\r\n ")
}

function base64Body(value: string): string {
  // 76-character lines, as MIME requires
  return (Buffer.from(value, "utf8").toString("base64").match(/.{1,76}/g) ?? []).join("\r\n")
}

function assertNoLineBreak(name: string, value: string): void {
  if (LINE_BREAK.test(value)) {
    throw new MailError(MAIL_ERROR_KIND.INVALID_MESSAGE, `${name} contains a line break`)
  }
}

/**
 * The base64url raw message for `mail`, sent from `config.senderAddress`.
 * Throws MailError(invalid_message) on a non-address recipient, an empty
 * subject, or a line break in a header value.
 */
export function buildRawMessage(config: MailConfig, mail: OutgoingMail, boundary: string): string {
  assertNoLineBreak("to", mail.to)
  assertNoLineBreak("subject", mail.subject)
  if (!ADDRESS.test(mail.to)) {
    throw new MailError(MAIL_ERROR_KIND.INVALID_MESSAGE, "to is not a single email address")
  }
  if (mail.subject.trim() === "") {
    throw new MailError(MAIL_ERROR_KIND.INVALID_MESSAGE, "subject is empty")
  }

  const lines = [
    `From: ${encodeHeaderText(config.senderName)} <${config.senderAddress}>`,
    `To: ${mail.to}`,
    `Reply-To: ${config.replyTo}`,
    `Subject: ${encodeHeaderText(mail.subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64Body(mail.text),
    "",
    `--${boundary}`,
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64Body(mail.html),
    "",
    `--${boundary}--`,
    "",
  ]
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url")
}
