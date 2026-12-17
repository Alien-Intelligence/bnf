import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { parseMailConfig, parseServiceAccountKey, type MailConfig } from "./config"
import { MAIL_ERROR_KIND, MailConfigError, MailError } from "./errors"
import { createMailer } from "./index"
import type { MailTransport, TransportRequest } from "./transport"

const CONFIG: MailConfig = {
  senderAddress: "noreply@alien.club",
  senderName: "Alien Intelligence × BnF",
  replyTo: "support@alien.club",
  delegatedUser: "noreply@alien.club",
  sendTimeoutMs: 50,
}

const MAIL = {
  to: "reader@example.org",
  subject: "Vérifiez votre adresse",
  text: "Bonjour, voici votre lien.",
  html: "<p>Bonjour, voici votre lien.</p>",
}

class RecordingTransport implements MailTransport {
  readonly requests: TransportRequest[] = []
  async send(request: TransportRequest): Promise<string> {
    this.requests.push(request)
    return "gmail-id-1"
  }
}

function decode(raw: string): string {
  return Buffer.from(raw, "base64url").toString("utf8")
}

function header(message: string, name: string): string {
  const line = message.split("\r\n").find((l) => l.startsWith(`${name}: `))
  assert.ok(line, `header ${name} present`)
  return line.slice(name.length + 2)
}

function decodeWord(value: string): string {
  const m = /^=\?utf-8\?B\?(.+)\?=$/.exec(value)
  assert.ok(m, "encoded word")
  return Buffer.from(m[1], "base64").toString("utf8")
}

describe("sendMail", () => {
  it("hands recipient, subject and both bodies to the transport and returns the id", async () => {
    const transport = new RecordingTransport()
    const id = await createMailer(CONFIG, transport).sendMail(MAIL)
    assert.equal(id, "gmail-id-1")
    assert.equal(transport.requests.length, 1)
    const message = decode(transport.requests[0].raw)
    assert.equal(header(message, "To"), MAIL.to)
    assert.equal(header(message, "Reply-To"), CONFIG.replyTo)
    assert.equal(decodeWord(header(message, "Subject")), MAIL.subject)
    assert.match(header(message, "From"), /<noreply@alien\.club>$/)
    const parts = message.split(/--bnf-[0-9a-f-]+/)
    const body = (part: string) =>
      Buffer.from(part.split("\r\n\r\n")[1].replace(/\r\n/g, ""), "base64").toString("utf8")
    assert.equal(body(parts[1]), MAIL.text)
    assert.equal(body(parts[2]), MAIL.html)
  })

  it("aborts a send that hangs and raises a timeout MailError", async () => {
    let seen: AbortSignal | undefined
    const hanging: MailTransport = {
      send: ({ signal }) => {
        seen = signal
        return new Promise<string>(() => {})
      },
    }
    await assert.rejects(
      () => createMailer(CONFIG, hanging).sendMail(MAIL),
      (err: unknown) => err instanceof MailError && err.kind === MAIL_ERROR_KIND.TIMEOUT,
    )
    assert.equal(seen?.aborted, true)
  })

  it("raises a transport MailError when the transport fails", async () => {
    const failing: MailTransport = {
      send: async () => {
        throw new Error("invalid_grant")
      },
    }
    await assert.rejects(
      () => createMailer(CONFIG, failing).sendMail(MAIL),
      (err: unknown) =>
        err instanceof MailError &&
        err.kind === MAIL_ERROR_KIND.TRANSPORT &&
        err.message.includes("invalid_grant"),
    )
  })

  it("keeps a MailError the transport raised as it is", async () => {
    const failing: MailTransport = {
      send: async () => {
        throw new MailError(MAIL_ERROR_KIND.TRANSPORT, "gmail send failed: 403")
      },
    }
    await assert.rejects(() => createMailer(CONFIG, failing).sendMail(MAIL), /gmail send failed: 403/)
  })

  it("refuses a header carrying a line break before any transport call", async () => {
    const transport = new RecordingTransport()
    const mailer = createMailer(CONFIG, transport)
    await assert.rejects(
      () => mailer.sendMail({ ...MAIL, subject: "hi\r\nBcc: x@y.z" }),
      (err: unknown) => err instanceof MailError && err.kind === MAIL_ERROR_KIND.INVALID_MESSAGE,
    )
    await assert.rejects(
      () => mailer.sendMail({ ...MAIL, to: "a@b.c\r\nBcc: x@y.z" }),
      (err: unknown) => err instanceof MailError && err.kind === MAIL_ERROR_KIND.INVALID_MESSAGE,
    )
    await assert.rejects(() => mailer.sendMail({ ...MAIL, to: "not an address" }), MailError)
    assert.equal(transport.requests.length, 0)
  })
})

describe("parseMailConfig", () => {
  const valid = JSON.stringify(CONFIG)

  it("accepts the full object", () => {
    assert.deepEqual(parseMailConfig({ BNF_MAIL: valid }), CONFIG)
  })

  it("fails when the variable is absent or not JSON", () => {
    assert.throws(() => parseMailConfig({}), /BNF_MAIL is not set/)
    assert.throws(() => parseMailConfig({ BNF_MAIL: "{" }), /not valid JSON/)
  })

  it("names every missing, unknown or out-of-range key", () => {
    const { replyTo: _omitted, ...rest } = CONFIG
    assert.throws(() => parseMailConfig({ BNF_MAIL: JSON.stringify(rest) }), /replyTo/)
    assert.throws(
      () => parseMailConfig({ BNF_MAIL: JSON.stringify({ ...CONFIG, extra: 1 }) }),
      MailConfigError,
    )
    assert.throws(
      () => parseMailConfig({ BNF_MAIL: JSON.stringify({ ...CONFIG, sendTimeoutMs: 60_001 }) }),
      /sendTimeoutMs/,
    )
    assert.throws(
      () => parseMailConfig({ BNF_MAIL: JSON.stringify({ ...CONFIG, senderAddress: "nope" }) }),
      /senderAddress/,
    )
  })
})

describe("parseServiceAccountKey", () => {
  it("reads client_email and private_key", () => {
    const key = parseServiceAccountKey({
      MAIL_SERVICE_ACCOUNT_KEY: JSON.stringify({ client_email: "sa@p.iam", private_key: "PK" }),
    })
    assert.deepEqual(key, { clientEmail: "sa@p.iam", privateKey: "PK" })
  })

  it("fails without echoing the key", () => {
    assert.throws(() => parseServiceAccountKey({}), /MAIL_SERVICE_ACCOUNT_KEY is not set/)
    assert.throws(
      () => parseServiceAccountKey({ MAIL_SERVICE_ACCOUNT_KEY: "{secret-garbage" }),
      (err: unknown) => err instanceof MailConfigError && !err.message.includes("secret-garbage"),
    )
    assert.throws(
      () => parseServiceAccountKey({ MAIL_SERVICE_ACCOUNT_KEY: JSON.stringify({ client_email: "a@b" }) }),
      /private_key/,
    )
  })
})
