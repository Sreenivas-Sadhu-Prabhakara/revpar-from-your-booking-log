# RevPAR from your booking log

Load a hotel or homestay booking CSV and read **occupancy, ADR, RevPAR, channel mix and
month-by-month seasonality** — entirely in your browser, with every definition stated on the page.

Live tool: <https://sreenivas-sadhu-prabhakara.github.io/revpar-from-your-booking-log/>

Part of **[Open MSME](https://sreenivas-sadhu-prabhakara.github.io/openmsme/)** — open-source
software for micro and small businesses in India and the Philippines.

## What it does

Small hotels keep a booking spreadsheet and never turn it into performance figures. The spreadsheet
already holds everything the figures need; what is missing is an engine that treats a stay correctly.

Everything here is built from **room-nights**. A stay is expanded into the nights it actually
occupies — check-in to the night before check-out — and its room revenue is spread across those
nights. A five-night stay from 29 January to 3 February puts three nights in January and two in
February. Counting that stay on its booking or check-in date, which is the usual spreadsheet
shortcut and the most common error in small-hotel reporting, would hand February's two nights to
January and make a shoulder month look full.

From those room-nights it reports, for the whole period and for every calendar month in it:

- **Occupancy** — room-nights sold ÷ room-nights available, with out-of-order rooms in or out of the
  denominator as a visible setting
- **ADR** — *room* revenue ÷ room-nights sold, with a loud warning when the revenue column you
  mapped contains tax or non-room revenue, because that inflates ADR
- **RevPAR** — room revenue ÷ room-nights available
- **Channel mix** — room-nights, share, ADR and revenue per channel
- **Seasonality** — the month-by-month table, with partial months at the edges marked as partial

It also runs the identity **RevPAR = occupancy × ADR** as a live self-check and shows a warning when
a dataset makes it fail, because that means the inputs disagree with each other.

## Who it's for

Small hotels, guesthouses, resorts and homestays in India and the Philippines that keep bookings in
a spreadsheet — typically 3 to 40 rooms, no property management system, no revenue manager. Also
useful to an accountant or a lender who has been handed a booking log and asked what it means.

## The rules it implements

There is **no statutory rule** behind these figures. Occupancy, ADR and RevPAR are industry
convention, not law, and hotels differ on the edges — which is exactly why this tool states every
definition on the page and makes every contested choice yours. These are the definitions it uses,
and the only ones it uses.

| Term | Definition as implemented | The choice it hides, made explicit |
|---|---|---|
| Room-night | One room, occupied for one night. Check-in to the night before check-out. A booking for 3 rooms over 2 nights is 6 room-nights. | The check-out night is **not** a room-night. |
| Room-nights sold | Room-nights counted on the night occupied, never on the booking date. | Complimentary nights are inside this figure **only if** you map that status to "counts as occupied". |
| Room-nights available | Rooms in inventory × nights in the period. | Out-of-order nights are **in** the denominator by default; one checkbox removes them. Say which basis you used when quoting occupancy. |
| Occupancy | Room-nights sold ÷ room-nights available. | — |
| ADR | **Room** revenue ÷ room-nights sold. | You declare what the revenue column holds. Food, beverage, extras and (by default) tax are excluded, or ADR is not ADR. |
| RevPAR | Room revenue ÷ room-nights **available**. | Penalised by empty rooms — that is the point of it. |
| The identity | RevPAR = occupancy × ADR, always. Recomputed from the published occupancy and ADR on every period; a gap over one paisa or centavo is shown as a warning. | A failure means the inputs disagree, not that the maths is wrong. |
| Day use | A same-day check-in and check-out occupies no night. Counted and its revenue reported **separately**. | Never counted as one room-night — that would overstate occupancy and distort ADR. |
| Cancellations and no-shows | Whatever you map them to. | The tool refuses to compute anything until **every** status in your file has been told how it counts. There is no silent default. |

Rounding, stated and tested: ADR and RevPAR round **half-up, away from zero**, to the minor unit.
A stay's revenue is spread as `floor(total ÷ nights)` per night with the remaining paise or centavos
added to the **last night**, so the nightly amounts sum back to the booking total exactly.
Money is held as a whole number of paise or centavos (BigInt) and never passes through a binary float.

Availability is counted over the window your file covers — the first night to the last night in the
log, not whole calendar months. A file that stops on the 10th would otherwise report a
catastrophic-looking month that never happened. Edge months are marked *partial*.

## Install and run

There is nothing to install. The whole tool is `index.html` plus `assets/`.

```sh
git clone https://github.com/Sreenivas-Sadhu-Prabhakara/revpar-from-your-booking-log.git
cd revpar-from-your-booking-log
python3 -m http.server 8000        # or open index.html directly
```

Then open <http://127.0.0.1:8000/>, click **Load a worked example** to see it run on made-up data,
or **Choose a CSV file** for your own log.

Your CSV needs a check-in date, a check-out date (or a nights count) and the room revenue for each
stay. Rooms, booking status and channel columns are optional and add detail. Column names do not
matter — you map them in step 2.

Tests (the whole engine is pure and runs under Node, no dependencies):

```sh
node --test
```

## Privacy

A booking log holds guest names and the rates they paid. This tool never reads a name column —
there is no role to map one to — and it makes **no network call of any kind**.

- The file is read in your browser with `FileReader`. There is no server, no account and no upload.
- The page's Content-Security-Policy sets `connect-src 'none'`, so a request could not be made even
  by accident, and `script-src 'self'` so no third-party code can run.
- Nothing is written to disk and nothing is remembered between visits — reloading clears everything.
  The only thing stored is your light/dark theme choice.
- Your CSV never leaves the folder you keep it in. Who can read it is exactly who can read that
  folder on that machine; this tool adds no copy of it anywhere.

## Scope and accuracy — what it does **not** do

- **No forecasting, pace or pick-up.** It reports nights already in your log, not future demand.
- **No market benchmark or competitive set.** There is no "your occupancy vs the market" figure,
  because there is no market data in your file.
- **No segment, rate-plan, group or contract analysis**, no commission or net-rate calculation, no
  budget variance, no multi-property roll-up, no length-of-stay or lead-time report.
- **Not accounting-grade.** It is not revenue recognition and is not a substitute for your books.
- **It does not repair your data.** A row whose field count differs from the header is rejected with
  both counts and the row quoted back, never padded or truncated — a stray comma that shifts columns
  produces plausible-looking rubbish, which is far worse than an error. Ambiguous dates like
  `05/06/2026` are refused until you state the order; the tool will not guess. While any row is
  rejected you see no figures at all, unless you explicitly exclude the rejected rows, and then
  every figure on the page is stamped **PARTIAL**.
- **It shows nothing rather than something wrong.** With no file, an unreadable file, or a setting
  still unanswered, the page says so. It never shows 0% occupancy, which would read as a real — and
  very bad — month.
- **The figures are only as good as the log.** Room count, status mapping and which revenue column
  you chose each move every number on the page. Check all three before quoting a figure to a bank,
  an OTA or an investor.

## Licence

MIT. See [LICENSE](LICENSE).
