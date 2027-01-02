# SATURN changelog

What changed, newest first, in plain words. Each entry says what was checked
and what was not.

---

## WhatsApp through two providers

API, console and **one migration** (`20270113000100`: two tables, new empty columns, one wider check; no row is changed). Nothing is switched on by it. Without WhatsApp connected everything is as before.

- **A second provider.** Besides Meta's Cloud API a business can connect **OpenWA**, a gateway it hosts itself with an ordinary WhatsApp phone. It is not official, and WhatsApp can block the number.
- **You choose who carries the messages** (Connections). Automations, confirmations, carts and the Inbox work the same with both. Nothing switches by itself.
- **Honest differences:** OpenWA has no buttons, so customers get numbered lines and answer with the number. It has no templates and no 24-hour rule.
- **How the connection stands** is looked at every 10 minutes, with what to do. A new alert says when WhatsApp can't send for 15 minutes.
- **A shared queue** for modules without one: sent once per key, tried again when that is safe. Nothing uses it yet.
- **Corrected for Meta:** numbers go out with the `+` (Meta's documents say it adds the business's own country code otherwise); webhooks up to 8 MB are taken, before only 1; they are stored first and answered at once; news about another number on the same app is left out; a customer who stops offers in WhatsApp itself is respected; a problem with the account that Meta reports later is shown; one customer's wrong number no longer marks the connection as failed; a message that is too long is refused and not sent to fail. The same order question can be sent again after two minutes, before one.
- **A "no" cancels only what was asked.** Typed words confirm or cancel an order only if SATURN had asked about it, before the customer wrote, and no colleague wrote in between. Before, "no" from a customer with one open order cancelled it even when nobody had asked. Now that "no" is only noted on the order, which is still asked about later. "Please cancel my order" always reaches a person.
- **A long list of order questions** pressed twice asks nobody twice within an hour.
- **Address check:** private addresses written in an IPv6 form are refused for every outside address SATURN calls.
- **For developers:** [the design](../architecture/whatsapp-messaging.md), [Meta](../integrations/whatsapp-cloud.md), [OpenWA](../integrations/openwa.md).
- **Checked** with local databases and imitations of both providers. Flows were tried through both from the customer's message to the confirmed order, and the migration on a copy of the live data. **Not checked:** a real number, token or gateway.

---

## Orders: one check, one hold, and the truth about the store

API, console and **one migration** (`20270111000100`: one table, three functions, one index, two trigger functions replaced; no row is changed).

- **The automatic check** runs once at a time for each order, and holding the stock and moving the order are one step. Before, two checks at once or a crash could hold stock twice, and a cancelled order could come back.
- **An item SATURN doesn't know** no longer stops anything: the order enters, its page names the item, and somebody with the right to change products chooses the product. Waiting and later orders follow. A wrong choice can be corrected.
- **Changed here and in Shopify:** SATURN stops and asks *Send ours* or *Keep the store's*. Before, ours went over the store's change without a word.
- **Changed in Shopify after the order was checked:** a problem says so (items, phone, or address after the label), and closes by itself when both agree on the items.
- **The order's page** shows products with pictures and sizes, problems, the last call, returns, refunds, tickets, other orders of the customer, and how the order stands in the store. Every button that can't be used now says why.
- **Actions on many orders** list each order that did not go through, with its reason, leave orders alone that moved since the list was read, and stop when you leave the page.
- **Warehouses:** who may not hold stock in a warehouse is told so. Before, the order went on hold as "out of stock".
- **A problem** can be given only to an active member of the team.
- **The reconciliation report** no longer moves orders. It only reports.
- **Automations** can start from the three new problems.
- **For programs:** `POST /v1/cod-tasks/:id/attempt` with confirmed, cancelled or changed now ends in the call centre like a call does: it is recorded as a call, needs a checked order to confirm, and no longer answers with `attempts`.
- **For developers:** [the module](../architecture/orders.md), [sync, money and repair](../architecture/orders-operations.md).
- **Checked** with invented data on local databases, with an imitation of Shopify, and in a browser. **Not checked:** a real Shopify store, Bosta or real messages.

---

## The Inbox: customers' WhatsApp conversations

API, console and **one migration** (`20270112000100`: new columns on a table nobody used on screen, one new table, one column on ticket messages; it changes no business row). Nothing is switched on by it, and without WhatsApp connected nothing can be sent.

- **Customers → Inbox.** Every WhatsApp message of a customer is kept in one conversation per number, with our answers, automatic messages and notes for the team. Before, messages were read by the automations and then not shown anywhere.
- **Who waits.** A customer waits until WhatsApp took an answer. If an answer fails, also hours later, they wait again. Lists for waiting, with nobody, mine, unread, all open and closed.
- **Answers that tell the truth.** Each one shows whether it is being sent, taken, delivered, read, failed (with the reason) or unclear. An unclear one is never sent again by itself.
- **WhatsApp's 24 hours.** After that only an approved template can be sent, and the screen says so.
- **Two people.** Whoever answers second is told that a colleague has just answered.
- **Beside it:** the customer, their last orders and open tickets; choose the customer, make a ticket, give it to a colleague.
- **Support tickets:** with WhatsApp connected, a reply is really sent and shows what became of it. Without it, it is only written down, as before. "I answered another way" writes down an answer given by phone.
- **Automation:** a new start "a customer writes and needs an answer" and a new step "give the chat to a person". The steps for a confirmation call, a support ticket and a refund are now also in the list of steps to add; they were missing there.
- **Hidden numbers:** more ways of writing a phone number are now recognised and hidden from people who may not see them, everywhere in SATURN.
- **For developers:** [how it works](../architecture/inbox.md).
- **Checked** with invented data on local databases and in a browser, in both languages and on a phone's width. **Not checked:** real WhatsApp messages, pictures and delivery reports.

---

## Automation as shared infrastructure

API, console and **one migration** (`20270110000100`: columns and indexes, triggers that write events, stricter rights on the event log; it writes the events of the last 25 hours and changes no business row). Nothing is switched on by it.

- **One log of what happened.** Every important change of an order, call, parcel, return, refund, payment, problem, ticket or consent is written down together with the change. Automations read this log and no longer the tables of other parts.
- **What happened** is a new tab under Automations and in the automation history. For each event it shows which flows it started, why others did not start, and everything that followed from it.
- **Eight new starts:** a person edits the order, the order joins the call list, a call is given to somebody, the return reaches a state, the refund reaches a state, only part of the cash came in, a ticket is opened, a ticket reaches a state.
- **Three new steps:** a confirmation call, a support ticket, and asking for a refund. The refund is asked for only when there is nothing to judge, always waits for the approval of somebody who did not inspect the return, and moves no money.
- **Returns page:** ask for a refund of an inspected return, and refuse one that waits. While one waits, no second one can be asked for, and all refunds of an order together never pass its total. Before, a refund could only be asked for through the API and never refused.
- **Two more ready-made drafts:** call after a failed delivery, refund after the inspection.
- **An event nobody can read** starts nothing and shows up on the health page, where it can be tried again.
- **What automation does** in calls, tickets and refunds is in the audit log.
- **For developers:** [how it works and how a new module joins](../architecture/events-and-automation.md).
- **Checked** with invented data on local databases and in a browser, in both languages. **Not checked:** real WhatsApp, Telegram, Bosta and Shopify.

---

## Automation: more ways to start, and a history people work from

API, console and **one migration** (`20270109000100`: four columns and six indexes; no row is changed). Nothing is switched on by it.

- **Five new starts:** an order stays in a state for some time (5 minutes to 30 days), a call by your team ends with a result, the cash is collected, a problem is opened, or a person starts it from the order's page.
- **New step: a note** on the order for the team.
- **Conditions in groups:** "over 3,000 and (cash on delivery or refused before)". Also new to look at: the age of the order, hours in its state, hour and weekday in Egypt, the last call's result, what is still to pay, collected or not, open problems.
- **Starts within seconds** of a change instead of at the next minute. The check every minute stays as the net.
- **History** can be searched by order, start, result and day, and shows what **needs a person**. A failed run leaves that list when someone tries it again, decides it or marks it as dealt with. Nothing is sent by marking.
- **Automation history** is also a page for people who work on orders but may not change flows. It shows what they could already see order by order.
- **Alert** when the last three runs of a flow all failed.
- **Seven more ready-made drafts:** order waiting too long, customer didn't pick up, big order, late parcel, return, delivery problem, apology for a delay.
- **Limits:** all waits of a flow add up to 30 days at most, and a run ends after 35 days and is left to a person. A flow that already waits longer goes on, but must be shortened before it is published again.
- **Starting by hand** needs the same rights as doing it by hand: a flow that makes a parcel or gives the call to somebody can be started only by who may do that.
- **After a wait** a flow sends what it was drawn to send, even when the automatic message told the news it began with. Without a wait, and for a confirmation made after the wait, the same news is still told only once.
- **Known:** if a collected amount is taken back and counted again, "the cash is collected" can start late for that payment, once.
- **Checked** with invented data on local databases and in a browser, in both languages. **Not checked:** real WhatsApp, Telegram and Bosta.

---

## v2.3

Released 2026-12-31: the call centre, and the two safer-sync parts below, which are on the live database already.

---

## The call centre (v2.3)

API, console and **one migration** (`20270108000100`: two indexes and one function; no data changes).

- **One customer, one caller.** All waiting orders of a customer go to the same person. Before, two people could call the same customer about two orders.
- **An answer is never lost halfway.** If the connection breaks after the order changed, saving again completes the call. Before, it said "already answered" and the call was missing.
- **Stock of a cancelled order is always freed.** If the server stopped halfway, the units stayed reserved for ever; now trying again frees them, and so does a check every 10 minutes.
- **Promised callbacks come first,** and late ones have their own list.
- **Team tab:** who has what, who is late, who is on a call, and what everybody did today.
- **Move many customers** at once, with the result shown before anything moves.
- **Calling rules:** how often to try, and giving untouched customers back to everyone after some hours. The second is off until someone chooses it.
- **The call screen** shows the customer's other waiting orders, colleagues' notes, tags and the delivery fee; keys 1 to 8 choose the result; a refresh loses nothing.
- **Filters** by person, last call and governorate, kept in the address. The answered list has search and pages.
- Whoever approves cancellations (Supervisor, once the access rules are switched on) may also move customers.
- **Checked** with invented data on local databases and in a browser. **Not checked:** real calls and real callers.

---

## Nothing lost, nothing claimed (v2.3)

API, console and **six migrations** (`20270107000100` to `20270107000600`).

- **WhatsApp version v25.0**, good until 29 July 2028. **Meta stops the version live uses now on 21 January 2027.** A message from a customer who hides their number no longer gets lost without a trace.
- **Long orders** (over 100 items) are read to the end. Before, the rest was silently missing. If Shopify does not give everything, the order waits and is tried again.
- **Orders sent from several places** can now be marked as shipped in Shopify. When Shopify's answer is lost, SATURN asks before sending again, and stock is taken off once.
- **How far back orders go** is said truthfully: "the last 60 days only" when the Shopify app lacks the right `read_all_orders`.
- **Every record that is not in step**, on Integration Health: which customer, cost, stock line, product, order or parcel, why, and what happens next.
- **Lost Shopify notifications are noticed.** SATURN checks every six hours and only looks; the platform administrator puts them back with a button.
- **Orders deleted in Shopify** open a problem before they ship. Nothing is cancelled by itself. Orders already deleted before SATURN first asks about them are not marked.
- **Two people editing one order:** the second is told, instead of silently undoing the first.
- **Deposits, off at first** (Money → Costs): what the customer paid in the shop comes off the cash the courier collects. Anything unclear goes to a person.
- **Changes at once, also with deposits off:** SATURN refuses to make a parcel that would collect nothing although the order is not fully paid. A paid order is no longer quoted its full price in confirmation messages.
- The order download has two new last columns: already paid, and what the courier collects.
- **Checked** with invented data, local databases and stand-ins. **Not checked:** the real Shopify, Bosta and WhatsApp.

---

## A safer sync with Shopify and Bosta (v2.3)

API, console and **two migrations** (`20270106000100`, `20270106000200`). **Shopify stops the version live uses now on 16 January 2027.** Without
this release, stock changes made by people would then no longer reach the store.

- **Shopify version 2026-07**, set in one place (`shopify/admin-api.ts`), good until 16 July 2027. The Health page warns 60 days before it ends.
- **Stock is sent once.** Every change carries a key, so Shopify can tell a repeat from a new change. When an answer is lost, SATURN repeats with the
  same key or looks at the number. After a day without a clear answer a person compares and decides: **Retry**, or the new button **Already in
  Shopify** (Integration Health, Shopify). Stock edits that were tried before this release are asked about in the same way.
- **Stock arriving at a location that does not carry the item:** Shopify now takes the number silently and does not sell it. SATURN adds the item to
  the location first.
- **Edits are kept.** A second edit saved while the first is being sent is sent too. A count that is still waiting is not overwritten by the next sync.
- **Stock follows Shopify when an item is taken off a location:** SATURN's number there becomes 0.
- **Very large changes** (over 1,000 orders at once) are read in parts, one run after the other. Before, the sync could stay on the same part. An order that cannot be read is asked for again.
- **One faulty product** no longer makes every sync read the whole catalog again.
- **A refused Shopify key** is renewed at the next call. A dropped database connection no longer stops the server during a sync.
- **Bosta:** an update that was saved only halfway is finished at the next run. Finished parcels are asked about once a day for a month, so a correction is
  seen. A lost parcel opens a problem, also a parcel that came back while Shopify says delivered.
- **Stock of a shipped order leaves completely or not at all.** A job finishes what was interrupted, for orders of the last two days.
- **Two new alerts, on by default:** no successful sync for 3 hours, and edits that could not be sent. They appear on the Alerts page. Old problems found by a check no longer count as late.
- **Checked** with invented data, a local database and stand-ins for Shopify and Bosta. The Shopify queries were checked against Shopify's published
  2026-07 definition. **Not checked:** the real services.

---

## v2.2

2026-12-31. The two sections below, with 2 database migrations, rehearsed first on a copy of the live data. Everything new is
switched off: no flow is published, no reminder or automatic message is on, and access rules are as before.

## SATURN runs its own automation (v2.2)

API, console and **one migration** (`20270105000100_automation_scheduler.sql`), on top of the flows below. No n8n or Make is needed for any of it. Everything new is off until the owner switches it on.

- **Background jobs** are written down in the database: when each is due, how it went, and what failed (Integration Health → Background jobs). After a stop, an overdue job runs once. Two servers never run the same job together.
- **Abandoned carts:** Automations → Abandoned carts. Off at first. The owner chooses who may be written to, when and how often. Before every reminder SATURN looks again: has the customer ordered, refused, or left a later cart?
- **"Stop" is understood.** "الغاء الاشتراك", "مش عايز رسايل", "unsubscribe" stop offers to that number and never cancel an order. A limit of offers per customer: one a day and three a week, can be changed.
- **Answers are read more strictly (changes the usual confirmation too).** A yes or a no must be the whole message. "مفيش مشكلة" used to cancel the order and "تمام بس الغيها" used to confirm it; both now go to a person. More answers will wait for a person than before.
- **Unclear messages** are never sent again by themselves. A person says "It arrived" or closes them.
- **Alerts and approval requests to the team's Telegram**, and a fuller **morning report** that says for each channel whether it arrived. Both off at first.
- **Orders cancelled here but still open in Shopify** open a problem, with a button for a person. A cancellation is not sent when the order is paid or shipped in Shopify: that is done there by hand, with the refund. This also holds for the owner.
- **A paused flow can be resumed** without publishing unfinished changes, and nobody can publish a version they haven't seen.
- **Less is shown:** warehouse and production no longer see names and phones in carts and automatic messages.
- **For who still uses n8n:** a workflow that calls `/v1/cart-recovery/run` is refused (409) until reminders are switched on in SATURN.
- **Checked** with invented data and stand-ins for WhatsApp, Telegram, Shopify, Bosta and a mail server; the server was killed while sending 200 messages: none was sent twice. Two independent reviews. **Not checked:** the real services.

---

## Automation flows (v2.2)

API, console and **one migration** (`20270104000100_automation_flows.sql`). Nothing runs until someone publishes a flow.

- **Flows:** Automations → Flows. Draw what SATURN should do by itself: what starts it, messages, questions, conditions, waiting, tags, problems, the confirmation call, the parcel. Nine ready-made drafts. Try a flow on an order before publishing; nothing real happens.
- **Every run is recorded** step by step, with the reason when it failed. Try again on the same or the running version, or stop it. The order page shows what automation did with that order.
- **Add-on offers:** one more product at a special price, with the answers. An accepted offer opens a problem for a person; the order is not changed by itself.
- **Tag rules:** tags added, and removed if you want, when conditions hold. A tag a person added is never removed.
- **Kept safe:** once per order unless you say otherwise; messages wait for calling hours; a run ends when its order is cancelled; an unclear answer from WhatsApp or the courier is never repeated by itself; cancelling happens only by the customer's own answer, and only when no parcel or payment stands against it.
- **Not included:** address correction by AI, several WhatsApp numbers, and message kinds other than text, buttons, lists and one picture.
- **One voice per event:** when an automatic message and a flow are both on for the same event, the customer gets one message. If one of them fails for certain, the other may send. Two flows on the same event still both write.
- **Changed also without any flow:** a WhatsApp message that Meta delivers twice counts once. If SATURN fails while reading an answer, it asks Meta to bring it again, and the second reading can only touch the same order. Before, such an answer could be lost.
- **To stop everything:** Pause stops new starts, "Stop runs in progress" ends the running ones, and `FLOWS_DISABLED=1` on the server switches flows and tag rules off completely.
- **Checked** on a local copy with invented data, in Arabic and English, and by two independent reviews. **Not checked:** a real WhatsApp message, a real Telegram message, a real parcel.

---

## 2026-12-30: warehouse, money, claims and daily work

API, console and **seventeen migrations** (`20270103000100` to `20270103001700`). Released together with the two sections below; the live data was backed up and the migrations rehearsed on a copy of it first.

- **New access rules, switched off.** Team → Access rules shows what each role would gain or lose; only the owner switches, and can go back. After the switch: cancelling needs a customer's refusal or an approval, a paid order waits until the money is settled, phones are hidden from those who don't need them, downloads need their own right, and supplier bills go from entered to reviewed to approved. Four new roles: Customer Service, Supervisor, Finance Manager, Procurement. Nobody is moved. Tried on a local copy only; Shopify was not called.
- **Your own roles:** Team → Roles. Make, copy, edit, switch off or delete a role with exact rights, and see what changes before saving. Owner only; given to people after the switch.
- **Fixed after independent reviews:** a customer's typed "cancel" could reach another of their orders; an order could be cancelled while Bosta was making its parcel; a reminder could go to somebody who had refused messages on an older number; a broken WhatsApp account made reminders be given up; the camera could count one piece twice; undoing a receipt could lower a purchase order that never counted it.
- **Download the orders you see:** the Orders page saves exactly the filtered list.
- **Receiving is saved whole or not at all.** Goods waiting for a shelf no longer lower what can be sold, and a receipt entered by mistake can be undone.
- **Handover sheets:** each parcel scanned, closed with a count and a name, printable. **Packing** checks every scan, with sounds.
- **Address warnings** in the call screen and the to-ship list. They never stop an order.
- **Profit is honest:** a missing cost gives "Unknown" instead of a profit that is too high; discounts and refunds are in every figure; currencies are never added together. Figures will change on release day.
- **Payouts from couriers** written down by hand, on the COD page.
- **Cash accounts:** where the money is (box, bank, wallet, staff), with transfers and counts. They do not change profit.
- **Supplier balances:** bills, payments, returns, credit notes and corrections, and what is still owed. They change no stock, product cost or profit.
- **Automatic messages say what really happened:** accepted, delivered, failed with the reason, or "not sure". Outages are tried again up to five times; an unclear answer is never repeated by itself. Fixed: a failing confirmation request was retried without end, and the notifications route said "sent" with no channel connected.
- **Customers can pick another day or say why they cancel**, by message. Off until you switch it on under Automatic messages. Fixed: a tap on "cancel" could cancel the customer's older order instead of the one in the message.
- **WhatsApp templates:** the Credentials page shows what Meta says about each template and whether the ones SATURN uses can be sent. Tried with invented answers only; Meta was not called.
- **Several phones per customer**, found by every search and shown in the call screen. Fixed: merging two customers lost the second one's phone.
- **Fixed:** opening an unknown shipment or supplier gave a server error, and a supplier's damage rate counted every supplier's goods.
- **Change history on products:** what changed in the last 90 days, from what to what, and by whom or from where.
- **Stock counts** have a screen. Fixed: two approvals could correct the stock twice, the counter was not recorded, and every item was opened each time.
- **Tags and saved views** on Orders. Tags stay in SATURN; they are not sent to Shopify.
- **Alerts run by themselves** every 10 minutes from saved limits, and close when the number is back to normal.
- **Returns ask who caused the damage**, and a new Claims tab follows what you ask a courier to pay. SATURN sends nothing to the courier. Fixed: reading a slow courier's scorecard opened a "lost" claim each time.
- **Exceptions show whom they wait for**, and the owner's name instead of an id. A packer can say "can't pack it" with a reason.
- **The product sync says how many variants it left out** because Shopify has no SKU for them.
- **Changed for programs:** `/v1/recipes/runs` rows have `state` instead of `status`. `/v1/cycle-counts` rows have `stockQty` instead of `expectedQty`, empty while the count is open. `/v1/alerts/evaluate` uses the saved limits and needs settings rights. Inspecting damaged or rejected units needs a `cause`. `/v1/claims/:id/close` is replaced by `/v1/claims/:id/step`. `/v1/receipts` refuses a `poId`: use the purchase order's own receive route. Naming something that does not exist answers 400 instead of 500.
- **Checked:** types, lint, focused tests with a local database, the whole test suite, 13 roles through their menu in the browser with invented data, three independent reviews, the migrations on an invented filled database. **Not checked:** a real camera or scanner, printing, daily work on the live data, a real WhatsApp or SMS message. See the final QA checklist.

## 2026-12-30: store orders that did not enter, and screens that say what is true

API and console, **no migration**.

- **Orders shows how many store orders did not enter**, and a new page `/orders/held` gives each one's reason, where to fix it, and retry for one or all. Until now only people with settings rights could find them.
- **Fixed: a corrected order kept failing.** Every retry used the first copy Shopify sent, so a phone added later was never seen. The newest copy is now kept and used.
- **Fixed:** a slow failing try could mark an order as failed after another try had entered it; an order whose import stopped halfway could not be linked; an amount too large to store left no reason; the saved reason could contain the customer's phone.
- **The call screen shows how the customer's other orders ended:** delivered, came back, cancelled, still open. Only for people who may read customers.
- **Support says that it does not send.** The button is "Record my reply", with a line that the customer must be answered by WhatsApp or phone.
- **Removed what looked finished and did nothing:** the Agents page (its automations never ran; `/agents` opens Automations), new webhook subscriptions (refused, because nothing sends them), and "replayed" for a failed job that nothing runs again. The list of old subscriptions no longer returns their signing secrets.
- **Checked:** all API and console tests with a local database, and the screens in a browser with invented data, in Arabic and English, on desktop and phone. **Not checked:** the real store, the live n8n server.

---

## 2026-12-30: landed cost, suppliers and exchanges

API only, **no migration**.

- **Fixed: landed cost.** The first line of a purchase order always got 0 and its share went to the largest line. Saving twice counted the cost twice; now the latest figures replace the earlier ones. It is refused when nothing has been received. Old rows are not changed.
- **Rights:** saving a landed cost needs the right to change inventory; reading reports was enough before. Managers and warehouse supervisors can read supplier names (not contacts), so a purchase order shows its supplier. Adding suppliers still needs settings rights.
- **The one-step exchange (`POST /v1/exchanges`) is refused.** It held no stock, charged the purchase cost and could answer "done" with nothing saved. No screen used it.
- **Checked:** all tests with a local database, among them three saves at the same moment. **Not checked:** whether the live data has old landed costs or exchanges.

---

## v2.1

2026-12-29. Everything in the sections marked v2.1, with 11 database migrations. Before it, the live data was backed up and the migrations were rehearsed on a copy. 6,556 unpaid amounts now follow the order's total; every old amount is in the audit log. The 71 orders marked shipped without a shipment were not changed.

## Call queue (v2.1)

API, console and **one migration** (`20270102000100`, after the ten waiting ones).

- **Confirmations is now a call queue:** "Next customer" hands out one at a time, with lists for now, mine, not taken, later, needs a decision and over a day old.
- **Each call is recorded** with how it ended, a note and the next call, on the order's timeline too. Unanswered calls are planned again between 10:00 and 21:00; after six, a person decides.
- **Cancelling asks for a reason** on the queue, the order page and the bulk bar. The report counts the reasons, and the calls per person.
- **Fixed:** an answer could be saved although the order had not moved, a second answer could cancel an order just confirmed, and an order decided elsewhere stayed in the queue.
- **Checked:** all tests, and in the browser as agent, manager and support (English, and Arabic on a phone). **Not checked:** real WhatsApp messages, live data.

## Before the release: one parcel per order, refunds counted once (v2.1)

API, console, MCP and **two more migrations** (`20261230000100`, `20261230000200`). Ten are waiting in all: `docs/releases/MIGRATION_AUDIT.md`.

- **Bosta: no clear answer never means "failed".** After a timeout SATURN used to send the order again 30 minutes later, which could make a second parcel. Now it never does by itself. It looks for the parcel at Bosta before every request, and the database allows one open request per order, whatever happens to a server or a lock. What stays unclear shows on **To ship** with "Check Bosta again" and, after 30 minutes, "No parcel exists, allow sending" for a person who looked. Details and limits: `docs/integrations/BOSTA_CREATE_GUARANTEES.md`.
- **A tracking number that only Shopify shows** is on To ship with its own decision ("No parcel exists"). A parcel that may belong to several orders can be ruled out on Exceptions with "This parcel is not this order's".
- **The stock of a new product is never dropped.** It waits until the product itself is in Shopify.
- **A parcel found later only answers the request if Bosta made it afterwards.** If that parcel is cancelled, a person is asked again. A second question about an order that already has a parcel, or was cancelled, can be closed on To ship.
- **Edits that wait for the store's currency no longer hold back** cancellations, stock and addresses behind them.
- **New problems:** a parcel request without a clear answer, two parcels on the way for one order, and a cancelled order whose parcel still travels.
- **Removed:** `POST /v1/shipments`, the AI tool `create_shipment` and two sample automations. They could create a parcel with none of these checks.
- **An order Shopify shows as paid or part paid** is not sent to Bosta with the full amount to collect.
- **Shopify refunds were subtracted twice** in profit by order and on the order page. A fully refunded 350 order showed −350; it shows 0. Nothing was wrong in the stored data.
- **Courier statements can't be imported** until someone confirms what a courier's columns mean. Bosta publishes no description, and uses "COD" both for "to collect" and "collected". The database refuses, so no version of the app can.
- **Repairing old payment amounts keeps every old amount** in the audit log, and skips refunded orders and orders marked shipped without a shipment. A Shopify refund no longer lowers what the courier must hand over.
- **Product and cost edits made before the store's currency is known wait** and are then sent. They were closed as "nothing to send".
- **Refunds** must be above zero, and one asked for by an API key always waits for a person. Stock can't be written at another business's location.
- **Money page:** "Delivered, not yet reported collected" replaces "Courier owes you now", and the profit says so when delivered cash isn't reported yet.
- **Not checked:** real Bosta, real Shopify, a real statement, the live database.

---

## Operations integrity: shipments, courier cash, returns (v2.1)

API, console, MCP and **two new migrations** (`20261229000200`, `20261229000300`).

- **"Fulfilled" in Shopify is no longer proof of a parcel.** Cash counts as the courier's only with a linked shipment. The rest shows on its own lines: "Marked shipped, not confirmed" and "Marked delivered, not confirmed".
- **Fulfillment → To ship → Bosta matching** lists those orders with the number saved from Shopify. Check it at Bosta (changes nothing), link it, or record what happened.
- **Bosta sync says what it really read**: complete, partial or failed. Doubtful matches go to a person. The sync never changes orders older than 60 days that are still marked as shipped.
- **Returns are inspected unit by unit**: sellable, damaged, needs repair, rejected. Only sellable units go back to stock, once. Refused parcels can be received from the order page.
- **Courier statements:** a column called "fees", or any fee type SATURN doesn't know, is counted now. It was dropped without a word.
- **Refunded in Shopify?** The inspection asks you to confirm that Shopify didn't restock the items before it adds them.
- **A late update can't overwrite a newer status.** Merging a duplicate order frees its stock.
- **Permissions:** dashboard money needs finance access; only signed-in people manage accounts; AI agents see masked phones, names and addresses.
- **Screens that fail to load say so** instead of looking empty.
- **Checked:** lint, typecheck, all unit and DB tests, web build, migrations on a filled copy of the live schema, and a browser run in both languages, desktop and phone, with six roles and a stand-in for Bosta. **Not checked:** the live app, real Bosta answers, real Shopify.

---

## COD: part of the cash no longer counts as all of it (v2.1)

API, contract, console and **one migration** (`20261229000100`; apply before the code, and after `20261228000200`/`000300`).

- **The bug:** any line of a courier statement that matched an order marked its cash on delivery as collected: 300 of 500, a line with only a fee, or a reversal. The order then left the Money page, dashboard and morning report as if settled.
- **Now** each COD payment keeps how much cash the statements report (`payments.collected_minor`), added up again from the saved lines on every import. The database decides the status from it: not collected, **partly collected** (new), or collected in full. Nothing can mark a payment collected without enough reported cash, and a reversal reopens it.
- **Collected does not mean transferred to you.** SATURN does not record the courier's bank transfers. The COD page now says "Reported collected", "Outstanding" and "Expected from courier"; `GET /v1/reconciliation/daily` answers `remittedMinor: null` (it used to repeat the collected figure) and counts the business currency only.
- **Imports are stricter.** A file with an amount, fee or currency that can't be read is refused with its row numbers (it used to save 0, or 15 for "15,000"). `net` is no longer read as the amount collected. A line that fits several orders is listed as unmatched. Cash in another currency is saved but not counted. The same file twice at the same moment is saved once.
- **Files with semicolons** are read by their own delimiter only (commas used to shift the cells). A row that ends too early is refused, `جنيه`, `ج.م` and `LE` in a currency column mean EGP, a fee of an unknown type is kept as "other", and rows with money but no tracking number are counted and shown.
- **Cash that may count twice asks first.** When a file repeats earlier lines, has cash for an order that already has some (in another file or an earlier line of the same one), or has a fee an earlier file already has for the order, nothing is saved until a person chooses: skip those lines, or count them as new. Orders are compared, not the spelling of the tracking number. The choice is final for a file that also had other lines; a file skipped whole is not saved, so it can still be counted later. A corrected amount can't be entered yet: skipping keeps the first figure, and the audit log lists the skipped amounts and fees.
- **The amount due follows the order.** If the total of a collected order goes up, the difference is outstanding again. A lower total (a refund) changes nothing while it is collected.
- **Refused orders are not owed.** A closed order that was refused at the door no longer shows as cash the courier holds.
- **Every figure counts the part collected:** KPIs, reports, playbook, delivery analytics, Analytics, Money, dashboard, morning report, `courier-owes`. A new Bosta delivery asks for the outstanding amount only. The order page shows the state, the amount collected and what is left.
- **API keys:** importing a statement needs `finance:write` (it was `reports:read`, a read permission). A key that imports statements must be given it.
- **Courier scorecard:** cost per shipment used the customer's cash; it now uses the courier's fees.
- **Not checked:** a real Bosta statement (see `NEEDS_FROM_YOU.md`), and the live database.

---

## Fixes from the full browser test on the fake store (v2.1)

API, console and **one migration** (`20261228000400`; apply before the code). Found by operating the whole system in the browser on 2026-12-28.

- **Warehouse staff, warehouse supervisors and production managers could not open orders.** The Orders and To ship lists were empty and opening an order failed, because those roles may not read customers. They now see the orders, without the customer's name, phone or address.
- **Cancelling an order could leave its stock reserved** when the person cancelling had no assigned location. A narrow database function now releases that one order's stock and records it.
- **Shelving received goods with another location's shelf code** moved stock into that other location. The shelf must now be in the location that received the goods.
- **The same items could be returned twice**, and a return could name another order's item. Both are refused, also when two people save at once.
- **Reservations made by hand now expire** on time, as the screen promised (checked every minute). Order reservations are left alone.
- **Confirmations** no longer lists orders that are already confirmed, allocated or cancelled.
- **Marking a lead lost** works with the reason already shown, and the reasons are translated. Releasing a reservation no longer says its quantity is 0.
- **Returns** shows the order number and translated reasons and statuses, and fits a phone. Buttons for adding leads, tickets, quotations and locations, and for editing an order, are hidden from people who can't use them.
- **Checked:** lint; typecheck; unit and DB tests on a throwaway database. **Not checked:** these fixes in a browser or on the live app.

---

## Fixes from the live store check: stock, leads, amount to collect (v2.1)

API, console and **three migrations** (`20261228000100` to `20261228000300`; apply before the code). Found by reading the real store and testing the fake one on 2026-12-28.

- **Stock could be removed below zero.** Removing 100,000 from a stock of 8 was accepted and sent to Shopify. A person's or API key's adjustment that leaves less than zero is now refused (409 `negative-stock`) on both `/v1/inventory/adjustments` and `/v1/inventory/movements`, and nothing is saved or queued for Shopify. Two removals at the same moment can't both take the last units. A count may still leave less than what is reserved. Unchanged: the business setting that allows negative stock, shipping, returns, receiving, factory, transfers, and the sync copying Shopify's own number.
- **Sales, support and managers could not add leads.** Saving a lead also saved whose turn is next, in a settings table they may not write. A narrow database function now moves only the turn. Leads added at the same moment are shared out evenly. A lead can only be given to an active member of the same business.
- **The amount to collect ignored the discount and shipping.** A payment was saved as the sum of the items. It is now the order's total and follows it when the total changes; collected payments are never touched. The top of the order page shows that total too. The third migration corrects the amounts already saved.
- **Editing the items of a discounted order** saved the subtotal before the discount, so the order page showed the items too high. It is saved after the discount now, as Shopify's is.
- **Adding an account** no longer starts on "Manager": the role must be chosen (Platform and Team pages). A person with a skipped choice used to become a manager.
- **Checked:** lint; typecheck; every unit and DB test on a throwaway database; the new tests fail on the old code. **Not checked:** against a real Shopify store.

---

## Fix: saving a product can no longer delete Shopify variants or lose an edit

API, contract and console; no migration. SATURN read only the first 100 variants of a product and sent them with `productSet`, which deletes everything it isn't given.

- **Every variant is read**, following Shopify's pages to the end. A list that can't be read completely changes nothing on either side and is tried again.
- **A save names what it changes** (`shopify/product-save.ts`). For a product Shopify already has, only variants, fields and images that differ are sent, by id, in groups of 250. A variant added in Shopify a moment earlier can't be deleted by being left out, and products with more than 250 variants can be saved. Only what a person deletes in SATURN is deleted.
- **Kept as they are in Shopify:** formatted descriptions (unless the words changed), videos, 3D models, images after the 50th, and the "unlisted" status.
- **Edits are on record before the save**, so a server that stops midway loses nothing. An edit counts as sent only when Shopify confirms every part; otherwise it waits with Shopify's reason. A newer save is never closed with an older one.
- **One send at a time per business across all servers** (a database lock), so an older save can't land last.
- **A new product is created once**, even if Shopify's answer is lost: it gets a fixed address, the title plus 8 characters.
- **Product page:** says why a change has not reached Shopify, with "Send again". New route: `GET /v1/integrations/shopify/products/:id/pending-edit`.
- **Limits:** a large save goes in several calls, so shoppers may briefly see part of it. Adding or renaming an option itself (not a value) still replaces the variant list in one call, for up to 250 variants. A repeated send whose answer was lost can add a new image twice. A title changed in Shopify while a SATURN edit of the same product waits is still overwritten.
- **Checked:** unit and database tests with a fake Shopify on throwaway databases; every new query and mutation validated against Admin API 2026-01. **Not checked:** any real Shopify store.

---

## v2.0: fixes from the full production test

API, contract and console; no migration. Found by testing every role (10 accounts), every screen and full create/edit/delete on the connected test store with Playwright.

- **Integration Health failed for the owner** ("Your role or location assignment does not allow this"): one query named `auth.uid()`, which the live database doesn't let the app use. It now uses `app_session_user()`; a new test (`no-auth-schema-in-sql.test.ts`) fails if app SQL names the `auth` schema again.
- **Stock moved into a Shopify location that didn't stock the item never reached Shopify** ("The specified inventory item is not stocked at the location"). The change is now sent again after `inventoryActivate` lets that location stock the item (`pending-writes.ts`, checked against Admin API 2026-01). Still a person's edit through the waiting list.
- **Purchasing:** a supplier with no name, PO lines with quantity 0 or a negative cost, and receiving on a draft, awaiting-approval, received, closed or cancelled PO were accepted; all are refused now. A receive must name a line of that PO and a quantity of at least 1. A new PO records who created it.
- **Who sees what:** live screen updates now reach every signed-in member (they say only which area changed, e.g. "orders", never the records), so factory operators' screens refresh too. The governorate and district lists are open to every member (Locations failed for production roles). Analytics shows only the cards and charts the role may read (finance saw "Could not load"). The contract marks these routes `member`; `/v1/meta/enums` now names the scope the server checks (`inventory:read`).
- **Orders:** a cancelled order can't get a delivery attached (API 409, form hidden). The status buttons no longer vanish for a few seconds after editing the address or items.
- **Locations:** a location that mirrors Shopify (`SHOPIFY-…`) can't be deleted in SATURN (API 409, button hidden); remove it in Shopify.
- **Customers:** a wrong phone number now says "Enter an Egyptian mobile number, like 01012345678" (it used to say only "Could not add the customer"); other server reasons are shown as sent.
- **Small things:** new-order product search explains that draft and archived products can't be ordered; the stock adjustment form starts fresh after a save; the Shopify sync summary says "sent during this sync"; Client ID/secret labels in Arabic; on phones, the dashboard's "record this month's costs" button and long Shopify scope names no longer run off the screen.
- **Checked:** lint; typecheck; unit tests (1,281); every DB test on a fresh local database passes except the two that need the local secrets key (they fail the same without these changes); `purchasing-receive` was updated because it received goods on a PO still awaiting approval. New tests: supplier/PO/receive input, Shopify activate-then-retry, cancelled order delivery, Shopify location delete, draft PO receive, customer phone check. Production build.
- **Not checked:** the console changes on the live site before this deploy; real Bosta shipping (no Bosta account is linked).

---

## Fix: "Turn on instant updates" said the Shopify Admin API is not configured (not yet deployed)

- On the platform store page, turning instant updates on (or just viewing their state) failed with "The Shopify Admin API is not configured for this store." The super admin is signed in but is not a member of the store, so the database (RLS) hid the store's Shopify credentials from that request. Saving or removing the link already read them in the server context; instant updates now do the same (`platform-admin/service.ts`).
- **Checked:** a new DB test turns instant updates on as the signed-in super admin against a fake Shopify; it fails on the old code and passes now. Typecheck, lint and unit tests pass. **Not checked:** against the live store (needs a deploy; then press the button once).

---

## Demo screenshots: phone numbers removed, demo data made obviously fake, screenshot check (not yet deployed)

Repo hygiene; no app code, database or production change.

- 15 screenshots in `docs/uiux/screenshots` showed demo customers with phone numbers in real formats. The data was made up by a local seed script (no number exists in the live data, checked read-only), but it looked real in a public repo. They are removed; the 10 without customer details stay. Earlier copies remain in Git history (not rewritten).
- Demo numbers are now `010 0000 NNNN` (`scripts/demo-data/phones.mjs`), used by `scripts/perf/load.mjs` and `scripts/seed-ux.mjs` (the demo seed, now kept in the repo). The seed accepts only a plain `http://localhost`/`127.0.0.1` API, refuses redirects, and stops before writing when the organization already has orders or products (a local API can point at any database).
- The pre-commit hook refuses staged images that show any other Egyptian mobile number (`scripts/screenshot-pii`). It checks the exact content in the Git index (not the file on disk), finds images by name or by their first bytes, copies them under plain names (odd file names are safe), reads text on the machine (Apple Vision, else `tesseract`) and masks numbers in its message. It fails closed: an unreadable or corrupt image, a reader error or no reader at all blocks the commit. `SCREENSHOT_PII_REVIEWED=1` lets images through after checking by eye, and says so.
- **Limits:** names, emails and addresses without a phone number are not detected; `git commit --no-verify`, uploads on the GitHub website and CI skip the hook; `tesseract` reads English digits only.
- **Checked:** the check on all 53 distinct images in the public history: flags exactly the 7 screenshots with phone numbers, passes the other 46, none unreadable. In a scratch repo: staged image changed or deleted on disk, corrupt and truncated images, tab and new line in a name, a screenshot renamed `.bin` all blocked; a clean screenshot passes; the override and a missing reader behave as described. 25 unit tests (detection, fail-closed decision, staged copies).

## Integration Health Center (not yet deployed)

API, contract and console; no migration, no change to how syncs run. Rules: `docs/architecture/integration-health-center.md`.

- New page `/integrations/health` with four tabs (Overview, Sync activity, Issues, Data freshness) and one page per integration (`/integrations/health/shopify`, `/bosta`). Six headline figures, one card per integration with **connection** and **sync** shown as two separate facts, the active sync by its database lock, open issues with the one action that fits, freshness per area (orders, products, stock, customers, costs, deliveries), sync history with server-side filters and paging, a run drawer with every step, and trends (runs per day by result, success rate, full-sync durations, failures by step).
- New read-only routes: `GET /v1/integrations/health/overview`, `/runs`, `/runs/:id`, `/metrics` (`orders:read`), each with a response schema in `packages/contracts/src/integration-health.ts`; the console's types come from the same schemas.
- Honest numbers: counts the person's role may not see (webhooks, dead letters) are "Hidden", never 0, and such an integration is Unknown, not Healthy. Freshness counts from the start of the last successful refresh, so a recent failed attempt does not look fresh. Shopify's sync state comes from the last full sync, so a quick store-change run cannot hide a failing products step.
- Retrying a failed edit or a given-up webhook now asks for confirmation first.
- Production-readiness review: webhook counts now need the caller's own `settings:write` too (an API key with only `orders:read` used to see them, since keys run without a user for row security); the dead-letter count is no longer reported (nothing writes to that queue, so 0 proved nothing); each area says whether its last success came from a sync run or Bosta's background refresh; steps the last full sync skipped (order status for a store that does not accept changes) are named, not hidden; repeated failures of edits, order status and order history raise an issue too; "Last full result" was the newest run of any kind and is now "Last finished sync" with its trigger; the Bosta card shows its deliveries in its own box (no empty space beside Shopify); hint lines no longer cut off. In the console the page stays behind the existing Integrations guard (`settings:write`).
- **Checked:** lint; typecheck; unit tests (1,246); console tests (403); every DB test on a fresh local database, 1,688 passed, 0 failed; production build. Visual check with Playwright against a local demo database: English and Arabic, desktop (1440) and phone (390), loading, error and empty-filter states, run drawer, both detail pages; fixed "2 h 0 min", plural wording, filters stacking, long failed-step lists. Final pass also: manager and API-key views, Hidden state, metrics error, long errors, no page overflow at 390 px in either language. New: `tests/integration-health-center-rules.test.ts` (22), `tests/integration-health-center.integration.test.ts` (9, tenant isolation, real locks), `tests/integration-health-center-routes.test.ts` (3, permissions on the server), `pages/integrations/health/health-center.test.tsx` (8).
- **Not checked:** the live database (no tests are run there). The page has not been seen with live data yet.

## Sync status: active run by its lock, last result and last interruption kept apart (not yet deployed)

API, contract and top bar; no migration, no change to how syncs run.

- `GET /v1/sync/status` now returns three separate facts: `activeRun` (a sync going on now, on any server, by its Postgres sync lock read from `pg_locks`, with elapsed time; no 30-minute limit), `lastCompletedRun` (newest success / partial / failed, real status kept) and `lastInterruption` (only when newer than the last result; pre-release "failed: Interrupted…" rows count as interruptions). One SQL statement reads the lock and the rows. `running`/`last` stay for consoles opened before the release. Response schema in `packages/contracts/src/sync.ts`, wired into `openapi.ts`.
- Top bar: "Running for 42 min" (past an hour "Running for 1 h 35 min"), "Last sync was interrupted", "Synced 5 min ago", "Partly synced …", "Sync failed …", in Arabic and English; the panel adds one line after an interruption. Same refresh as before (4 s while a sync runs, 60 s otherwise).
- Panel, from the visual check (Playwright, both languages, desktop and phone): while a sync runs or after an interruption, the step list is labelled "Results of the last completed sync, 1 hour ago" (it is that sync's, not the current one); English step summaries keep their numbers and full stops in place inside the Arabic panel (`dir="auto"`); on phones the panel is a full-width sheet under the top bar (it ran off the screen's edge before), scrolling when long.
- One type for the response: the console's sync types are now taken from `packages/contracts` (`@saturn/contracts/sync`, type-only, nothing added to the bundle), and the API's response builder is declared to return the same type, so a field changed on one side fails the typecheck on the other.
- **Checked:** lint; typecheck; unit tests (1,221); console tests (395); every DB test on a fresh local database, 1,654 passed, 0 failed; production build; `pnpm install --frozen-lockfile`. New: `tests/sync-status.integration.test.ts` (11, real locks from separate connections), `src/layout/sync-headline.test.ts` (8).

## Interrupted syncs closed within 5 minutes, by the sync lock

Migration `20261222000200_sync_runs_interrupted.sql` (adds status `interrupted`); must be applied live before this code deploys.

- A sync cut off by a deploy or crash used to stay "running" until a later run, or a 30-minute sweep, closed it. That sweep went only by age, so it could also close a long sync that was still going.
- Now, on start and every 5-minute tick, each server closes a "running" run as **interrupted** (reason, finish time, duration) only when no session holds that business's sync lock. It reads the running rows first, then checks `pg_locks` without taking the lock, then closes only those rows if still running. A sync starting or finishing at the same moment is never closed or blocked; several servers and repeats are harmless. Only `sync_runs` is touched.
- The sync status in the top bar shows the last real outcome, not an interrupted run. The age-based sweep is gone.
- **Checked:** lint; typecheck; unit tests (1,213); console tests (387); every DB test on a fresh local database, 1,635 passed, 0 failed, in parallel and one file at a time; production build. New: `tests/sync-stale-runs.integration.test.ts` (11, real advisory locks), 2 scheduler tests.

## Sync cadence back to hourly; customers step no longer rewrites customers

API only; no migration, no UI change. Measured on the live store first (plan `2026-12-19-webhook-incremental-sync.md` §7).

- **Bosta history finished:** Bosta answers every page with the same newest deliveries (it ignores the page number SATURN sends), so "older deliveries" never ended: the page counter had reached 117,047 and every sync spent ~2 minutes re-reading the same 50. The sync now stops when a page brings no delivery it has not already read, and marks the history done.
- **History no longer starts full syncs:** while order or delivery history is still being read, the scheduler continues with only the two history steps (after people's edits), not a full Shopify sync. The full sync stays once an hour, and a history run does not count as one.
- **Customers step:** a customer whose Shopify phone or email belongs to another SATURN customer was rewritten on every sync (~550 every few minutes, ~230 s a run). Now nothing is written when nothing would change, and the link row is written only when it changes. Two Shopify customers sharing a phone or email no longer take the link from each other each sync: it stays, and moves only when the Shopify customer it points to is gone. The step's summary counts them ("share a phone or email").
- **Checked:** lint; typecheck; unit tests (1,211); console tests (387); every DB test on a fresh local database, 1,622 passed, 0 failed, in parallel and one file at a time; production build. New: `tests/sync-cadence.test.ts`, `tests/shopify-customer-sync.integration.test.ts`, a Bosta repeated-page DB test, a history-run engine test.

## All tests green; store-change handling tested on its own

API and tests only; no migration, no UI change.

- **Store-change webhook handling** moved out of `wiring.ts` into `integrations/shopify/store-change-handler.ts`, unchanged in behaviour, with 8 unit tests: targeted steps per topic, full sync for unknown topics, product deletes archived under the sync lock, retry while a sync runs, Shopify errors retried by the inbox, nothing done after an uninstall, other businesses unaffected.
- **Product deletes against Postgres** (5 new tests): archived (never deleted, link kept) only when Shopify no longer has the product, only in the business the webhook belongs to (the same Shopify id in two businesses), a resend changes nothing, a product Shopify still has is left alone, nothing is read after an uninstall.
- **Two out-of-date tests corrected:** a second order with the same channel + external id is now refused by the database (since `20261209000100`), not flagged; a ticket must name a customer that exists.
- **Test isolation:** two pairs of DB test files used the same test business ids and wiped each other's data when CI ran them in parallel; each now has its own.
- **Checked:** lint; typecheck; unit tests (1,201); console tests (387); every DB test on a fresh local database: 1,607 passed, 0 failed, both one file at a time and twice in parallel as CI runs them; production build.

## Fix: Shopify order updates stopped syncing (live since 15:00, 19 Dec)

API only, one line; no migration.

- **What broke:** when Shopify cancels an order SATURN already dispatched, the order sync opens an exception ("cancelled in Shopify after dispatch") for a person. That insert left out the required due time, so it failed, and the failure stopped the whole orders step. From 15:00 on 19 Dec every sync (44 runs) skipped order updates from Shopify. New orders from the webhook, products, stock and customers kept syncing.
- **Fix:** the exception gets the standard 24-hour due time, like every other exception. The order itself is left as it is, for a person to decide.
- **Checked:** a new DB test reproduces the exact live error on the old code and passes with the fix; lint, typecheck, unit tests, all DB tests on a fresh local database (same 2 failures as on `main`, unrelated).
- **Found while** checking the live syncs after the app-uninstall deploy.

## Shopify app uninstall stops sync safely; reinstall brings it back

API, one additive migration (`20261222000100_shopify_app_lifecycle.sql`: two
columns on `shopify_connections`, lifecycle columns added to the link guard
trigger), a status line on the Integrations and platform store screens.
Nothing is sent to the store's data; webhook subscriptions only.

- **When the store owner removes SATURN's app**, Shopify's `app/uninstalled` webhook (new address `/v1/webhooks/shopify/<business>/app`) switches the store link off and drops the access tokens Shopify revoked, in one transaction before SATURN answers. Syncs, the schedule and store webhooks stop for that business at once; waiting sync requests are dropped. Products, orders, customers, stock, history and settings are never touched.
- **People's edits** still waiting to go to Shopify are marked failed ("not sent: app removed"), so they are not sent by surprise later. They still protect the local value from the pull, and can be sent again from the Health screen.
- **Duplicates and late deliveries** change nothing: a resend gets 200, and a delivery triggered before the store was re-linked cannot switch off the new install. Two deliveries at the same moment: one acts.
- **Reinstall:** the super admin saves the store link again. Shopify checks the credentials first, then the link is active, both webhooks are registered again, and the next sync lists every product once (to archive products deleted meanwhile). Records match by Shopify id, so nothing is duplicated.
- **Screens:** "App removed from Shopify" on Integrations (members) and on the platform store page (super admin), in English and Arabic.
- **Checked:** lint; typecheck; full repo tests (unit 1,193+); every DB test against a fresh local database (1,591 passed). The 2 failures (order duplicate detection, tickets automation) fail the same way on `main`. One out-of-date Shopify test was corrected (app links need no webhook secret since `52bcb229a2`). GraphQL for the new subscription validated against Admin API 2026-01. Production build.
- **Not checked:** a real uninstall and reinstall on a Shopify store (je-x-store is live); the super admin must save the je-x-store link once so Shopify starts sending `app/uninstalled`.

## Store-change webhooks run only the steps they need

API only; no migration, no UI change, nothing sent to the store.

- **Targeted syncs:** with instant updates on, a Shopify change webhook no longer runs the whole sync. A stock change runs only the stock step; an order change only the orders step; a product change the products step (a new product also its costs and stock); a customer change the customers step. People's queued edits always go first, as before. An unknown topic still runs everything.
- **Folding:** webhooks that arrive within the 20-second wait become one run covering all their steps. If a person's change or a manual sync is in the same window, the run is a full one.
- **The hourly full sync is not delayed by targeted runs:** the schedule counts only full runs (they record every step; targeted runs record only the steps they did).
- **Measured, not claimed:** every sync now counts its Shopify Admin calls, in the server log ("sync finished") and the run's audit entry (`sync.*`, `after.shopifyCalls` and `after.areas`). The before/after comparison needs live runs: a full run's count is what every webhook cost before.
- **Checked:** lint, typecheck, full repo tests (1,175; new tests for the topic → steps rule, folding, follow-up runs, a targeted run doing only its steps, the full-run rule, and the call counter). The new counting wrapper still goes through the Shopify write guard (it calls the guarded global fetch each time).
- **Not checked:** DB integration tests, real webhooks from the store, live call counts.

## Products deleted in Shopify are archived within seconds

API only; no migration, no UI change, nothing sent to the store.

- **Product deletes:** when instant updates are on, Shopify's `products/delete` webhook now archives that product in SATURN within seconds, instead of waiting for the daily full product listing (up to 24 hours). SATURN first asks Shopify for the product and archives it only if Shopify no longer returns it, so a late or repeated delivery cannot archive a product that exists. It is archived, never deleted: orders and stock keep pointing at it. It runs under the same per-business lock as the sync and is retried if a sync is running. Other change webhooks still ask for a sync soon, as before.
- **Order webhook setup** uses Shopify's `uri` field instead of `callbackUrl` / `endpoint`, deprecated in API 2026-01.
- **Checked:** lint, typecheck, full repo tests (1,165, with new tests for the delete rule and the new field); the three GraphQL operations validated against Admin API 2026-01 with Shopify's validator (no warnings).
- **Not checked:** DB integration tests, a real delete webhook from the store, the live site. Customer deletes are deliberately not handled: SATURN keeps the customer (orders point at them), and unlinking would make a writable store re-create them in Shopify.

## Dropdowns look the same everywhere

Front end only (one stylesheet); no API, data, permission or routing change.

- **Every dropdown in the console** (the shared one and about 35 written on single screens) now has one look: the same border (clearly visible on near-black), 6px corners, room for the text, one chevron on the end side (left in Arabic), a hover state and a soft focus ring. Before, they mixed 4 heights, 3 corner sizes, faint borders, cramped padding and the browser's own arrow.
- **The open list is themed** in Chrome and Edge: a rounded panel in the app's colours that fades in, roomy rows, hover highlight, and the chosen option in green with a tick. Safari and Firefox still show their own list (in the dark or light scheme).
- **Checked:** lint, typecheck, full repo tests; Playwright on the local demo: the open list on Orders (Arabic, dark) and Products (Arabic, light); a measured check on 15 screens with dropdowns found no cut-off text.
- **Not checked:** Safari, Firefox, real phones (phones keep their own picker), the live site.

## More colour and motion: accent hues, coloured tiles, click ripples

Front end only; no API, data, permission or routing change.

- **Six accent hues** join the palette: green, blue, violet, teal, amber, rose, each with a text shade and a tint for both themes (design-system tokens `accent.*`, Tailwind `hue-*`). Every new pair passes WCAG AA.
- **KPI tiles on every screen** take a hue each, in turn along the row: a coloured bar along the top that grows in, a coloured dot by the label, a tinted icon, the sparkline in that colour, and a soft glow that follows the pointer. A warning tile is always amber and a problem tile rose, so colour still means something there. Figures fade up when they change; tiles arrive one after another.
- **Selected controls are coloured:** period pickers and toggles use a blue tint; tab bars have a green-teal-blue underline that slides; each order stage tab has its own colour (needs action amber, preparing blue, shipping violet, delivered green, cancelled teal, returned rose), and the status chips under it follow.
- **Motion:** every button, icon button, tab and toggle shows a ripple from where it was clicked and presses in slightly; primary buttons glow on hover; table rows show a green rail on the start side when hovered. Under "reduce motion" all of this stays off.
- **Checked:** lint, typecheck, full repo tests (1,162, with new ripple tests and 18 new contrast pairs); Playwright on the local demo: Orders in Arabic, Dashboard in dark and light, ripple created on click, computed colours of the selected stage tab and chip.
- **Not checked:** the live site, real phones, screen readers, every screen one by one (the change is in shared components, so it reaches them all).

## Calmer tables, View menu, no empty space in grids

Front end, plus one read-only API addition: the exceptions list now also
returns each order's number. No database, permission or routing change.

- **Exceptions show order numbers** (`#1159`) instead of the order's internal id, on the dashboard and the Exceptions page.
- **Buttons** are sentence case (no more uppercase, widely spaced labels) and no longer grow on hover. This replaces the uppercase labels from v1.9.
- **Number columns line up:** totals, revenue, stock and counts on Orders and Products are end-aligned with even-width digits. Payment on Orders is plain text instead of a badge.
- **View menu** on Orders and Products: choose which columns show and switch compact rows. Kept per table on this device; the order number or product name always shows.
- **Dashboard:** orders by stage is one linked row per stage; open exceptions sit beside the latest orders; shortcuts are a full-width row; every card in a row ends on the same line.
- **No empty space in grids:** Money (profit card and courier cards), Analytics (sales by category, reports banner) and Warehouse (pick batch and courier handover in one column, pack by scan in the other) fill their rows.
- **Products without a photo** show the name's initials instead of a dash.
- **Tablets and small laptops (768–1279px):** the sidebar starts icon-only (the toggle still opens it); Orders shows cards below 1024px. Stat figures are one size smaller on phones so money amounts fit.
- **Checked:**
  - lint, typecheck and the full repo tests pass (1,123, including new tests for the column choices);
  - Playwright on the local demo (90 orders, 10 products): every screen above at 1440px, plus the dashboard and Orders at 390px and 768px, in English and Arabic RTL;
  - a measured check on 19 main screens at 1440px finds no card shorter than its neighbour and no blank tail;
  - no sideways scrolling at 390px.
- **Not checked:** the live site, real phones, screen readers, and the other ~50 screens for grid gaps.

## v1.9: near-black look, dark by default (pill buttons, #1ED760 accent)

Front end only; no API, data, permission or routing change.

- **Dark is the default.** Near-black canvas #121212, panels #181818, controls and search #1F1F1F, white and silver (#B3B3B3) text. Light stays in the profile menu (Theme → Light) and is restyled to match. Anyone who already picked Light or Device keeps their choice.
- **One accent:** green #1ED760 with near-black text for main actions, active items and focus (light theme: #117535 with white text). Green is no longer used for selected-row backgrounds or decoration. AI, analytics and premium marks are neutral.
- **Status colours kept:** errors #F3727F, warnings #FFA42B, information #539DF5, success green, plus six chart colours re-chosen to stay apart for colour-blind people.
- **Shape and type:** pill buttons with bold labels (uppercase and widely spaced in English; Arabic unchanged, since spacing breaks joined letters), pill search fields, 8px card corners, heavier shadows, weights 400/600/700, active sidebar item bold white. Input borders are now #7C7C7C so fields stay visible on near-black.
- **Font:** Inter and IBM Plex Sans Arabic stay. The reference design's font is proprietary.
- **Checked:**
  - all 156 colour pairs pass WCAG AA in both themes;
  - all 8 chart colour-blindness rows pass;
  - lint, typecheck and the full repo tests pass (1,120);
  - Playwright 61/61 on the local demo: dark default, exact colours, pill shape, uppercase English labels, light switch, no-flash reload, focus rings, Explorer, and rendered text contrast on 11 screens in both themes plus Arabic RTL workflows;
  - screenshots of all screens in dark (desktop English, phone Arabic) and light, with no console errors and no sideways scrolling.
- **Not checked:** real phones, screen readers, the live site.

## Colour system and dark theme (live since `9dec47311e`)

Front end only; no API, data, permission or routing change.

- **One colour language:** 12 colour families × 10 shades (Primary Green, Premium Gold, Botanical Teal, Sky Blue, Indigo, Violet, Rose, Red, Amber, Success Green, Warm Neutral, Deep Neutral), named by purpose. Screens use what a colour is *for* (action, surface, text, border, status, AI, analytics, premium, chart), so every screen follows the same rules.
- **Dark theme:** profile menu → Theme → Light / Dark / Device. Designed separately, not inverted: soft charcoal panels, lifted brand green, calmer text. Remembered on the device; no white flash on load.
- **Colour Explorer** (Administration → Colour system): every shade with its code (click to copy), contrast checks, how each token maps in both themes, real components side by side in light and dark, and the accessibility results.
- **Accessibility:** every real text and control colour pair passes WCAG 2.2 AA in both themes (156 of 156); chart colours stay apart for colour-blind people (checked for three types). Two shades were adjusted to get there (documented). Falling metrics now use rose instead of the error red; AI and automation screens are marked in violet.
- **Guarded by tests:** the CSS is generated from one TypeScript source (`pnpm --filter @saturn/web tokens`); tests fail if a colour pair drops below AA, a chart colour gets too close to another, or the generated files drift.

Docs: `docs/design/COLOR_USAGE_GUIDE.md`, `COLOR_TOKEN_REFERENCE.md`, `COLOR_ACCESSIBILITY_AUDIT.md`.

---

## Unreleased: new look, "Graphite & Jade" (branch `feature/ui-art-direction`)

Front end only. No migration, no API or permission change. Design system in `docs/design/SATURN_DESIGN_SYSTEM.md`; the three directions considered in `SATURN_VISUAL_DIRECTIONS.md`.

- **New colours:** graphite sidebar, warm stone background, a deeper jade for actions and money, amber only for the Saturn ring and attention. Every text colour checked for WCAG AA contrast; errors and success are easier to tell apart from the brand green. The logo is re-tinted to match.
- **Dashboard rebuilt on a 12-column grid.** The focal point is revenue for the period as one large figure with this period and the previous one drawn over each other (hover any day for both values and the change; click a day to open that day's orders). Beside it, what needs you. Then the orders pipeline, top products, the latest orders and shortcuts.
- **Figures:** KPI rows are one divided strip with the comparison period written out, a change pill and a soft trend line; numbers count up once when they load.
- **Money & profit** opens with real profit and a waterfall: cash collected, minus courier fees, product cost and business costs.
- **Lists** (Orders, Products): filters and table are one panel; status filters are a sliding switch; table headers stay visible while scrolling.
- **Motion:** panels rise in order on load, the sidebar marker, tab underline and switches slide, menus and tooltips fade in, buttons press. All of it stops when the device asks for reduced motion.
- **Sidebar:** collapsed icons show their names on hover; **top bar** shows where you are.

Checked: lint, typecheck, web tests (166 passed); screenshots of 20 screens at 1920, 1440, 1280, 768 and 390 px in English and Arabic against the local demo database. Not checked: the live store's data, real phones, screen readers.

---

## Unreleased: calmer, clearer console (branch `feature/ui-redesign`)

Front end only. No migration, no API or permission change. Design notes in `docs/design/`.

- **New look everywhere:** Inter and IBM Plex Sans Arabic fonts, calmer colours, hairline borders instead of shadows, green links, no striped rows. Animations stop when the device asks for reduced motion.
- **Sidebar** is darker and regrouped from 12 to 10 sections (reports in one place; recipes and agents under Administration).
- **Top bar:** one search box (⌘K; typing an order number or phone searches orders first), sync status as a small chip with its panel (the floating sync button that covered content is gone), and density moved into the account menu.
- **Dashboard:** starts with "Needs your attention": late orders, orders to confirm, on hold, failed deliveries, tickets, COD, low stock and sync problems, each linking to the filtered list. Then sales with one 7/30/90-day switch (weekly bars for 90 days), orders by stage, and a compact store-setup line.
- **Orders:** stage tabs with counts, one filter row; on phones each order is a card (number, status, customer, total, place, time).
- **Products:** drafts with no stock are grey, not red; long names are cut with the full name on hover and on the product page.
- **Order page:** a cancelled order no longer shows "Some data couldn't be loaded" (it simply has no profit); "Open a ticket" is a proper button.
- **Money & profit:** real profit is the first figure, with a note when product costs are missing. A zero no longer shows as "-$0.00".
- **Integrations:** store, last test and the two actions come first; client ID, secrets and scopes are behind "Connection details". Nobody but the super admin can change the link (unchanged).
- **Stock availability** fits tablets (search row wraps, item names no longer squeezed).
- **Analytics** has a page title. Arabic digits are used for percentages and day counts.

Checked: `pnpm lint`, `pnpm typecheck`, `pnpm test` (941 passed, DB tests skipped) and the web tests (166 passed); screenshots of 20 screens at 1920, 1440, 1280, 768 and 390 px in English and Arabic against a local demo database, with no sideways scrolling at any width and no console errors except the browser's own log line for a cancelled order's expected "no profit" answer. Not checked: the live store's data volume, real devices (only a desktop browser at those widths), screen readers.

---

## Unreleased: big lists load page by page, safer customer and Bosta sync (branch `feature/roadmap-r2`)

No migration needed.

### Screens no longer download whole lists
- **Stock movements** now show the newest first, 100 at a time, with "Load older movements". Before, the screen read the ledger oldest first and stopped at 5,000 rows, so once the store passed 5,000 movements **the newest ones were never shown** (fixed).
- **Stock availability** is summed on the server: 100 items at a time, lowest stock first, with a search box (SKU or name). Before, every balance row was downloaded and added up in the browser.
- **Products**: sorting (newest, name, units sold, orders, revenue), filters and paging are done on the server, 100 at a time with "Show more products". Status counts and the brand, category and tag choices come from a small summary. Sorting by sales needs permission to read orders (checked on the server too).
- **Analytics** and the **dashboard** read counts (catalog summary, on-hold count from the orders summary) instead of every product or every on-hold order.
- **New order** and **Putaway** choose a product by typing part of its name, SKU or barcode (8 matches from the server) instead of a drop-down with the whole catalogue.
- **Audit log**: "Load older entries". The server could never say a next page existed (it fetched exactly one page); fixed.
- **Bosta matching panel**: the server matched each delivery with 2–3 queries; now 3 queries for the whole page. Bosta's list is kept 5 minutes and refreshed with a button, instead of calling Bosta's API again on every order change.

### Sync
- **Customers on a read-only store**: a SATURN edit of a customer is kept on every pull. Before, the second pull treated Shopify's older details as the newer change and overwrote the edit.
- Shopify "store changed" notices now go through the webhook inbox like new orders (stored once, topic only, no customer data kept).

### Measured (local Docker Postgres 16, seed of 100,000 orders, 200,000 order lines, 2,700 variants, 50,000 movements; median of 7 runs through the real query code)
| Screen query | Before | After |
| --- | --- | --- |
| Products list | whole catalogue: 14 requests, 117 ms of queries | one page: 10 ms (newest/name), 32 ms (by sales) |
| Movements | up to 50 requests, 323 ms, and missing the newest | one page: 4 ms |
| Stock availability | every balance row to the browser | one page: 5 ms |
| Catalog counts and filter choices | from the whole catalogue | 2 ms |
- A first version of the sales sorts took 400 ms; changed to one pass over the sales (32 ms) before release.

### Checked / not checked
- Checked: type check, lint, 990 API tests including DB tests on a throwaway local database (new: customer baseline 3, store-change inbox 1, Bosta page matching 1, audit cursor 1, movements order 2, stock overview 2, catalog sort and summary 3), 164 web tests. The same 3 DB tests that failed before still fail (duplicate detection, Shopify admin token, tickets automation).
- Not checked: the screens in a browser; numbers on Supabase or with RLS as a signed-in person (measured as the server role).
- Not done: passing the cancel signal to every query on every screen (done for the lists changed here).

---

## Unreleased: sync reliability, webhook inbox, Integration Health (branch `feature/data-architecture`)

Needs three migrations on the live database **before** this code is pushed:
`20261221000100_pending_writes_lifecycle.sql`, `20261221000200_integration_inbox.sql`,
`20261221000300_search_trigram_indexes.sql`. Design and audit in `docs/architecture/SATURN_*.md`.

### Shopify and Bosta sync are safer
- **Shopify's own data was sent back to Shopify (verified, fixed).** "Import orders", "Product sync", "Retry import" and "Sync Bosta" ran as the person who pressed them, so refreshed addresses, items and statuses were queued to Shopify as if the person had edited them. They now run as the server, like the scheduled sync. A test fails if this comes back.
- **Busy store:** when Shopify answers "too many requests" (throttled), SATURN waits as Shopify says and tries again (up to 5 times, never more than 10 s per wait) instead of failing the step.
- **Bosta:** the 10-minute timer and the main sync can no longer run Bosta for one business at the same time; an older or repeated update stays in the history but cannot move a shipment back; a delivered, returned or cancelled shipment is never reopened; a timeout while creating a parcel can no longer lead to a second parcel for the same order.
- **Edits waiting for Shopify are never lost silently:** each has a status (waiting, sent, skipped, failed), waits longer after each failure (about 1, 5, 15, 60 min) and can be retried; a new edit to the same thing brings a failed one back.
- One failing product no longer makes every sync re-read more of the catalogue; failed order imports are retried hourly (up to 10 times); stock changes still waiting to go out are not counted twice; older-order history now imports last, after statuses, stock and deliveries.

### Webhooks are stored before they are handled
- Shopify new-order and Bosta status webhooks are checked, stored once (a resend with the same id is ignored) and answered at once; a background worker handles them, retries failures (10 s up to 2 h apart) and gives up after 8 tries. Given-up ones show on the Health screen with a Retry button.

### Integration Health screen
- New page **Integrations → Integration health**: for Shopify and Bosta, whether the link works, last successful update, last notification, edits and notifications waiting or failed, failed imports, last sync and its failed steps; retry buttons for failed edits and given-up notifications (needs settings permission).

### Faster console
- A change now refreshes only the screens it can affect (an order change no longer reloads factory, people, automation or purchasing screens).
- The top bar asks the server for the open-exceptions count instead of downloading the whole list every minute.
- Search in orders, customers and products uses trigram indexes. Measured locally on 200,000 customers: 54 ms → 2.5 ms (found), 60 ms → 3.8 ms (not found).

### Checked / not checked
- Checked: type check (API + web), lint, 596 API unit tests, 166 web tests; DB tests on a throwaway local database (inbox 5, Bosta 17, pending writes 4, health 2); all migrations applied on a fresh local database.
- Three DB tests that already failed before this change still fail (duplicate detection, Shopify admin token, tickets automation).
- Not checked: the live store, live Bosta, Supabase itself; real Shopify throttling (tested against Shopify's documented responses only). The new screen was not opened in a browser in this session.

---

## Unreleased: prices, sessions, timeline and filters (branch `release/orders-filters-timeline`)

Needs two migrations on the live database **before** this code is pushed:
`20261220000100_variant_price_baseline.sql`, `20261220000200_order_event_sources.sql`.

### Prices stay the same as Shopify
- **Checked first:** all 1,608 linked variants have the same price and compare-at price in SATURN and Shopify today (read-only comparison, EGP). The other 907 Shopify variants are in archived/draft products with blank or repeated SKUs; the sync skips them by design.
- **The risk fixed.** When a SATURN edit of a product was waiting to be sent, Shopify's newer price was ignored, and sending the edit replaced every variant's price with SATURN's older one. Now each variant remembers the price both sides last agreed on: a price changed only in Shopify is taken before the edit is sent; a price a person changed in SATURN is sent. Prices are read as exact digits (no rounding through floats), and a variant with no price is never sent as 0.00 (it is reported instead).
- Bulk price and status changes are now queued for Shopify too.
- Checked: 12 unit tests (decimals, compare-at, several variants, blanks); 4 DB tests against a local database with a fake Shopify (one fails if the merge before sending is removed).
- Not checked: against the real store (no writes to the store were made).

### Sessions renew themselves
- The 8-hour cap was already gone (30 days without use, see below). Added: when the sign-in provider gives a refresh token (Supabase mode), the console renews the session by itself; many requests at once share one renewal; a network error never signs you out; a renewal is tried once, never in a loop. Signing out now really ends the session on the server (it was sent without the token before).
- Checked: 6 unit tests of the renewal, 7 browser-side tests, route test.
- Not checked: against a real Supabase project (production uses SATURN's own sessions, which don't need it).

### Timeline: who did what, and when it really happened
- Each event now records where it came from (a person, an API key, Shopify, the courier, the customer, an automation, SATURN). The timeline says "Placed in Shopify" or "Order created" (not "Confirmed"), names the person, and shows steps the courier's report only passed through under the real step instead of as actions; the progress bar doesn't tick them.
- A status that is already the order's status writes no new event (retried webhooks, two syncs at once).
- The migration fills in the source of old events and puts the 15 Bosta "returned" events on Bosta's own dates (they showed the sync day, 10 Dec).
- Checked: 7 DB tests on a local database (one fails if the repeat guard is removed); 5 unit tests of the timeline; migration applied on a fresh local database.

### More filters, with chips to clear them
- **Orders:** Shopify payment status (paid, pending, refunded, partly refunded, voided), courier (Bosta, other, none), has a team note; search also finds email.
- **Customers:** max orders, max total spent, average order value range, first order date range, has a cancelled / refunded order; phone search finds 0101… and 101….
- **Products:** on sale or not, one or several variants, stock units range; the list shows each product's price (range, with the old price struck through) and stock; search finds the Shopify product ID.
- Every active filter shows as a chip with × to clear it, plus "Clear all"; filters combine and are applied on the server.
- Checked: each query run read-only on live data and counted independently (on sale 14 = 14; Bosta orders 314 = 314; customers with a cancelled order 1,819 = 1,819; average value 1,329 = 1,329), 80–370 ms; DB tests; unit tests of the chips.
- **Browser test (Playwright, local stack with seeded data):** every new filter on the three screens, combined with search and each other, one chip removed, "Clear all", a bad number. It caught a bug the DB tests missed: the order service dropped the three new order filters before the query (fixed in `sales/orders/service.ts`, and the DB test now goes through the service and fails without the fix).

### Checked across all four
- Lint, typecheck, 898 unit tests pass.
- DB integration suite on local Postgres 16 + Redis: 339 of 340 pass. The one failure (`order-duplicate-detection`, "external_order_id + channel") is an old test whose fixture breaks the `orders_tenant_channel_external_key` unique key; not related.
- Browser: the timeline (Shopify / Bosta / person, folded steps, progress bar, Arabic), price column, a revoked session (one 401, one redirect to sign-in, no loop), the API down (stays signed in) and back up (carries on).

## Unreleased

### Order page total matches Shopify
- **The bug.** The order page added up the items at their original price and showed that as the total, leaving out Shopify discounts and shipping. Example: order #7810 showed E£1,650 while Shopify showed E£1,320. The orders list already showed the right total.
- **The fix.** The order page now shows the total SATURN stored from Shopify, with a breakdown under the items: items, discount, shipping and tax (lines that are zero are hidden). Shopify's "subtotal" is already after the discount, so the items line is subtotal + discount and the lines add up to the total.
- When an order's items were changed in Shopify after it arrived, the page says so (the total follows Shopify).
- **Cancelled orders keep their value.** 2,360 cancelled orders showed E£0, because Shopify's current total drops to 0 when an order is cancelled with restock. SATURN now keeps the original order value for them (marked "cancelled"); revenue and profit still leave cancelled orders out. Existing ones are re-read by the next sync (migration `20261219000100`).
- Checked: lint, typecheck, unit tests; live data read-only (no non-cancelled order's total differs from Shopify's subtotal + shipping + tax).
- Not checked: the live page in a browser (not deployed yet).

### Stay signed in
- **The bug.** Every session ended 8 hours after signing in, even in the middle of work.
- **The fix.** A session now ends only after 30 days without use; each use extends it (at most one Redis write per hour per session). Removed or deactivated members are still refused on their next request.
- Checked: unit test (used daily for 40 days stays signed in; 30 idle days signs out).

### Order timeline shows the real dates
- **The bug.** Orders imported from Shopify showed "placed", then "shipped" or "delivered" a fraction of a second later (the moment of the sync), and the progress bar ticked confirmed and packed too.
- **The fix.** "Placed" carries the order's own date; steps taken from Shopify carry Shopify's time (cancelled, fulfilled, delivered, failed delivery) and say "Done in Shopify". Steps the order never went through in SATURN show as "Not recorded" instead of ticked. Migration `20261219000100` fixes the placed date of 6,794 orders and has the next sync re-read 2,672 orders to correct their Shopify times.
- Checked: unit tests; Shopify query validated against API `2026-01`; SQL run read-only on live data.

### Filters for orders, customers and products
- **Orders** (More filters): from/to date, governorate, payment (COD or prepaid), min/max total, product or SKU. The counts and money cards follow the filters.
- **Customers** (Filters): customer type (repeat, new, no orders), min orders, min total spent, governorate, last order date range, and a "No order in 90 days" shortcut.
- **Products** (More filters): stock level (out, low 1–5, in), price range, brand, type/category, tag.
- Checked: lint, typecheck, unit tests; each filter query run read-only on live data.
- Not checked: DB integration tests (Docker not running here), and the screens in a browser.

### Order lists no longer stop at 100
- **The bug.** When a screen asked for 100 orders per page, the API never said there was a next page, so the list stopped at 100. This hit a customer's order history and the dashboard's "on hold" count. The main orders page asks for 50 at a time and was not affected.
- **The fix.** `apps/api/src/contexts/sales/orders/service.ts` now allows the one extra look-ahead row it needs (101).
- Checked: lint, typecheck, API unit tests; confirmed the bug on the live API (100 rows, no next page).

## Unreleased: Manufacturing, phase 3b: people, lines and downtime (branch `feature/manufacturing`)

### Who made what, and why a line is behind
- **People and lines** (new page in the Factory menu): workers with a badge code (no SATURN login needed), their skill level for each operation, production lines and shifts (a night shift can run past midnight).
- **Who did it:** recording a run or a bundle now asks who did the work. Scan or type a badge code, or pick from the step's line. A team shares the good pieces equally. You get a warning if someone has no recorded skill for that step.
- **Each step of an order can be put on a line**, so its work counts on that line.
- **Line board** (new page): for each line and day, the target against good pieces, rework and scrap, how many people worked, and stoppages. Report a stop with a reason (machine, material, power…) and mark it running again; the minutes count themselves. Shift handover notes sit at the bottom.
- **Output per worker** for up to three months, on the People page.

### Checked
- Typecheck and lint pass; all unit tests pass (856), including how a team shares pieces, night shifts and downtime that crosses midnight.
- Database tests on a throwaway local database: all manufacturing tests (people 4, floor 5, cutting 4, materials 5, core 9), row-level security, permissions, audit and the context map. All 61 pass.
- In the browser (local, Arabic and English): picked workers by badge and by tap on the scan screen (with the skill warning), recorded a bundle, saw the names and line on the order, set a target, stopped and restarted a line, wrote a handover note, and read the output per worker.

### Not done
- Pay (piece rates, wages) and attendance. Costing comes in phase 5.
- Not tried with a physical badge scanner or on a phone.
- Nothing applied to the live database.

---

## Unreleased: Manufacturing, phase 3a: bundles on the floor (branch `feature/manufacturing`)

### Bundles move through the steps
- **Scan bundles** (new page in the Factory menu). Scan a bundle ticket, or type its code, to see the order, the steps it has been through and where it can go next. Parallel steps open together, and a step that joins several branches waits for all of them.
- **Take in and record.** A department takes the bundle in (so everyone knows who has it), then records it: good, rework, scrap or held, adding up to every piece in the bundle. The record also counts on that step of the order, exactly like a run.
- **Rework and held pieces become their own bundle** (`…-R1`, `…-H1`). It waits at that step until someone decides it: repaired pieces carry on from there, the rest is scrap. The order's step totals can't settle pieces that belong to such a bundle by mistake.
- **Bundles on the floor board** on the order page: for each step, bundles taken in, coming, waiting for a decision, and done.
- **Hold an order** with a reason (managers). While it is held, nothing can be recorded on it: no runs, bundles, cutting or material issues. Resume returns it to where it was. There's a new *On hold* filter on the orders list.

### Checked
- Typecheck and lint pass; all unit tests pass (849), including where a bundle can go next, splitting, and the hold rules.
- Database tests on a throwaway local database: all manufacturing tests (floor 5, cutting 4, materials 5, core 9), row-level security, permissions, audit and the context map. All 57 pass. The floor test takes two bundles through cut → print / embroider (skipped) → sew with rework, a hold and a resume, then completes the order with the right totals.
- In the browser (local, English and Arabic): scanned a typed code, took the bundle in, recorded 17 good, 2 rework and 1 scrap, followed the link to the rework bundle and repaired it, held the order with a reason, saw the board, and saw the scan screen refuse work while held.

### Not done
- Production lines, people and skills, shifts, downtime and department targets (Phase 3b).
- Not tried with a physical barcode scanner (it types the code and Enter, which is what was tested) or on a phone.
- Nothing applied to the live database.

---

## Unreleased: Manufacturing, phase 2b: the cutting room (branch `feature/manufacturing`)

### Markers, lays and the cut
- **Markers.** A new *Cutting room* page (Factory menu) keeps each product's markers: the fabric, the ply length, and how many pieces of each size one ply gives (for example M × 2, L × 1, XL × 1).
- **Lays.** On a released order, *Plan a lay* picks a marker and a number of plies and shows the pieces and fabric it will take. Lays are numbered after the order (`MO-2026-0001-L1`, `-L2`…).
- **Recording the cut.** Tick the rolls that were spread (only rolls already issued to this order are offered) and give each one's plies, the end bit lost and any reusable remnant. The screen refuses more than the order holds of a roll. The remnant goes back to the store as its own roll (`R-0001-R1`, same lot and shade), in the stock ledger. Only people with the materials-store permission can send a remnant back.
- **Bundles and tickets.** The cut makes bundles per roll and size (so a bundle never mixes shades), split by the bundle size (20 by default). Each lay has a ticket page to print, with a barcode per bundle. Printing shows only the tickets.
- **Small fix:** the factory's product search no longer lists materials (fabric was showing up as a product).

### Checked
- Typecheck and lint pass; all unit tests pass (840), including the cutting rules and the barcode encoder.
- Database tests on a throwaway local database: manufacturing (cutting 4, materials 5, core 9), row-level security shape, permissions, audit coverage and the context map. All 52 pass.
- In the browser (local), Arabic and English: made a marker, planned an 18-ply lay, saw the screen refuse 11 plies on a 45 m roll, then cut 10 + 8 plies on two rolls with end bits and remnants. The ledger came out exact: 83.5 m in, 75 m used, 8.5 m back as two child rolls, nothing queued for Shopify. All six barcodes scanned back to their codes with the browser's barcode reader. The print view shows only the tickets.

### Not done
- Recording a cut doesn't also record the cutting step's run; the supervisor still records it on the floor screen.
- No automatic lay planning, CAD marker import, or blocking release on a fabric shortage.
- Not checked on a real label printer or on phone-sized screens; nothing applied to the live database.

---

## Unreleased: Manufacturing, phase 2a: the materials store (branch `feature/manufacturing`)

### Materials live in SATURN's stock, and never reach Shopify
- **Every material is now a stock item.** Saving a material also creates its item in inventory, with SKU `MAT-<CODE>`. Fabric is counted in centimetres and yarn in grams behind the scenes, so stock stays in whole numbers; screens show metres and kilos.
- **Kept away from the store, by the database itself.** A material can never be linked to a Shopify product, its stock can never sit at a Shopify location (so no stock change is ever queued for Shopify), and it can't turn into a store product. The sync skips materials before sending anything, and a Shopify product whose SKU starts with `MAT-` is set aside with a clear note instead of being matched. The catalog page lists only what the store sells. People can't give a store product a `MAT-` SKU.
- **Fabric rolls.** Fabric is received one roll at a time (roll code, dye lot, shade, width, weight, grade, supplier lot). A roll can be put on hold (it stops counting as available), released, or re-measured (the difference goes into the stock ledger with the reason).
- **Issuing to orders.** On a manufacturing order, the store keeper issues each material (fabric from a named roll) and takes back what was not used. You can't issue more than is in stock or on the roll, or return more than the order took. The order shows, per material: needed, issued, still to issue, available now, and a warning when stock is short; plus a history of every movement and who made it.
- **New page "Materials store"** under Factory, and a new permission for it (owner, manager, warehouse supervisor, warehouse staff, production manager and supervisor). Warehouse staff can now see the factory pages.

### Checked
- Typecheck, lint, all 825 unit tests (11 new: SKU prefix, unit conversion, issue/return limits, the Shopify guard).
- Database tests on a throwaway local database (never the live one): the new materials test (5 scenarios: Shopify refusals, rolls once per request, issue/return limits and roll balances, hold and re-measure, unit lock), the phase 1 manufacturing test and the RLS policy shape test all pass. The whole database suite was run too: 3 tests fail the same way on untouched `main` (Shopify admin token, duplicate orders, ticket automation), so they are not caused by this change; one product-import test failed once in the full run and passes alone.
- In the browser (English, and Arabic right-to-left): received a roll and labels, tried to issue more than the roll holds (clear refusal), issued 70 m, returned 5 m, put the roll on hold. The stock ledger in the database matched exactly, and nothing was queued for Shopify. Fixed while checking: the returned amount now shows its unit, a return no longer pre-fills the whole issued amount, the roll code no longer wraps, and an outdated "comes in phase 2" note.

### Not done yet / not checked
- Cutting (lays, markers, remnants, bundles with QR) is the next part (phase 2b). Releasing an order still doesn't wait for materials; the order screen shows the shortage instead.
- Not migrated live and not deployed. Before that, a read-only check that no live SKU already starts with `MAT-` (see NEEDS_FROM_YOU 4.15).
- Phone-size screens were not checked.

---

## Unreleased: Manufacturing, phase 1 (branch `feature/manufacturing`)

### A factory module: how products are made, what to make, and the shop floor
Owner decision: build it in phases (plan: `docs/plans/2026-12-14-manufacturing.md`). Materials will be items in SATURN's existing inventory. Phase 1 is planning and execution; nothing in it moves stock or touches Shopify.
- **Factory setup.** Work centers (a line, machine or table, with capacity and cost per hour), operations (cutting, side seams…, with standard minutes, in house or outsourced, quality check), and materials (fabric, trims, thread… with unit and standard cost).
- **BOMs and routings, in versions.**
  - A BOM is the materials per piece, with expected waste, for all variants or one.
  - A routing is the steps in order. Steps can run side by side (for example printing and embroidery), and the next step waits for both.
  - Only a draft is edited, and a product has one draft at a time. Activating a draft retires the old version.
  - A loop in the steps is refused with a clear message.
- **Production demand.** Made to order (every line of a sales order, found by its number, `#1234` or `OP-…`) or made to stock. The planning board shows, per variant: open demand − in production − available stock = to make.
- **Manufacturing orders.**
  - One product, pieces per variant. Open demand is linked automatically, earliest due first.
  - Releasing an order freezes the BOM and routing it uses, so later changes don't affect it. It then creates one job per step, and shows the materials needed.
  - Numbers are `MO-2026-0001`, counted per year (Cairo time).
- **Shop floor screen (tablet first).**
  - The jobs each department can work on now, most urgent first.
  - Start and finish work, or record finished work in one go, as good, rework, scrap and on hold.
  - Rework and held pieces are decided later (to good or to scrap).
  - Pieces are always accounted for: a step can't record more than reached it. Two people recording at the same moment can't both use the same pieces, and a double tap records once.
- **Completing an order** needs every step finished and the variants to add up to the last step's good pieces. It then marks the demand as fulfilled.
- **New roles:** production manager (everything, approvals), production supervisor and production operator (shop floor). Managers get every manufacturing permission; viewer and warehouse supervisor can see it.
- **Database:** one new migration, `20261214000100_manufacturing_core.sql` (new `mfg_*` tables with row security, four permissions, the three roles for every business). **It must be applied to the live database before this code is deployed.**
- Checked:
  - lint and typecheck;
  - all unit tests (813), including 17 new ones for the quantity and routing rules;
  - 8 new database tests on a throwaway local database (never the live one). They cover permissions, version locking, loops, demand by order number, a merge of two parallel steps, over-recording, two simultaneous recordings, repeated requests, rework, completion and cancel rules;
  - the migration on an empty database and on a database with an existing business;
  - in a browser, on a local test database: a BOM and a routing with parallel steps, demand from order `#1001` (typed as `1001`), a manufacturing order, the shop floor in Arabic at tablet size (record, start/finish, deciding rework), completion, the overview, and a production operator added from the Team page.
- Fixed during the browser check:
  - Step links in the routing editor got mixed up when several steps were added at once.
  - An order that finished short still counted its missing pieces as "in production", so they couldn't be planned again.
- Not checked:
  - the live database (not migrated);
  - other screen sizes besides desktop and tablet.
- Known: a production operator doesn't get the live-updates connection (that needs `orders:read`). Their shop floor refreshes every 20 seconds instead.

## v1.8 (December 2026)

### The console adapts to each role
Owner decision: fixed in code per role, keeping SATURN's 8 roles. Everything is set in one file, `apps/web/src/lib/workspace/role-workspace.ts`. Permission checks still apply on top, and the API still decides what anyone may do.
- **Home page per role.** Owner and manager keep the business dashboard. Warehouse, warehouse supervisor, sales, finance, support and viewer get a work home: their daily screens as big tiles, then today's order panels if they can read orders.
- **Menu per role.** A "My work" section at the top of the menu holds the role's daily screens, in the role's order. Those pages move out of their usual sections, and everything else stays folded below.
- **Quick actions per role.**
  - The role's main action is a button in the top bar: "New order" for sales, "Pick & pack" for warehouse, "COD reconciliation" for finance, "Find customer" for support.
  - ⌘K lists the role's actions and pages first.
- **Floor layout for the warehouse role.** Bigger buttons and inputs (at least 44px), and roomier table rows with larger text, for tablets and phones. The compact-rows switch is hidden for this role.
- Unknown roles and the platform admin see today's console unchanged.
- Checked:
  - lint and typecheck;
  - 137 web unit tests, including 6 new ones: role config, menu building, quick-action permissions and work-home tiles.
- Not checked: signed-in screens in a browser for each role.

### No-access messages and safer order actions
- **"Not available to you" instead of an error.** When the server refuses data because of a missing permission (403), lists and panels show a calm message without a Retry button, instead of a red error whose Retry could never work.
- **Order page actions follow permissions.** Validate, status moves, cancel and start-return are hidden from people without `orders:write`; the server already refused them.
- **One status move at a time.** While a status change is being sent, the other move buttons are disabled.
- **The cancel note starts empty** after the cancel dialog is dismissed.
- Checked: lint, typecheck, 131 web unit tests. Not checked: in a browser.

## v1.7 (December 2026)

### Calmer, easier-to-read console, and interface fixes
Found by the UI architecture research (`docs/ui-architecture-research/`).

**Look and readability**
- **Calmer palette.** The background and greys now have a slight green tint, and the tinted fills (success, warning, error, info) are softer. Every grey used for text now passes WCAG AA (at least 4.5:1). Before, table headers and hint text were about 2.5:1. The green and gold brand colours are unchanged.
- **Table headers** are 12px and darker instead of 11px and pale.
- **Compact rows toggle** in the top bar. It tightens every table and is remembered on this device. It also applies inside dialogs and drawers.

**Fixes**
- **See-through colours work.** About 43 colour classes with a transparency level produced no CSS. These include the dimmed backgrounds behind dialogs and drawers, status-pill tints, the green focus rings (they were Tailwind's default blue), table stripes and hover, and the top bar background. Colours are now stored as RGB channels (`--flora-x-rgb`); the `--flora-x` names still work.
- **Danger buttons are red.** `Button` has three new variants: `danger`, `danger-outlined` and `danger-text`. They replace red added through `className`, which lost to the button's own green or grey. Used in the confirm dialog and on the product, platform store, users and locations pages.
- **Tabs work with the keyboard.**
  - Arrow keys move between tabs, reversed in Arabic, and Home and End jump to the ends.
  - Screen readers are told which panel belongs to which tab.
  - The tab list can be given a name of its own.
- **"Can't reach SATURN" instead of a sign-in loop.** If the server can't be reached at start-up (network down, or a deploy in progress), a signed-in person now sees a Retry screen. Before, they bounced between the login page and the console.
- **Lists keep their rows when a refresh fails.** If a background refresh fails, the rows stay on screen with a "couldn't refresh" note and a Retry link, instead of being replaced by an error box. This applies to orders and to `DataTable`.
- **Forms open fresh.** Several forms are now mounted only while open: add member, edit member, add account, new product, edit product and create store. A cancelled draft (including a typed password) no longer comes back, and the edit form no longer shows empty fields for a moment.
- **Dialogs.**
  - While a dialog is open, the page behind it is `inert`: no Tab focus, no clicks, and screen readers can't wander into it.
  - Toasts stay clickable.
  - The ⌘K / Ctrl+K palette now traps focus, closes on Esc, returns focus to where it was, and starts empty each time.
- **Sidebar.**
  - Folded sections stay in the page as hidden lists, so the section buttons point at a real list.
  - Links in the icon-only rail have names screen readers can read.
  - Esc closes the phone menu.
- **Offline notice** is announced by screen readers; it stays pinned to the top.
- **Dashboard:** people without access to orders no longer trigger a refused exceptions request, and no longer see the "Go to orders" button or the attention panel.
- The breadcrumb's screen-reader label is translated.

**Checked**
- Lint and typecheck.
- All web unit tests, including new tests for Tabs, stale rows, the Modal inert background and focus return, and the unreachable-server screen.
- A Tailwind build: every colour class with a transparency level now has a rule.
- A production Vite build.
- The login page in a real browser: palette, density attribute, and a 70% overlay computed as `rgba(29, 34, 31, 0.7)`.

**Not checked**
- Signed-in screens by eye, because there was no local API.
- Arabic arrow direction in a real browser.
- Screen-reader output.
- DB integration tests (no API code changed).

## v1.6 (December 2026)

### Missing SKUs are retried every hour — commit `1941bf4d88` (live)
- The hourly product sync re-reads from Shopify every product the previous
  run could not save, so a fixed problem shows up within the hour instead of
  waiting for the daily full listing.
- Pick batches, packing and courier settlement files find an order by
  Shopify's number with or without "#" (`1002`, `#1002`) and by its old
  `OP-` number.
- User guide updated (order numbers in pick batches).
- Checked: lint, typecheck, 786 unit tests. Not checked: DB integration
  tests (Docker down); the retry search against the live store.

### Order numbers and SKUs match Shopify — commit `6023610869` (live)
- **Order numbers:** orders imported from Shopify use Shopify's own number
  (`#1002`) instead of SATURN's (`OP-10012`). Orders created by hand keep
  `OP-` numbers. If a Shopify number is already taken in the business, the
  order keeps an `OP-` number.
- **Old numbers keep working:** migration `20261212000300_shopify_order_numbers.sql`
  (applied live) renamed existing imported orders and kept each old number in
  the new column `orders.previous_order_number`. Bosta matching, order search,
  the order filter and the public tracking page accept the old number, and
  `1002` or `#1002`. The "Shopify #…" label is hidden when it equals the order
  number.
- **SKUs:** the live product sync was failing whole products with
  `duplicate key … shopify_variant_links_variant_uq`, so none of their SKUs
  updated. Now:
  - each variant is saved on its own; one bad variant no longer drops the
    product;
  - a variant deleted and re-created in Shopify with the same SKU moves its
    link instead of failing;
  - two Shopify variants with one SKU are reported for that variant only
    ("give each variant its own SKU in Shopify");
  - a SKU renamed in Shopify onto a SKU another SATURN variant holds is
    reported, not forced;
  - SKUs that moved between variants finish on the next sync.
- New API field `channelOrderNumber` on order creation (contracts).
- Checked: lint, typecheck, 785 unit tests; migration applied live
  ("1 applied"). Not checked: DB integration tests; Orders page after deploy.

## v1.5 — commit `7190de8392` (live)

### Optional instant updates from Shopify
- New endpoint `POST /v1/webhooks/shopify/:tenantId/changes`. A signed
  Shopify change webhook (products, stock, orders, customers) starts a sync
  within seconds. The body is not used; each accepted one is audited as a
  system action. Unsigned or foreign requests are refused.
- The platform super admin turns it on or off per store (card "Instant updates
  from Shopify (optional)" on the store page). SATURN subscribes 7 topics
  through its own app: `PRODUCTS_CREATE`, `PRODUCTS_UPDATE`, `PRODUCTS_DELETE`,
  `INVENTORY_LEVELS_UPDATE`, `ORDERS_UPDATED`, `CUSTOMERS_CREATE`,
  `CUSTOMERS_UPDATE`. Disconnecting the store removes them. Off by default;
  the hourly and after-change sync stays the main path.
- New super-admin routes `GET`/`PUT /v1/platform/stores/:id/shopify/instant-updates`.
- The order webhook and the change webhook share one signature check.
- Shopify GraphQL validated against `2026-01` (uses `uri`, not the deprecated
  `callbackUrl`).
- Integrations page: an "Instant updates (optional)" note with the address.

### Shopify app with every permission
- `saturn/docs/prompts/claude-in-chrome-shopify.md`: two prompts for Claude in
  Chrome. Prompt A gives the SATURN app every Admin API scope and requests
  protected customer data and `read_all_orders`. Prompt B turns on instant
  updates. The write guard still refuses every Shopify change except a
  signed-in person's edits, whatever scopes the app has.

### Docs and version
- README §6: all-scopes advice and instant updates. `CLAUDE.md`: instant
  updates in the sync section. Version `v1.5` under the logo.
- Checked: lint, typecheck, 780 unit tests; live app shows v1.5 and the new
  endpoint answers. No database change.

## v1.4 — commits `edd3a2d655`, `dad3b32611`, `b3dfb7bcfd` (live)

### Shopify data matches (SKUs, items, address, date)
- SKUs with any printable characters are accepted; a duplicate SKU no longer
  drops a whole product; order-only placeholder variants merge into the real
  product.
- Order items use Shopify's current quantities; address and items of imported
  orders are refreshed from Shopify (governorate from province, then city).
- Orders show Shopify's number and the date and time they were placed.
- Migration `20261212000100_order_items_address_recheck.sql` (applied live).

### Two-way editing
- People can edit an order's address and items in SATURN; the edits go to
  Shopify (`orderUpdate`, `orderEdit*`) through the queue.
- Product sends that fail are queued and retried; every person's stock change
  at a Shopify location is sent, except shipping.
- Migration `20261212000200_two_way_edits.sql` (applied live).
- New routes `PUT /v1/orders/:id/address`, `PUT /v1/orders/:id/lines`.

### Domain-Driven Design foundation
- API split into 11 bounded contexts under `apps/api/src/contexts/`, with
  `context-map.ts` enforced by a test, and an ESLint rule keeping
  `packages/domain` and `packages/shared` pure. Guide:
  `saturn/docs/architecture/ddd.md`.
- `CLAUDE.md` rewritten (context, features, sync, folders, what to read,
  rules). Version `v1.4`.

---

## Still open
- Approve the new app permissions in Shopify (Prompt A), including
  `write_orders` and `write_order_edits` for order edits.
- Run the DB integration tests once Docker works.
- 16 Shopify orders could not be imported (not yet looked into).
