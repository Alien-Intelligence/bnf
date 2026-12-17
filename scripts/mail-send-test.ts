// scripts/mail-send-test.ts
// One REAL send through lib/mail, for the WP11.1 acceptance: run it from the
// dev host with BNF_MAIL and MAIL_SERVICE_ACCOUNT_KEY in the environment.
//
//   MAIL_TEST_TO=inbox@example.org npm run mail:send-test
//
// Prints the Gmail message id on success (record it); exits 1 with the error
// otherwise. Never prints the key.

import { MailError, sendMail } from "@/lib/mail"

async function main(): Promise<void> {
  const to = process.env.MAIL_TEST_TO
  if (to === undefined || to.trim() === "") {
    throw new Error("MAIL_TEST_TO is not set (the test inbox address)")
  }
  const sentAt = new Date().toISOString()
  const id = await sendMail({
    to,
    subject: `BnF mail transport test ${sentAt}`,
    text: `Test send from scripts/mail-send-test.ts at ${sentAt}.`,
    html: `<p>Test send from <code>scripts/mail-send-test.ts</code> at ${sentAt}.</p>`,
  })
  console.log(`sent to ${to}: gmail message id ${id}`)
}

main().catch((err: unknown) => {
  console.error(err instanceof MailError ? `${err.name} (${err.kind}): ${err.message}` : err)
  process.exit(1)
})
