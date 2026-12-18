# SATURN — three visual directions (v2 art direction)

Context: SATURN is the daily operating console of an Egyptian Shopify fashion
brand (orders, COD, Bosta delivery, stock, a small factory). The owner uses it
for hours a day, in Arabic and English. v1 (Dec 2026) kept a saturated green
(#006b3f) + gold on near-white and read as a "tidy Tailwind admin". The owner
rejected it as not different enough. Brand assets: a planet-ring logo, the
name SATURN, a green that the store already associates with the product.

Data the console really has (no invented numbers): daily revenue/units/orders
for any window (so current vs previous period overlays are real), order counts
per status, late orders, COD owed, failed deliveries, low stock, open tickets,
sync health, top products, profit chain, governorates.

---

## Direction A — "Graphite & Jade" (premium graphite)

- **Palette**: canvas #F4F3EF (warm stone), surface #FFFFFF, sunken #ECEBE6,
  sidebar #15181A (graphite), ink #16191B / #4A5054 / #6E7479, borders
  #E2E0DA, brand jade #0F7B5F (hover #0B654E, tint #E3F1EC), accent saturn
  amber #C8913A used only for the ring/active marker and "attention".
  Status: success #2F7D4F, warning #B7791F, error #C0392B, info #3B6EA5.
  Chart: jade #0F7B5F, slate #8A9399 (previous period, dashed), amber #C8913A,
  steel blue #4F7CAC, plum #8E5A86, sand #B9A27A.
- **Background**: warm stone canvas, white panels, a single sunken band behind
  the hero chart. No gradients except one 6% jade wash under the area line.
- **Sidebar**: graphite, icon + label, section labels in small caps, active item
  = lighter graphite pill + jade 2px rail that slides between items.
- **Dashboard grid**: 12 columns, 24px gutters, max 1440. Row 1: hero "Revenue"
  panel (span 8, big number + area chart current vs previous dashed) + "Today"
  stack (span 4: attention list). Row 2: 4 compact KPI tiles (3 each) with
  sparklines + deltas. Row 3: Orders pipeline (span 7) + Top products (span 5).
  Row 4: Latest orders table (span 8) + Quick actions (span 4).
- **KPIs**: label, 28px tabular figure, delta chip (▲ 12.4%) + "vs prev 30 days",
  56px sparkline in jade.
- **Charts**: smooth monotone area with gradient fill, dashed previous period,
  crosshair + tooltip card, axis labels in muted ink, gridlines #ECEBE6.
- **Cards**: 3 tiers: hero (no border, white, 16px radius, faint 1px shadow),
  standard (1px border, 12px radius), sunken (stone fill, no border) for
  secondary info, alert (left 3px amber/red rail).
- **Type**: Inter Display-ish (Inter with tight tracking -0.02em on figures),
  IBM Plex Sans Arabic; body 14/22, numbers tabular.
- **Motion**: 160–220ms, ease-out(0.2,0.8,0.2,1); panels rise 6px+fade in a
  40ms stagger on first load; numbers count up once; chart line draws in;
  sliding nav rail; menus scale from 0.98.
- **Personality**: calm, expensive, financial-grade. Mercury/Ramp register.

## Direction B — "Ivory Editorial"

- **Palette**: ivory #FAF7F0, surface #FFFDF8, ink #1E1B16, warm gray #77716A,
  borders #E8E1D4, brand deep ink-blue #2D4A7A, accent terracotta #B5553A.
  Light sidebar (ivory) with ink text.
- **Dashboard**: editorial headline ("Tuesday — EGP 48,200 so far"), large serif
  numerals (Source Serif) for headline figures, thin rules instead of cards.
- **Charts**: hairline strokes, small multiples.
- **Motion**: minimal, fades only.
- **Personality**: magazine-like, warm, but serif numerals and light sidebar
  lower density and drop the existing green identity entirely.

## Direction C — "Night Navy Enterprise"

- **Palette**: canvas #F3F5F9 (cool), surface #FFFFFF, sidebar navy #0E1A2B,
  brand blue #2563EB-ish softened to #3B6FD8, cyan accent #2AA7B8.
- **Dashboard**: dense 4-up KPI row then two charts, Salesforce-like.
- **Motion**: snappy 120ms.
- **Personality**: safe enterprise; looks like every B2B SaaS; abandons the
  brand green; cool palette is tiring under warm office light.

---

Recommendation going in: A, keeping the green identity but moving it from a
saturated grass green to a deeper jade, moving the shell from green to
graphite so the brand colour becomes a meaningful accent rather than wallpaper.
