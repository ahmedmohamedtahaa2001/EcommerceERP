# WhatsApp Cloud API (Meta): setup and daily work

The official way. Written from Meta's documentation (read on 2027-01-02) and
tested with an imitation; not tried with a real account.

## Setting up

1. **Meta for Developers:** create an app, add WhatsApp, note the **phone number
   ID**, the **WhatsApp Business account ID** and the **app secret**. Put the app in
   **Live** mode; some webhooks are not sent otherwise.
2. **Access token:** make one for a **system user** with `whatsapp_business_messaging`
   and `whatsapp_business_management`, and give that user access to the WhatsApp
   account *and* the messaging account.
3. **Payment method:** add one. Since 2026-10-01 Meta also charges for ordinary
   answers after the first 1,000 a month, and does not deliver them without one.
4. **SATURN → Connections:** enter all of it. Enter the business account ID too,
   though it is optional: without it SATURN can't see templates, payment or whether
   webhooks are subscribed. **Type your own verify token**; a generated one can't be
   read afterwards.
5. **Webhook at Meta:** paste the address SATURN shows and the verify token.
   Subscribe to `messages`, `user_preferences`, `account_update`,
   `message_template_status_update`, `phone_number_quality_update` and
   `business_capability_update`.
6. **Subscribe the account to the app** (a separate step at Meta):
   `POST /<business account id>/subscribed_apps`.
7. Press **Check now**. It only reads.

## What the state means

| State or problem | What to do |
| --- | --- |
| Access refused | The token expired or lost a right: make a new one |
| Not subscribed | Step 6 |
| No payment method | Step 3 |
| Quality red, sending limited | Send less, and only to people who expect it |
| Sending blocked | Meta's reason is shown; WhatsApp Manager → Account quality |
| Number not connected | Register the number in WhatsApp Manager |

## Limits

- Only approved templates 24 hours after the customer's last message.
- New people per day: 250 at first, then 2,000 and more, by Meta's rules.
- About one message in 6 seconds to the same person.
- SATURN sends templates with values in the text only, in one language.
- People who hide their number can't be answered from SATURN.
- The API version is v25.0, which Meta keeps until 2028-07-29. From 2027 Meta
  splits accounts in two; businesses with several messaging accounts on one
  number will then need a new field.
