// Closed registration (auth/start), invites, the public /i/{token} page and the OTP mail log.
// Handlers cannot see file-scope variables, so shared code is required inside each handler.

// With BUYLIST_MAIL_LOG set (tests, local dev) every system mail (login code, new-device alert, ...) is written to the
// log instead of being sent. The OTP record itself is already created at this point, so requestOTP / authWithOTP work as usual.
onMailerSend((e) => {
  if (!$os.getenv("BUYLIST_MAIL_LOG")) {
    e.next()
    return
  }
  const { sendMail } = require(`${__hooks}/lib/mailer.js`)
  sendMail(e.app, { to: e.message.to[0].address, subject: e.message.subject, html: e.message.html })
})

// Creates the account (verified, random password) when the email has an open invite; the client then calls requestOTP.
routerAdd("POST", "/api/buylist/auth/start", (e) => {
  const { httpError } = require(`${__hooks}/lib/util.js`)
  const { findOpenByToken, findOpenByEmail } = require(`${__hooks}/lib/invites.js`)

  const body = new DynamicModel({ email: "", inviteToken: "" })
  e.bindBody(body)
  const email = String(body.email || "").trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, "bad_request", "A valid email is required")

  try {
    $app.findAuthRecordByEmail("users", email)
    return e.json(200, { ok: true })
  } catch (_) {
    /* no such user yet */
  }

  if (!findOpenByToken($app, body.inviteToken) && findOpenByEmail($app, email).length === 0) {
    throw httpError(403, "invite_required", "An invitation is required")
  }

  const user = new Record($app.findCollectionByNameOrId("users"))
  user.set("email", email)
  user.set("name", email.split("@")[0])
  user.set("verified", true)
  user.setPassword($security.randomString(32))
  try {
    $app.save(user)
  } catch (err) {
    // a concurrent request may have created the same user; anything else is a real error
    try {
      $app.findAuthRecordByEmail("users", email)
    } catch (_) {
      throw err
    }
  }
  return e.json(200, { ok: true })
})

routerAdd("POST", "/api/buylist/groups/{id}/invites", (e) => {
  const { publicBaseUrl } = require(`${__hooks}/lib/util.js`)
  const { sharableGroup, findReusable, createInvite } = require(`${__hooks}/lib/invites.js`)

  const groupId = e.request.pathValue("id")
  sharableGroup($app, groupId, e.auth.id)

  const inv = findReusable($app, groupId, "") || createInvite($app, groupId, e.auth.id, "")
  return e.json(200, {
    token: inv.getString("token"),
    url: `${publicBaseUrl()}/i/${inv.getString("token")}`,
    expiresAt: inv.getString("expires_at"),
  })
}, $apis.requireAuth())

routerAdd("POST", "/api/buylist/groups/{id}/invites/email", (e) => {
  const { httpError, publicBaseUrl, escapeHtml } = require(`${__hooks}/lib/util.js`)
  const { sharableGroup, findReusable, createInvite } = require(`${__hooks}/lib/invites.js`)
  const { sendMail } = require(`${__hooks}/lib/mailer.js`)

  const groupId = e.request.pathValue("id")
  const group = sharableGroup($app, groupId, e.auth.id)

  const body = new DynamicModel({ email: "" })
  e.bindBody(body)
  const email = String(body.email || "").trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, "bad_request", "A valid email is required")

  const inv = findReusable($app, groupId, email) || createInvite($app, groupId, e.auth.id, email)
  const url = `${publicBaseUrl()}/i/${inv.getString("token")}`
  const name = group.getString("name")
  sendMail($app, {
    to: email,
    subject: `Приглашение в список «${name}»`,
    html:
      `<p>Тебя приглашают в список «${escapeHtml(name)}».</p>` +
      `<p><a href="${escapeHtml(url)}">Принять приглашение</a></p>` +
      `<p>${escapeHtml(url)}</p>`,
  })
  return e.json(200, { ok: true })
}, $apis.requireAuth())

routerAdd("POST", "/api/buylist/invites/{token}/revoke", (e) => {
  const { httpError } = require(`${__hooks}/lib/util.js`)
  let inv
  try {
    inv = $app.findFirstRecordByData("invites", "token", e.request.pathValue("token"))
  } catch (_) {
    throw httpError(404, "not_found", "Invite not found")
  }
  const group = $app.findRecordById("groups", inv.getString("group"))
  if (group.getString("owner") !== e.auth.id) throw httpError(403, "forbidden", "Only the owner can revoke invites")
  inv.set("revoked", true)
  $app.save(inv)
  return e.json(200, { ok: true })
}, $apis.requireAuth())

routerAdd("GET", "/api/buylist/invites/{token}", (e) => {
  const { findOpenByToken } = require(`${__hooks}/lib/invites.js`)
  const token = e.request.pathValue("token")
  let groupName = ""
  try {
    const inv = $app.findFirstRecordByData("invites", "token", token)
    groupName = $app.findRecordById("groups", inv.getString("group")).getString("name")
  } catch (_) {
    return e.json(200, { groupName: "", valid: false })
  }
  return e.json(200, { groupName, valid: findOpenByToken($app, token) !== null })
})

routerAdd("POST", "/api/buylist/invites/claim-email", (e) => {
  const { findOpenByEmail, addMember } = require(`${__hooks}/lib/invites.js`)
  const groupIds = []
  for (const inv of findOpenByEmail($app, e.auth.getString("email").toLowerCase())) {
    const groupId = inv.getString("group")
    if (groupIds.includes(groupId)) continue
    addMember($app, groupId, e.auth.id)
    groupIds.push(groupId)
  }
  return e.json(200, { groupIds })
}, $apis.requireAuth())

routerAdd("POST", "/api/buylist/invites/{token}/accept", (e) => {
  const { httpError } = require(`${__hooks}/lib/util.js`)
  const { findOpenByToken, addMember } = require(`${__hooks}/lib/invites.js`)
  const inv = findOpenByToken($app, e.request.pathValue("token"))
  if (!inv) throw httpError(410, "invite_invalid", "The invitation is expired or revoked")
  const groupId = inv.getString("group")
  addMember($app, groupId, e.auth.id)
  return e.json(200, { groupId })
}, $apis.requireAuth())

// Public landing page for invite links: opens the app via the buylist:// scheme (until App Links) or offers the APK.
routerAdd("GET", "/i/{token}", (e) => {
  const { publicBaseUrl, escapeHtml } = require(`${__hooks}/lib/util.js`)
  const { findOpenByToken } = require(`${__hooks}/lib/invites.js`)
  const token = e.request.pathValue("token")

  let groupName
  try {
    const inv = $app.findFirstRecordByData("invites", "token", token)
    groupName = $app.findRecordById("groups", inv.getString("group")).getString("name")
  } catch (_) {
    return e.html(404, "<!doctype html><meta charset=\"utf-8\"><title>Buy list</title><p>Приглашение не найдено.</p>")
  }

  const base = publicBaseUrl()
  const valid = findOpenByToken($app, token) !== null
  const inviteUrl = `${base}/i/${token}`
  const apkUrl = `${base}/apk/buylist.apk`
  const body = valid
    ? `<p>Тебя приглашают в список</p><h1>${escapeHtml(groupName)}</h1>` +
      `<p><a class="btn" href="buylist://join?token=${encodeURIComponent(token)}">Открыть в приложении</a></p>` +
      `<p><a href="${escapeHtml(apkUrl)}">Скачать приложение</a></p>` +
      `<p class="hint">Если кнопка не сработала, установи приложение и снова открой эту ссылку:<br>${escapeHtml(inviteUrl)}</p>`
    : `<h1>${escapeHtml(groupName)}</h1><p>Приглашение недействительно или истекло. Попроси отправить новое.</p>`

  return e.html(
    200,
    `<!doctype html><html lang="ru"><head><meta charset="utf-8">` +
      `<meta name="viewport" content="width=device-width, initial-scale=1"><title>Приглашение — Buy list</title>` +
      `<style>body{font-family:system-ui,sans-serif;max-width:28rem;margin:3rem auto;padding:0 1rem;text-align:center}` +
      `.btn{display:inline-block;padding:.8rem 1.4rem;background:#2e7d32;color:#fff;border-radius:.5rem;text-decoration:none}` +
      `.hint{color:#666;font-size:.9rem;word-break:break-all}</style></head><body>${body}</body></html>`,
  )
})
