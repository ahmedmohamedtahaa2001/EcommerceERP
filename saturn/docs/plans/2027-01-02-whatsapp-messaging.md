# WhatsApp messaging with two providers: plan

Goal: modules say *what* to tell a customer; the business's settings say *who*
carries it (Meta Cloud API or a self-hosted OpenWA gateway).

## Decisions

1. **`OrgMessenger.send` stays the one way to send.** It was already neutral, so
   no calling module changes. Providers sit under it, behind `WhatsAppAdapter`.
2. **No second queue for those that have one.** Flows, confirmations, carts,
   automatic messages and the Inbox keep their own record and retries: their
   state is part of their business. New modules use the shared `MessageOutbox`,
   carried out by the existing timetable (`JobScheduler`).
3. **Webhooks use the existing durable inbox** (`integration_inbox`).
4. **One provider at a time, chosen on purpose.** Nothing falls over from one to
   the other by itself: it would be another number, and perhaps the same message twice.
5. **Capabilities instead of pretending.** No buttons: numbered lines, and a typed
   answer is read as the button. No templates: the plain words. No 24-hour rule: no such block.
6. **An unclear send is repeated only where the provider promises not to send it
   twice** (OpenWA's `Idempotency-Key`), on the same connection, and only from the outbox.

## Who owns which files

| Part | Files |
| --- | --- |
| Contract | `integration/whatsapp/types.ts`, `errors.ts`, `connections/files.ts` (changes only through the lead) |
| Meta adapter, gateway, messenger, outbox, monitor, routes, migration, wiring | lead |
| OpenWA adapter | `integration/whatsapp/openwa/**`, `tests/openwa-*.test.ts`, `tests/helpers/fake-openwa.ts` |
| Screens | `apps/web/src/pages/connections/**`, `pages/inbox/**`, `lib/api/{whatsapp,conversations}.ts` |
| Review | two independent reviewers, no changes to code |
