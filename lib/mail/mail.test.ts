import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"

import { assertBootMailEnv, parseMailConfig, parseServiceAccountKey, type MailConfig } from "./config"
import { MAIL_ERROR_KIND, MailConfigError, MailError } from "./errors"
import { createMailer, sendMail, type MailLog } from "./index"
import { encodeHeaderText } from "./message"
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

/** The value of a header, folded continuation lines (CRLF + space) included. */
function header(message: string, name: string): string {
  const head = message.split("\r\n\r\n")[0]
  const lines = head.split(/\r\n(?! )/)
  const line = lines.find((l) => l.startsWith(`${name}: `))
  assert.ok(line, `header ${name} present`)
  return line.slice(name.length + 2)
}

/** Decode a header made of one or more encoded-words. */
function decodeWords(value: string): string {
  return value
    .split("\r\n ")
    .map((word) => {
      const m = /^=\?utf-8\?B\?(.+)\?=$/.exec(word)
      assert.ok(m, `encoded word: ${word}`)
      assert.ok(word.length <= 75, `encoded word within 75 characters (${word.length})`)
      return Buffer.from(m[1], "base64").toString("utf8")
    })
    .join("")
}

class RecordingLog implements MailLog {
  readonly lines: string[] = []
  info(message: string): void {
    this.lines.push(message)
  }
  error(message: string): void {
    this.lines.push(message)
  }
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
    assert.equal(decodeWords(header(message, "Subject")), MAIL.subject)
    assert.match(header(message, "From"), /<noreply@alien\.club>$/)
    assert.equal(decodeWords(header(message, "From").replace(/ <[^>]+>$/, "")), CONFIG.senderName)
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

describe("sendMail contract", () => {
  it("puts the HTTP status of a transport failure on the error, nothing else", async () => {
    const failing: MailTransport = {
      send: async () => {
        throw new MailError(MAIL_ERROR_KIND.TRANSPORT, "gmail send failed: Too Many Requests", 429)
      },
    }
    await assert.rejects(
      () => createMailer(CONFIG, failing).sendMail(MAIL),
      (err: unknown) => err instanceof MailError && err.status === 429,
    )
  })

  it("aborts on the caller's signal, and an already-aborted signal sends nothing", async () => {
    const controller = new AbortController()
    let seen: AbortSignal | undefined
    const hanging: MailTransport = {
      send: ({ signal }) => {
        seen = signal
        return new Promise<string>(() => {})
      },
    }
    const pending = createMailer({ ...CONFIG, sendTimeoutMs: 5_000 }, hanging).sendMail(MAIL, {
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(), 10)
    await assert.rejects(
      () => pending,
      (err: unknown) => err instanceof MailError && err.kind === MAIL_ERROR_KIND.ABORTED,
    )
    assert.equal(seen?.aborted, true)

    const transport = new RecordingTransport()
    await assert.rejects(
      () => createMailer(CONFIG, transport).sendMail(MAIL, { signal: AbortSignal.abort() }),
      (err: unknown) => err instanceof MailError && err.kind === MAIL_ERROR_KIND.ABORTED,
    )
  })

  it("logs the id and the recipient count on success, never the address", async () => {
    const log = new RecordingLog()
    await createMailer(CONFIG, new RecordingTransport(), log).sendMail(MAIL)
    assert.deepEqual(log.lines, ["[mail] sent id=gmail-id-1 recipients=1"])
  })

  it("logs the kind and the status on failure, never the address or the reason text", async () => {
    const log = new RecordingLog()
    const failing: MailTransport = {
      send: async () => {
        throw new MailError(MAIL_ERROR_KIND.TRANSPORT, `refused ${MAIL.to}`, 503)
      },
    }
    await assert.rejects(() => createMailer(CONFIG, failing, log).sendMail(MAIL), MailError)
    assert.deepEqual(log.lines, ["[mail] send failed kind=transport status=503"])
  })

  it("rejects, rather than throwing synchronously, when the environment is not configured", async () => {
    const saved = { mail: process.env.BNF_MAIL, key: process.env.MAIL_SERVICE_ACCOUNT_KEY }
    delete process.env.BNF_MAIL
    delete process.env.MAIL_SERVICE_ACCOUNT_KEY
    try {
      let pending: Promise<string> | undefined
      assert.doesNotThrow(() => {
        pending = sendMail(MAIL)
      })
      await assert.rejects(() => pending as Promise<string>, MailConfigError)
    } finally {
      if (saved.mail !== undefined) process.env.BNF_MAIL = saved.mail
      if (saved.key !== undefined) process.env.MAIL_SERVICE_ACCOUNT_KEY = saved.key
    }
  })
})

describe("encodeHeaderText", () => {
  it("splits long text into encoded-words of at most 75 characters that decode back", () => {
    const long = "Vérifiez votre adresse électronique pour accéder à l'espace Corpus BnF — Alien Intelligence"
    const encoded = encodeHeaderText(long)
    assert.ok(encoded.includes("\r\n "), "folded onto several words")
    assert.equal(decodeWords(encoded), long)
  })

  it("never splits a multi-byte character across words", () => {
    const text = "é".repeat(80) + "日本語".repeat(30) + "😀".repeat(20)
    assert.equal(decodeWords(encodeHeaderText(text)), text)
  })

  it("keeps a short text in one word", () => {
    assert.ok(!encodeHeaderText("Bonjour").includes("\r\n"))
  })
})

describe("assertBootMailEnv", () => {
  const KEY = JSON.stringify({ client_email: "sa@p.iam", private_key: "PK" })
  const good = { BNF_MAIL: JSON.stringify(CONFIG), MAIL_SERVICE_ACCOUNT_KEY: KEY }

  it("passes with both variables valid", () => {
    assert.doesNotThrow(() => assertBootMailEnv(good))
  })

  it("fails naming BNF_MAIL when it is missing or invalid", () => {
    assert.throws(() => assertBootMailEnv({ MAIL_SERVICE_ACCOUNT_KEY: KEY }), /BNF_MAIL is not set/)
    assert.throws(() => assertBootMailEnv({ ...good, BNF_MAIL: "{}" }), /BNF_MAIL is invalid/)
  })

  it("fails naming MAIL_SERVICE_ACCOUNT_KEY when it is missing or invalid", () => {
    assert.throws(() => assertBootMailEnv({ BNF_MAIL: good.BNF_MAIL }), /MAIL_SERVICE_ACCOUNT_KEY is not set/)
    assert.throws(
      () => assertBootMailEnv({ ...good, MAIL_SERVICE_ACCOUNT_KEY: "{}" }),
      /MAIL_SERVICE_ACCOUNT_KEY has no non-empty string for: client_email, private_key/,
    )
  })
})

describe(".env.example", () => {
  /** The KEY=value lines of .env.example (comments and blanks skipped). */
  function envExample(): Record<string, string> {
    const env: Record<string, string> = {}
    for (const line of readFileSync(".env.example", "utf8").split("\n")) {
      const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line)
      if (match) env[match[1]] = match[2]
    }
    return env
  }

  it("ships a BNF_MAIL that parses", () => {
    assert.doesNotThrow(() => parseMailConfig(envExample()))
  })

  it("ships a MAIL_SERVICE_ACCOUNT_KEY placeholder the boot check refuses, naming it", () => {
    assert.throws(
      () => assertBootMailEnv(envExample()),
      (err: unknown) => err instanceof MailConfigError && err.message.includes("MAIL_SERVICE_ACCOUNT_KEY"),
    )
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
      (err: unknown) => err instanceof MailConfigError && err.message.includes(`Unrecognized key: "extra"`),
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
