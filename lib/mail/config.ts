// lib/mail/config.ts
// The mail configuration: BNF_MAIL (one strict JSON object, every key required,
// no defaults) and the service account key (a secret, its own variable). Both
// parsers are pure so the rules are testable without reloading a module.

import { z } from "zod"

import { MailConfigError } from "./errors"

/** The variable carrying the mail settings, as one JSON object. */
export const BNF_MAIL_ENV = "BNF_MAIL"

/** The variable carrying the Google service account key JSON (a secret, from the bnf secret). */
export const MAIL_SERVICE_ACCOUNT_KEY_ENV = "MAIL_SERVICE_ACCOUNT_KEY"

/**
 * Upper bound on BNF_MAIL.sendTimeoutMs. A send runs inside a request or a
 * background pass; a minute is already far past what Gmail needs.
 */
export const MAIL_SEND_TIMEOUT_MS_CEILING = 60_000

const addressSchema = z.string().email()

/** The JSON in BNF_MAIL: every key required, nothing else accepted. */
const mailConfigSchema = z.strictObject({
  /** The From address; must be the delegated user or one of its Gmail aliases. */
  senderAddress: addressSchema,
  /** The From display name. */
  senderName: z.string().min(1),
  replyTo: addressSchema,
  /** The Workspace user the service account impersonates (domain-wide delegation). */
  delegatedUser: addressSchema,
  /** Wall-clock ceiling for one send, token exchange included. */
  sendTimeoutMs: z.number().int().positive().max(MAIL_SEND_TIMEOUT_MS_CEILING),
})

export type MailConfig = z.infer<typeof mailConfigSchema>

/**
 * Parse BNF_MAIL out of `source`. Throws, naming every offending key, when the
 * variable is absent, is not JSON, or a key is missing, unknown or invalid.
 */
export function parseMailConfig(source: Record<string, string | undefined>): MailConfig {
  const raw = source[BNF_MAIL_ENV]
  if (raw === undefined || raw.trim() === "") throw new MailConfigError(`${BNF_MAIL_ENV} is not set`)
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch (err) {
    throw new MailConfigError(
      `${BNF_MAIL_ENV} is not valid JSON (${err instanceof Error ? err.message : String(err)})`,
    )
  }
  const parsed = mailConfigSchema.safeParse(json)
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((i) => `${i.path.length > 0 ? i.path.join(".") : "(root)"}: ${i.message}`)
      .join(", ")
    throw new MailConfigError(`${BNF_MAIL_ENV} is invalid — ${problems}`)
  }
  return parsed.data
}

/** The two fields of a service account key the JWT client signs with. */
export type ServiceAccountKey = {
  clientEmail: string
  privateKey: string
}

const serviceAccountSchema = z.object({
  client_email: z.string().min(1),
  private_key: z.string().min(1),
})

/**
 * Parse the service account key JSON. Throws a MailConfigError that names the
 * variable and the failing field, never any part of the key (the JSON parser's
 * own message can quote it, so it is dropped).
 */
export function parseServiceAccountKey(source: Record<string, string | undefined>): ServiceAccountKey {
  const raw = source[MAIL_SERVICE_ACCOUNT_KEY_ENV]
  if (raw === undefined || raw.trim() === "") {
    throw new MailConfigError(`${MAIL_SERVICE_ACCOUNT_KEY_ENV} is not set`)
  }
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    throw new MailConfigError(`${MAIL_SERVICE_ACCOUNT_KEY_ENV} is not valid JSON`)
  }
  const parsed = serviceAccountSchema.safeParse(json)
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join(".") || "(root)").join(", ")
    throw new MailConfigError(
      `${MAIL_SERVICE_ACCOUNT_KEY_ENV} has no non-empty string for: ${fields}`,
    )
  }
  return { clientEmail: parsed.data.client_email, privateKey: parsed.data.private_key }
}

/**
 * The boot rule: BNF_MAIL and MAIL_SERVICE_ACCOUNT_KEY must both parse, or the
 * process refuses to start naming the key. Pure, so it is testable without
 * reloading lib/env.ts. Called from lib/env.ts (imported by instrumentation.ts).
 */
export function assertBootMailEnv(source: Record<string, string | undefined>): void {
  parseMailConfig(source)
  parseServiceAccountKey(source)
}
