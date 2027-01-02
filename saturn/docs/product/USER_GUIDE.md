# Operix ERP — User Guide

This guide explains how to use every part of Operix: what each screen is for, how to work with it day to day, and how to connect it to your store, courier, messaging apps and other tools.

For a description of *what* each feature does for the business, see `FEATURES.md`. This guide is about *how* to use it.

---

## Contents

1. [Getting started](#1-getting-started)
2. [Finding your way around](#2-finding-your-way-around)
3. [First-day setup checklist](#3-first-day-setup-checklist)
4. [Operations](#4-operations)
5. [Inventory](#5-inventory)
6. [Purchasing and suppliers](#6-purchasing-and-suppliers)
7. [Catalog](#7-catalog)
8. [Customers and support](#8-customers-and-support)
9. [Money](#9-money)
10. [Analytics, reports and automation](#10-analytics-reports-and-automation)
11. [Administration](#11-administration)
12. [Integrations: connecting everything](#12-integrations-connecting-everything)
13. [How the pieces fit together](#13-how-the-pieces-fit-together)
14. [Troubleshooting](#14-troubleshooting)

---

## 1. Getting started

### Signing in
Open the web app and sign in with the email and password your administrator gave you. Your **role** decides what you can see and change.

### Roles

| Role | Typical person | Can do |
|---|---|---|
| **Owner** | Business owner | Everything, including money, costs, users and connections |
| **Finance** | Accountant | Money, costs, settlements, reports |
| **Sales agent** | Sales / confirmation team | Orders, confirmations, leads, quotes, customers |
| **Support** | Customer service | Support desk, customers, orders (read), returns |
| **Warehouse** | Pickers, packers, storekeepers | Warehouse, stock, receiving, transfers |
| **Viewer** | Investor, auditor | Read-only views |

Menu items you aren't allowed to use are hidden. If you open such a page from a link, you'll see a **"Not available to you"** page. Ask the owner for access.

### Language
The app works in **Arabic (right-to-left)** and **English**. Switch from the language toggle in the top bar. Each person's choice is remembered.

### Quick jump (⌘K / Ctrl+K)
Press **⌘K** on Mac or **Ctrl+K** on Windows anywhere in the app. Type an order number, customer phone, SKU or page name and press Enter to jump straight there.

---

## 2. Finding your way around

The left sidebar is grouped into sections:

- **Operations**: Dashboard, Orders, Confirmations, Alerts, Quotes, Approvals, Fulfillment, To ship, Performance, Leads, Warehouse, Delivery, Returns, Exceptions
- **Inventory**: Availability, Movements, Adjustments, Transfers, Reservations, Locations, Purchasing
- **Catalog**: Products, Product import, Bulk changes
- **Customers**: Inbox, Customers, Customer insights, Support
- **Data**: Exports
- **Money**: Money, Costs
- **Analytics**: Analytics, Automations (recipes), Morning report, Report library, Reports
- **Admin**: Audit log, API keys, Users, Settings, Integrations, Connections

Every list has the same controls: a **search box**, **filters** above the table, **pagination** at the bottom, and a **row click** that opens the detail page.

---

## 3. First-day setup checklist

The Dashboard shows a **setup checklist** until everything is done. Work through it in this order:

1. **Business profile** (Settings): name, logo, currency, time zone, shipping cutoff time.
2. **Locations** (Inventory → Locations): add each warehouse and its bins (shelves).
3. **Users** (Admin → Users): invite your team and give each person a role.
4. **Connect your store** (Integrations → Shopify, or Connections → Salla / EasyOrders). See [section 12](#12-integrations-connecting-everything).
5. **Sync products** (Integrations → Shopify → *Sync products*), or import them (Catalog → Product import).
6. **Enter unit costs** (Money → Costs). Without costs, profit can't be calculated.
7. **Count your stock** (Inventory → Adjustments): enter opening quantities per location.
8. **Connect your courier** (Integrations → Bosta).
9. **Connect messaging** (Connections → WhatsApp Cloud / Telegram / SMTP) for confirmations and the morning report.

---

## 4. Operations

### Dashboard — "Needs you now"
**Purpose:** your to-do list for the day.

- The top cards show what needs action right now: orders waiting for confirmation, orders on hold, overdue problems, orders to ship before the cutoff, approvals waiting, and unanswered tickets and leads.
- **Click any card** to open the filtered list behind it.
- Below the cards are today's key numbers (orders, delivered, returns, cash with the courier).

### Orders
**Purpose:** every order from every channel, in one list.

- **Filter** by status, channel, governorate, date or payment method.
- **Open an order** to see its lines, customer, address, payment, shipment, history and the automatic checks it passed or failed.
- **New order** (button at top right): pick or create the customer, add products by SKU or name, choose the payment method (COD or prepaid), and save.
- **What happens after saving:** Operix runs its automatic checks (address, phone, stock, COD risk, duplicates).
  - If everything is fine, the order becomes **validated** and stock is reserved at the best location.
  - If something is wrong, the order goes **on hold** and a problem appears in **Exceptions**.

**Order life cycle:**
`pending → validated → confirmed → allocated → picked → packed → handed over → out for delivery → delivered`
Side exits: `on hold`, `cancelled`, `returned to sender`.

**An item SATURN doesn't know.** The order enters, and a card on its page names the item. Press **Choose the product** and pick it from your catalog (you need the right to change products). Other waiting orders and later ones get it too. Then run the check again. Chose the wrong one? Press **Change** under *This order in Shopify*.

**Changed here and in the store.** Under *This order in Shopify* you see when an edit did not go out because somebody changed the same thing in Shopify. Compare both, then press **Send ours** or **Keep the store's**. Nothing is lost until you choose.

**Actions on many orders.** Choose rows, then the action. Orders that could not do it are listed with the reason; the others are done.

**Orders that did not enter.** When Shopify sends an order SATURN cannot record (no usable phone, no items), a yellow notice on this page says how many. Open it to see each order's reason. Correct it in Shopify, then press **Retry**; SATURN reads the order again first. **Try all again** goes through the list, oldest first.

**Somebody changed this order.** If a colleague saved a change while you were editing the same order, yours is not saved. Close the window, look at the order again, then make your change.

**The order is no longer in Shopify** appears in **Exceptions** when an open order was deleted in the store. Check before it ships, and cancel it here if it is not wanted.

### Orders board
**Purpose:** see orders as columns by stage (Orders → *Board*).
- Each column shows its count and the oldest order in it, which reveals bottlenecks.
- Click a card to open the order.

### Confirmations (COD)
**Purpose:** confirm cash-on-delivery orders before you ship, to cut refusals at the door.

1. Each new COD order appears here.
2. If WhatsApp is connected, Operix sends a confirmation message automatically. The customer replies "yes" (or «أيوه») or "no".
3. Replies are matched to the order automatically. **Confirmed** orders move on; **refused** orders are cancelled and stock is released.
4. No reply? Operix sends follow-ups (by default every few hours, up to a maximum number of sends), then flags the order for a phone call.
5. You can also confirm or cancel by hand, and log a call result.

If WhatsApp isn't connected, the page shows that messages are **simulated**. Nothing is sent, and you confirm manually.

**Calling customers**:
1. Press **Next customer**. That customer is now yours; nobody else gets them.
2. Call, then choose how it ended. Cancelling asks for a reason; "Call back later" asks for a time.
3. **Save and next** opens the next customer.

While you call, **Their other orders with us** shows how many were delivered, came back, were cancelled or are still open. It counts only orders recorded in SATURN.

A customer who does not answer comes back by themselves later. After six unanswered calls they are under **Needs a decision**.

If the customer has other orders waiting, they are shown at the top: ask about them in the same call. The keys 1 to 8 choose how the call ended; saving is always a click. If the connection breaks, press save again: the call counts once.

**Leading the callers** (managers):
1. **Team** shows who has how much, who is late with a promised callback, and who is on a call now.
2. **Move their work** or **Hand out what nobody has**: choose who receives the customers and look at the result, then move. Customers on a call stay.
3. **Calling rules** (owner): how many unanswered calls, and whether customers nobody touched go back to everyone.

### Alerts
**Purpose:** team notifications (stock running out, overdue work, failed syncs). Mark them read or open the linked item. Each alert is shown once, never duplicated.

### Quotes (wholesale / B2B)
1. **New quote**: choose the customer and add products, quantities and an optional discount.
2. If the discount exceeds the approval threshold, the quote waits in **Approvals** first.
3. **Send** the quote (it gets a number such as `Q-2026-0002`).
4. When the customer accepts, click **Accept → Convert to order**. The order is created with the quoted prices.

All products in one quote must be in the same currency.

### Approvals
**Purpose:** decisions that need a manager. Examples: big discounts, large refunds, purchase orders over a limit.
- Open the request, read the reason, and click **Approve** or **Reject** with a note.
- The person who asked is notified, and the action continues automatically once approved.

### Fulfillment
**Purpose:** how fast you ship.
- Time from order to confirmation, to packing and to handover, broken down by day, worker and location.
- **SLA**: the share of orders handed over before the daily cutoff. An order packed after the cutoff counts against the next day.

### To ship
**Purpose:** orders packed and ready for the courier.
- Select orders and click **Create shipments**. With Bosta connected, airway bills are created and tracking numbers saved.
- Without a courier connection, the page tells you what to connect.

### Performance
Team scorecards: orders confirmed per agent, response time on leads and tickets, and pick and pack speed per worker.

### Leads (inquiries)
**Purpose:** people who asked but haven't bought yet.
1. **New lead**: record the channel (WhatsApp, Instagram, phone…), the product of interest, a summary and the next step with a date.
2. **Smart routing** assigns it automatically. A returning customer goes back to the same rep; otherwise the next rep in turn gets it. If nobody answers within the response window, the lead is reassigned.
3. Move it through its stages. When the customer buys, **Convert to order** or **Convert to quote**.

Leads can also arrive automatically from your chat tool (see [n8n templates](#n8n-templates)).

### Warehouse (pick, pack, hand over)
**Purpose:** the floor workflow. Built for a phone or a scanner.

1. **Create a pick batch**: type or scan order numbers (Shopify orders use their Shopify number, e.g. `#1006` or `1006`; an order's old `OP-` number still works). Only validated, confirmed or allocated orders are accepted. An order already in another batch is refused, with its number shown.
2. **Pick**: the batch lists each line (order, SKU, quantity). Pick the items and press **Pick** on each line.
3. **Pack**: scan the order, then scan each item. The barcode is used, or the **SKU** if a product has no barcode. A wrong item is refused and logged, showing what's missing and what was unexpected.
4. **Hand over** (Handovers): open a sheet for the courier and scan each parcel as it leaves. Close it with the counted number and the name of the person who took them; you can print it and add a photo of the signed copy. The order becomes *shipped* when the courier scans it, not when you close the sheet.

Worker metrics at the bottom show each person by name, with their speed and on-time rate.

### Delivery
Shipment tracking for everything out with the courier: status, attempts, delays, and refusal rate by governorate.

### Shipped orders with no shipment
**When Bosta gives no clear answer**, the order shows **Unclear: a parcel may exist**. SATURN never sends it again by itself.
1. Press **Check Bosta again**. If the parcel is there, it is linked.
2. If not, open your Bosta account and search for the order number and the customer's phone. If you find it, link its number from the order page.
3. Only if there is really no parcel, and 30 minutes have passed, press **No parcel exists, allow sending**. Your name is recorded. If you are wrong, the customer gets two parcels.

**To ship → Bosta matching** lists orders marked shipped that no shipment confirms. Press **Check with Bosta** (it changes nothing). If it is the right parcel, press **Link**. If not, press **Record what happened**; that only saves your answer. Until an order is linked, its cash shows under "Marked shipped, not confirmed" on the Money page.

### Returns
1. **New return** from an order: pick the lines and a reason, then choose **refund** or **exchange**.
2. When the parcel arrives, mark it **received**, then press **Inspect** and count the units: *sellable*, *damaged*, *needs repair*, *rejected*. Only sellable units go back to stock. Units that need repair stay open until you inspect again.
   - A **refused** parcel: open its order and press **The parcel is back**, then inspect it the same way.
3. Refunds over the threshold need approval.

When you inspect a damaged or rejected item, say who caused it: the courier, your warehouse, the customer, the supplier, or not known.

**Claims** (Returns → Claims): damage by the courier waits here until you open a claim. Send it to the courier yourself, then record what you asked for and their answer. When the money arrives, write it down under Payouts.

### Exceptions (problems)
**Purpose:** everything that's stuck, with a reason and an owner.
- Each problem shows a type (address, stock, risk, sync…), its age and an owner.
- Fix the cause (e.g. correct the address or add stock), then **Resolve**. Some problems resolve themselves when the cause is fixed. For example, a stock hold clears when stock arrives.
- Overdue problems can be pushed to Telegram (see n8n templates).

---

## 5. Inventory

### Availability
Stock per SKU per location: **on hand**, **reserved**, and **available** (on hand minus reserved). Filter by location or search by SKU.

### Movements
A complete history of every stock change: sale, reservation, adjustment, transfer, receipt or return. Each entry shows who made it and why. Use it to answer "where did this unit go?".

### Adjustments
Correct stock after a count or damage.
1. Choose the location and SKU.
2. Enter a **+ or −** quantity and a reason (count, damage, found, opening stock).
3. Save. A movement is recorded automatically.

### Stock counts
1. Choose the location and press **Open the counts that are due**, or add one item by its SKU. Valuable items come up every 7 days, others every 30 or 90.
2. Count and enter what you found. The system's number stays hidden until you save.
3. **Another person** compares and approves, or asks for a new count with a reason. Approval adds the difference to today's stock, so sales made after the count stay right.

Count packed parcels that the courier hasn't taken. Leave out goods that arrived and aren't on a shelf yet. If you work alone, use Adjustments.

### Transfers
Move stock between locations.
1. **New transfer**: from, to, SKUs and quantities.
2. **Send**: stock leaves the source and is "in transit".
3. **Receive** at the destination: stock becomes available there.

### Reservations
Stock held for orders that haven't shipped yet. Release a reservation by hand only if an order is stuck. Cancelling an order releases its reservation automatically.

### Locations
Add warehouses, stores or dark stores, and the **bins** inside them (e.g. `A-01-01`). Mark which locations can fulfil online orders. Operix picks the best one for each order automatically.

---

## 6. Purchasing and suppliers

Open **Inventory → Purchasing**. It has four tabs.

### Suppliers
1. **Add supplier**: name, phone, lead time in days and currency.
2. **Link products**: paste the SKUs this supplier sells, comma- or line-separated. Operix reports which were linked, already linked, or not found.

You must link products, or reorder suggestions stay empty.

### Reorder suggestions
Operix calculates what to buy from sales speed, stock on hand and the supplier's lead time. Select suggestions and click **Create PO**. The price uses the supplier's last price, or your unit cost if none.

### Purchase orders
1. Create (or convert from suggestions), then **Send** to the supplier. A PO over the approval limit waits in Approvals.
2. When goods arrive, open the PO, choose **"Arrived at" (location)**, enter the received quantity per line and click **Receive**.
3. The goods are **waiting for a shelf**: counted, but not yet sellable. What you already sell stays available.
4. Entered a receipt by mistake? **Undo** it with a reason, as long as nothing of it is on a shelf.

### Receiving & shelving
1. Pending received lines appear here.
2. **Scan the SKU**: a wrong SKU is refused, showing what was expected and what was scanned.
3. **Scan the shelf (bin)**: an unknown bin is refused.
4. **Release**: the stock becomes available on that shelf.

---

## 7. Catalog

### Products
- The list shows all products and their variants (size, color…) with SKU, barcode, price and stock.
- Open a product to edit its names (Arabic and English), description, attributes, variants and prices.
- If Shopify is connected, saving a product **pushes the change to Shopify automatically**.

### Product import
Upload a CSV or Excel file of products or SKUs.
1. Download the template.
2. Fill it in.
3. Upload it.
4. Review the preview: errors are shown per row.
5. Confirm.

### Bulk changes
Change many products at once: prices (by % or fixed amount), status, attributes. Preview the change before applying. Every change is logged.

---

## 8. Customers and support

### Inbox
What customers write on WhatsApp (Customers → Inbox).
- **Waiting** shows who needs an answer, the longest wait first. **With nobody** shows those nobody has taken yet.
- Open a conversation, write, and press **Send**. A ✓ means WhatsApp took it, ✓✓ that it was delivered, blue ✓✓ that it was read.
- Red means it did not arrive; the reason is written under it, with **Send again**. If it says nobody knows whether it arrived, look in WhatsApp first.
- More than 24 hours after the customer's last message, WhatsApp takes only an approved **Template**.
- **Note** is for the team; the customer does not see it.
- **No answer needed** takes a "thank you" off the waiting list. **Close** ends the conversation; it opens again when the customer writes.
- On the right: the customer's orders and tickets. If the number belongs to nobody, choose the customer there.


### Customers
- Search by phone, name or email. Open a profile to see orders, returns, tickets, lifetime value and refusal history.
- **New customer**: phone is required and is used to match the customer across channels.
- **Merge duplicates**: when two profiles are the same person, choose **Merge**. Orders, tickets and history are combined and the extra profile is removed. Owner or admin only.

### Customer insights
- **Lifecycle**: new, active, at risk, lost, VIP.
- **Ready-made lists (segments)**, for example "bought twice, nothing in 60 days" or "high refusal risk". Export a list or use it in automations.

### Support (help desk)
1. Create a ticket by hand, from an order, or from a conversation in the Inbox.
2. Open a ticket. With WhatsApp connected, **Send on WhatsApp** goes to the customer; what the customer still waits for is shown above the box. If you answered by phone, choose **I answered another way**: it is only written down. Without WhatsApp, every reply is only written down. An **internal note** is visible to the team only.
3. Link the ticket to an order to see its status while you answer.
4. **Resolve** when done.

The metrics show first response time, resolution time and open tickets per agent.

---

## 9. Money

> Only Owner and Finance roles can see these pages.

### Money (orders → cash → real profit)
- **Top cards**: delivered cash the courier has not reported yet, cash out for delivery, and cash with the courier.
- **The money chain**, line by line: placed → delivered → collected → courier fees → **due to you** → refunds → product cost → business costs → **real profit**. Each line shows its source (orders, courier, your costs).
- **Unknown** appears instead of a profit when a product's cost is missing. Enter the cost under Costs. The profit before the missing costs is shown beside it.
- **Warnings** tell you when lines are missing a cost or delivered orders aren't settled yet, with a link to fix them.
- **Profit by product** and **by governorate** show where you make or lose money. A high refusal rate is highlighted in red.
- **Currency selector**: if you sell in more than one currency (e.g. EGP and USD), pick one. Totals never mix currencies.
- **Period**: last 7, 30 or 90 days.

### Costs
- **Unit costs**: set the cost per SKU. A new cost applies **from now on**; past orders keep the cost they had when placed.
- **Business costs**: monthly costs such as ads, salaries, rent and packaging. Used in "real profit".

- **Deposits**: off at first. When on, what the customer paid in the shop comes off what the courier collects, also for orders that are waiting now. If the customer pays after the parcel was made, the courier's amount stays: you get a problem and change it with Bosta. An order that is reserved, partly refunded or unclear is not sent to Bosta by SATURN; make that parcel at Bosta with the right amount and link its number.

### Payouts from couriers
COD page → **Payouts**. Write down each amount that reached your bank or cash box: courier, day, amount and reference. A payout can't be edited; take back a wrong one with a reason. It changes no order and no profit figure.

### Cash accounts
Money → **Cash accounts**. Add each place that holds money, write its opening balance, then each movement. **Transfer** moves money between two accounts, **Count the money** writes the difference, and **Take back** undoes a mistake with a reason. Courier payouts wait at the top until you say which account they reached. An expense here does not change the profit; write it on the Costs page too.

### Access rules
Team → **Access rules** (owner only). The table shows what each role can do now and after. **Switch to the new rules** changes it for everyone at once; **Go back** returns it. Give people the new roles yourself on the Team page.

### Your own roles
Team → **Roles** (owner only). The easiest start is **Duplicate** on a role that is close, then tick or clear rights and press **Review the change**. You see what is added and removed before you save. To give the role, open Team, choose it for the person, and check what they gain and lose. Before the switch you can prepare roles, but not give them.
- **Cancelling:** choose the reason. A customer's refusal goes through if it is safe. Other reasons wait in Approvals. If the order page says "Cancellation stopped", it lists what to settle first; then press **Check again and cancel**. SATURN does not refund.
- **Supplier bills:** Money → **Supplier bills**. One person enters, another reviews, another approves. Only then is it owed.

### Download the orders you see
Orders → set the filters → **Download these orders**.

### Supplier balances
Money → **Supplier balances**. Start with an opening balance, then write each bill, payment, return or credit note. The bill offers what arrived and has no bill yet. **Reverse** undoes a mistake with a reason. A return here lowers the debt only; lower the stock with an adjustment.

### Courier settlements
**Off for now.** Importing a statement is blocked until one real statement shows what its columns mean. The rest of this section describes what happens once it is on.

Upload the courier's settlement file (e.g. Bosta's). Operix matches each line to an order, records the collected amount and fees, and lists anything that doesn't match.
- An order is **collected in full** only when the statements report the whole amount. Less than that shows as **partly collected**, with what is outstanding.
- "Collected" is what the courier says it took from the customer. It does not mean the money reached your bank.
- If a file repeats earlier lines, or adds cash or a fee to an order that already has it, nothing is saved until you choose: **Skip these lines** (the same statement again, or a corrected figure: the first one stays) or **Count as new** (a second real collection, fee or reversal). A skipped line is left out whole, with any new cash in it. Skipping a real reversal leaves the order showing more collected than it is.
- If an amount can't be read, the file is refused with the row numbers. Correct them and import it again.

---

## 10. Analytics, reports and automation

### Analytics
Sales trends, conversion, refusal rate, **true ROAS** (return on ad spend using *delivered* revenue, not placed), customer cohorts.

### Report library
Ready-made reports, for example stalled leads, slow movers, refusals by governorate, agent performance and stock aging.
- Open a report, set its filters, and view it on screen or **download** it as CSV or Excel.

### Reports
Standard operational reports and your saved custom ones.

### Exports
Export orders, customers, stock or movements as CSV or Excel with the current filters. Large exports run in the background and appear here when ready.

### Morning report
A daily summary sent to **Telegram, WhatsApp or email** every morning: yesterday's orders, cash, problems and what needs attention.
1. Choose channels and recipients.
2. Choose the send time.
3. Click **Preview** to see it, then **Save**.

You need at least one messaging connection first (section 12).

### Automation flows
Open **Automations**. Only people who may change settings can edit; others see on the order page what a flow did with it.
1. **New flow** → choose a ready-made one or start from nothing.
2. Press a step to set it, and **+** to add one after it. Each way out (yes, no, no answer, didn't work) can lead somewhere else.
3. **Try it**, with a sample or an order number. You see the way and the exact messages. Nothing is sent.
4. **Publish**. It works for events from that moment on. Saving alone changes nothing that is running.
- **Pause** starts nothing new; runs in progress go on. To end those too, open the flow and press **Stop runs in progress**. To switch a paused flow on again, press **Resume**; it goes on with the version that was live, not with unpublished changes.
- **Starts when → The order stays** needs a state and a time. If the order leaves the state and comes back, the time begins again. Orders whose time was over before you published are left alone.
- **Start by hand:** choose **A person starts it on the order**. After publishing, the order's page has **Start a flow** for everyone who may change orders.
- **Conditions:** what is not known meets no condition, except "is empty". A group counts as one condition.
- **Needs a person** (in History) lists failed runs. **Try again**, or **Mark as dealt with** when you solved it in another way. If it is not known whether something was sent, open the run and say what you found out.
- **Automation history** (link on the order's page) shows the same runs to people who may not edit flows.
- **What happened** lists what goes on with orders, calls, parcels, returns, money and tickets. Press **Why?** to see which flows it started, why others did not start, and everything that followed.
- **Ask for a refund** works only after a return is fully inspected and nothing is left to judge. It waits for a person's approval on the returns page. Otherwise the flow goes on by **A person must decide**.
- **Running now** and **History** show every run. Open one to see the way it took and why it stopped. **Try again** repeats the failed step; if SATURN is not sure whether it already happened, it warns you first.
- Steps that write to a customer need WhatsApp connected. After 24 hours without a word from the customer, only an approved template can be sent.
- Accepted offers, sent addresses and wishes to cancel that need a decision arrive under **Exceptions**.
- **Tag rules** work on orders that change from now on. **Try it on orders** counts what a rule would fit.

### Abandoned carts
**Automations → Abandoned carts.** Off until the owner switches it on.
1. Choose **who gets a reminder**: only people who agreed to offers, or everybody who has not refused. This is your decision; WhatsApp's rules ask for consent.
2. Set the times and the number of reminders, and save. **Try without sending** shows who would get what.
3. Connect WhatsApp and write the name of the approved cart template there. Then switch it on.
- "Not sure it arrived": look at the conversation in WhatsApp, then press **Did it arrive?** SATURN never repeats such a message by itself.

### Sending rules
**Automations → Sending rules:** the most offers one customer may get, alerts and approval requests to the team's Telegram, and cleaning old message texts. Whoever writes "stop" or "الغاء الاشتراك" gets no more offers; news about their own order still goes out.

### Automatic messages
Ready-made automatic actions you switch on. Examples: send a WhatsApp thank-you on delivery, remind abandoned carts, alert when stock is low, follow up unconfirmed orders.
- Turn a recipe on and adjust its settings (delay, message text).
- Customers who have not written in 24 hours can only get an approved WhatsApp template. Write its name under the message; its variables follow the order used in your text.
- **Credentials & API keys → WhatsApp templates** shows Meta's status for each template. Press **Check with Meta** before you rely on one. It needs the WhatsApp Business account ID, and it changes nothing at Meta.
- The run history shows each message. **Accepted** means WhatsApp or the SMS company took it; **Delivered** means it arrived. Tick **Only problems** to see what failed.
- **Try again** sends a failed one. If SATURN is not sure it went out, it warns you first that the customer may get it twice.
- Without a messaging connection, messages wait and then end as "no channel".
- A **volume cap** prevents sending too many messages per hour.

---

## 11. Administration

### Users
Invite a person by email, choose a role, and deactivate them when they leave. You can't remove the last owner.

### Settings
Business profile, currency, time zone, shipping cutoff, approval thresholds, confirmation follow-up timing.

### Audit log
Every change: who, what, when, before and after. Filter by person, object or action. It can't be edited.

### API keys
Create keys for other systems such as n8n or your own scripts.
1. Choose a name and **scopes** (e.g. `products:read`, `orders:write`).
2. The key is shown **once**; copy it immediately.
3. Revoke it at any time.

Send it in the `X-API-Key` header.

### Integrations / Connections
See the next section.

---

## 12. Integrations: connecting everything

There are two pages:
- **Integrations**: your **store** (Shopify) and **courier** (Bosta).
- **Connections**: the credentials center for messaging, payments, other stores, AI and custom APIs. Each connection has a **Test** button and a status (connected, failed or saved).

All secrets are **encrypted** before they are stored. The server needs `OPERIX_SECRETS_KEY` set (see 12.12). Secrets are never shown again after saving; only the last characters are displayed.

### 12.1 Shopify
**What you get:** orders flow into Operix automatically; products, prices and stock sync both ways.

**Step 1 — get access from Shopify.** Choose one option:
- **Option A: custom app token (simplest).** In Shopify admin, go to *Settings → Apps and sales channels → Develop apps → Create an app*.
  1. Grant the Admin API scopes `read_orders`, `read_products`, `write_products`, `read_inventory`, `write_inventory` and `read_customers`.
  2. Install the app and copy the **Admin API access token** (`shpat_…`).
- **Option B: Dev Dashboard app.** Create an app in the Shopify Dev Dashboard and copy its **Client ID** and **Client secret**. Operix gets short-lived tokens on its own.

**Step 2 — connect in Operix.**
1. Go to **Integrations → Shopify**.
2. Enter your store domain (`your-store.myshopify.com`).
3. Choose the auth type (*Access token* or *Dev Dashboard*) and paste the credentials.
4. Click **Save**, then **Test connection**. You should see your shop name.

**Step 3 — receive orders (webhook).**
1. Copy the **webhook URL** shown on the page (`https://<your-api>/v1/webhooks/shopify/<tenant>/orders`) and the **webhook secret**.
2. In Shopify, go to *Settings → Notifications → Webhooks → Create webhook*: event **Order creation** (add **Order update** too), format JSON, and the URL above.
3. Shopify signs every call; Operix rejects any call whose signature doesn't match.

**Step 4 — products.**
- **Sync products** imports or reconciles all products. It's safe to run again: nothing changes if nothing changed.
- **Backfill orders** imports past orders.
- **Imports** lists failed imports with the reason and a **Retry** button. Order staff see the same orders from the Orders page.
- Editing a product in Operix pushes it to Shopify automatically.

### 12.2 Bosta (courier)
1. In Bosta's dashboard, go to *Settings → API* and create an API key.
2. In Operix, go to **Integrations → Bosta**, paste the key and save.
3. **Tracking webhook**: in Bosta, set the webhook URL to `https://<your-api>/v1/webhooks/bosta/<tenant>` with the secret shown in Operix.

Shipments then update automatically: picked up, out for delivery, delivered, refused. A background sync also runs every few minutes as a safety net. Use **Sync now** to refresh immediately.

Other carriers (J&T, Posta) use the same pattern at `/v1/webhooks/carriers/<carrier>/<tenant>`.

### 12.3 WhatsApp Cloud (Meta)
Used for: COD confirmations, follow-ups, recipes, the morning report, and support tickets.

1. In **Meta for Developers**, create an app, add **WhatsApp**, and note:
   - the **Phone number ID** and **WhatsApp Business Account ID**;
   - a **permanent access token** (system user);
   - the **App secret** (*App settings → Basic*).
2. In Operix, go to **Connections → WhatsApp Cloud** and fill these in.
   - Type a **Verify token** of your own: a generated one can't be read afterwards.
   - Save, then **Test**.
3. Copy the **webhook URL** that Operix shows (`https://<your-api>/v1/webhooks/connections/<id>`) and the verify token.
4. In Meta, go to *WhatsApp → Configuration → Webhook*. Paste the URL and verify token, click **Verify**, then subscribe to **messages**.
5. Incoming replies are checked against your App secret. Replies to confirmation messages are matched to orders; other messages open support tickets.

Message templates must be approved by Meta before you can start a conversation with a customer.

The details, and what each warning means: `docs/integrations/whatsapp-cloud.md`.

### 12.3b WhatsApp through your own gateway (OpenWA)
Not an official service: WhatsApp can block the number. Use a number you can afford to lose.

1. Someone technical sets up the OpenWA server (`docs/integrations/openwa.md`) and gives you its address, session ID and key.
2. **Connections → WhatsApp through your own gateway**: enter them and a secret of your own, save, and give the webhook address back to them.
3. In the WhatsApp card press **Link the phone** and scan the code with WhatsApp → Linked devices.
4. Choose OpenWA as the one that carries the messages. Customers will get them from that number.

If the card says the phone was logged out, scan again soon: order questions wait, automations try for some hours, and what a person writes in the Inbox fails at once.

Answer customers from the Inbox and not on the phone itself. SATURN does not see what is typed there, and could take the answer to it for the answer to an order question.

### 12.4 Twilio SMS
**Connections → Twilio SMS**: enter the Account SID, Auth token and sending number. SMS is used as a fallback channel for confirmations and alerts.

### 12.5 Email (SMTP)
**Connections → SMTP**: enter the host, port, username, password (an app password for Gmail or Outlook) and the "from" address. Click **Test**; Operix verifies the login. Email is used for the morning report, alerts and support replies.

### 12.6 Telegram
1. In Telegram, talk to **@BotFather**, send `/newbot` and copy the **bot token**.
2. Add the bot to your team group and send it a message.
3. **Connections → Telegram**: paste the token and the **chat ID**, then **Test**.

Telegram is used for the morning report and team alerts.

### 12.7 Paymob (online payments)
**Connections → Paymob**: enter the API key, integration ID and **HMAC secret**. Set the callback URL in Paymob to the webhook URL shown. Paid orders are marked prepaid and skip the COD confirmation.

### 12.8 Salla and EasyOrders (other stores)
1. **Connections → Salla** (or **EasyOrders**): enter the credentials and save. The page shows a **webhook URL** and **webhook secret**.
2. In the Salla Partners app, or in EasyOrders → *Integrations → Webhooks*, paste the URL and secret, and subscribe to order created and order updated.
3. Orders arrive in Operix tagged with their channel and go through the same checks as Shopify orders. A signature that doesn't match is rejected.

### 12.9 Outbound webhooks (SATURN → your systems)
**Not available yet.** SATURN does not send webhooks, and refuses to save a subscription so nobody waits for one. For messages to other systems use the morning report or the n8n workflows that ask SATURN for data (12.12).

### 12.10 Claude (AI)
- **Connections → Anthropic**: paste an API key.
- SATURN uses it to draft replies, summarise tickets and classify leads.
- AI suggestions are always shown for a person to approve. Nothing is sent to customers automatically.

### 12.11 Custom HTTP API
**Connections → Custom HTTP**, for any other system:
1. Set the base URL, the auth header name and the header value.
2. Use **Test** to call it.
3. Recipes and webhooks can then use the connection by name.

### 12.12 n8n templates
Ready-to-import workflows are in `saturn/automations/n8n/`:

| File | What it does |
|---|---|
| `01-shopify-change-to-erp.json` | Shopify product created, updated or deleted → full product sync |
| `02-erp-change-to-shopify.json` | Pushes one Operix product to Shopify |
| `03-scheduled-full-sync.json` | Full reconcile every 6 hours (safety net) |
| `04-chat-to-lead.json` | Your chat tool → new lead in Operix (auto-routed) |
| `05-overdue-problem-to-telegram.json` | `exception.overdue` webhook → Telegram |
| `06-daily-stalled-work-to-telegram.json` | Workdays 09:00 → stalled leads report to Telegram |

**Setup:**
1. In n8n, go to *Workflows → Import from file*.
2. Set the n8n variables: `ERP_API_URL`, `ERP_API_KEY` (an API key from Admin → API keys with the needed scopes), plus `SHOPIFY_WEBHOOK_TOKEN`, `CHAT_WEBHOOK_TOKEN`, `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` as each workflow needs.
3. Pick your SMTP credential in the alert nodes.
4. Activate the workflows.

Full details are in `automations/n8n/README.md`.

### 12.13 Server settings (for whoever runs Operix)

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection (Supabase or any Postgres) |
| `REDIS_URL` | Background jobs and queues |
| `OPERIX_SECRETS_KEY` | Encrypts all saved credentials. **Back it up**: without it, saved secrets can't be read. To rotate it, put the old key in `OPERIX_SECRETS_KEY_PREVIOUS`. |
| `APPROVAL_THRESHOLD_MINOR`, `REFUND_APPROVAL_THRESHOLD_MINOR`, `PO_APPROVAL_THRESHOLD_MINOR` | Amounts (in minor units, e.g. piasters) above which approval is required |
| `CONFIRMATION_FOLLOWUP_HOURS`, `CONFIRMATION_MAX_SENDS` | COD follow-up timing and number of sends |
| `LEAD_RESPONSE_MINUTES` | How long before an unanswered lead is reassigned |
| `VOLUME_CAP_PER_HOUR` | Maximum automatic messages per hour |
| `BOSTA_SYNC_MINUTES` | How often to poll the courier |
| `DIGEST_DISABLED`, `RECIPES_DISABLED` | Turn off the morning report or recipes |

Database changes are applied with `pnpm db:migrate:operix`.

---

## 13. How the pieces fit together

**A COD order from Shopify, end to end:**

1. The customer orders on Shopify; the webhook brings the order into **Orders**.
2. **Automatic checks** run. If stock is short at one location, Operix tries the next. A problem goes to **Exceptions**.
3. Stock is **reserved**; the order appears in **Confirmations**, and WhatsApp asks the customer to confirm.
4. The customer replies "yes" and the order is **confirmed**.
5. The **Warehouse** picks and packs it (scan-checked) and hands it over.
6. In **To ship**, a Bosta shipment is created; tracking updates come in by webhook (see **Delivery**).
7. It's delivered and the customer gets a thank-you (a **recipe**). The courier settlement is uploaded and the cash is matched in **Money**.
8. If it's refused or returned, it goes to **Returns**, gets inspected, and the stock goes back.
9. Everything is recorded in the **Audit log** and summarised in tomorrow's **Morning report**.

**A purchase, end to end:**
Reorder suggestion → PO (approval if large) → send to supplier → receive at a location (waiting for a shelf) → scan SKU and shelf → release → available to sell.

**A B2B sale:**
Lead (from chat or by hand) → routed to a rep → quote → approval if discounted → sent → accepted → order → normal fulfillment.

---

## 14. Troubleshooting

| You see | What to do |
|---|---|
| "Not available to you" | Your role doesn't include this page; ask the owner |
| Order stuck **on hold** | Open **Exceptions**, read the reason, fix it (address, stock, risk) and resolve |
| Confirmation shows **simulated** | WhatsApp isn't connected (Connections → WhatsApp Cloud) |
| To ship says courier not connected | Connect Bosta (Integrations → Bosta) |
| Reorder suggestions empty | Link products to a supplier (Purchasing → Suppliers → Link products) |
| Profit shows "missing cost" | Add unit costs (Money → Costs) |
| Packing scan refused for a correct item | The product may have no barcode; scan its SKU label instead |
| Shopify orders not arriving | Check the webhook URL and secret in Shopify, then **Imports** for failed ones and **Retry** |
| Connection test fails | Re-check the credentials; the message shows the provider's own error |
| Saved credentials stopped working after a server move | `OPERIX_SECRETS_KEY` must be the same as before |

---

## Tags, views, alerts and problems

- **Tags:** on Orders, tag one order or many, then filter by tag. Managers keep the list of tags.
- **Saved views:** save the filters you use often. Managers can share a view with the team.
- **Alerts → checks:** choose which numbers SATURN watches and their limits. It looks every 10 minutes. Alerts appear on the Alerts page; no message is sent.
- **Exceptions → waiting for:** say whom a problem waits for, and filter by it. The time limit keeps running.
- **Can't pack it** (Warehouse): report a missing, damaged or wrong item. A problem opens on the order; the order and its stock do not change.
