/// <reference path="../pb_data/types.d.ts" />

// Login code email (users.otp): Russian subject and body. {OTP} is replaced by PocketBase.

migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("users")
    users.otp.emailTemplate.subject = "Код входа в Buy list"
    users.otp.emailTemplate.body = "Твой код: {OTP}"
    app.save(users)
  },
  (app) => {
    const users = app.findCollectionByNameOrId("users")
    users.otp.emailTemplate.subject = "OTP for {APP_NAME}"
    users.otp.emailTemplate.body =
      "<p>Hello,</p><p>Your one-time password is: <strong>{OTP}</strong></p>" +
      "<p><i>If you didn't ask for the one-time password, you can ignore this email.</i></p>" +
      "<p>Thanks,<br/>{APP_NAME} team</p>"
    app.save(users)
  },
)
