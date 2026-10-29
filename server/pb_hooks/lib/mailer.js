// Outgoing mail. Loaded inside handlers: require(`${__hooks}/lib/mailer.js`)

/**
 * Sends one email. With BUYLIST_MAIL_LOG set (tests, local dev) the message is appended to that file
 * as one JSON line and nothing is sent; otherwise it goes through the configured PocketBase mailer.
 */
function sendMail(app, { to, subject, html }) {
  const logFile = $os.getenv("BUYLIST_MAIL_LOG")
  if (logFile) {
    let prev = ""
    try {
      prev = toString($os.readFile(logFile))
    } catch (_) {
      /* first message */
    }
    $os.writeFile(logFile, prev + JSON.stringify({ to, subject, html }) + "\n", 0o644)
    return
  }

  const meta = app.settings().meta
  app.newMailClient().send(
    new MailerMessage({
      from: { address: meta.senderAddress, name: meta.senderName },
      to: [{ address: to }],
      subject,
      html,
    }),
  )
}

module.exports = { sendMail }
