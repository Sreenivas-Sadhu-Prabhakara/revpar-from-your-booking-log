"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("../assets/revpar.js");

const day = (iso) => R.daysFromCivil(+iso.slice(0, 4), +iso.slice(5, 7), +iso.slice(8, 10));
const M = (major) => BigInt(Math.round(major * 100));

// A booking as readBookings would produce it, for engine-level tests.
const stay = (inIso, outIso, revenueMajor, over) => Object.assign({
  line: 0, inDay: day(inIso), outDay: day(outIso),
  nights: day(outIso) - day(inIso), rooms: 1,
  revenueMinor: M(revenueMajor), category: "sold", channel: "Direct", raw: ""
}, over || {});

/* ================= calendar: no Date object, so no timezone can move a night ======== */

test("civil date round-trips, including leap day and year ends", () => {
  ["2026-01-01", "2024-02-29", "2026-02-28", "2025-12-31", "2026-03-01", "2100-02-28"].forEach((iso) => {
    assert.equal(R.isoOfDay(day(iso)), iso);
  });
  assert.equal(R.daysInMonth(2024, 2), 29);
  assert.equal(R.daysInMonth(2026, 2), 28);
  assert.equal(R.daysInMonth(2100, 2), 28);   // century non-leap
  assert.equal(R.daysInMonth(2000, 2), 29);
  assert.equal(day("2026-01-02") - day("2026-01-01"), 1);
});

/* ================= room-nights: the whole engine rests on this ===================== */

test("a one-night stay occupies exactly its check-in date", () => {
  const n = R.spreadNights(stay("2026-04-10", "2026-04-11", 3000));
  assert.equal(n.length, 1);
  assert.equal(R.isoOfDay(n[0].day), "2026-04-10");
  assert.equal(n[0].revenueMinor, M(3000));
});

test("same-day check-in and check-out occupies NO night and is never counted as one", () => {
  const b = stay("2026-04-10", "2026-04-10", 1200);
  assert.equal(b.nights, 0);
  assert.deepEqual(R.spreadNights(b), []);
  // ...and the day-use revenue is reported, not silently folded into ADR.
  const agg = R.aggregate([b, stay("2026-04-10", "2026-04-11", 3000)], { rooms: 1, currency: "INR" });
  assert.equal(agg.dayUse.count, 1);
  assert.equal(agg.dayUse.revenueMinor, M(1200));
  assert.equal(agg.total.soldNights, 1);
  assert.equal(agg.total.roomRevenueMinor, M(3000), "day-use revenue must not enter ADR");
});

test("a stay crossing a MONTH end is split across both months, not counted on the booking date", () => {
  // 29 Jan -> 3 Feb = 5 nights: 29,30,31 Jan (3) + 1,2 Feb (2)
  const b = stay("2026-01-29", "2026-02-03", 25000);
  assert.equal(b.nights, 5);
  const agg = R.aggregate([b], { rooms: 1, currency: "INR" });
  assert.deepEqual(agg.months.map((m) => [m.key, m.paidNights]), [["2026-01", 3], ["2026-02", 2]]);
  assert.equal(agg.months[0].roomRevenueMinor, M(15000));
  assert.equal(agg.months[1].roomRevenueMinor, M(10000));
  assert.equal(agg.months[0].roomRevenueMinor + agg.months[1].roomRevenueMinor, M(25000));
});

test("a stay crossing a YEAR end lands in both years", () => {
  const b = stay("2025-12-30", "2026-01-02", 9000);   // 30, 31 Dec + 1 Jan
  const agg = R.aggregate([b], { rooms: 1, currency: "INR" });
  assert.deepEqual(agg.months.map((m) => [m.key, m.paidNights]), [["2025-12", 2], ["2026-01", 1]]);
  assert.equal(agg.months[0].roomRevenueMinor, M(6000));
  assert.equal(agg.months[1].roomRevenueMinor, M(3000));
});

test("a long stay spanning a whole month appears in three months", () => {
  const agg = R.aggregate([stay("2026-01-20", "2026-03-05", 44000)], { rooms: 1, currency: "INR" });
  assert.deepEqual(agg.months.map((m) => [m.key, m.paidNights]), [["2026-01", 12], ["2026-02", 28], ["2026-03", 4]]);
  assert.equal(agg.months.reduce((t, m) => t + m.paidNights, 0), 44);
});

test("nightly revenue sums back to the booking total exactly; the remainder is on the last night", () => {
  const b = stay("2026-05-01", "2026-05-04", 100);     // 10000 paise over 3 nights
  const n = R.spreadNights(b);
  assert.deepEqual(n.map((x) => x.revenueMinor), [3333n, 3333n, 3334n]);
  assert.equal(n.reduce((t, x) => t + x.revenueMinor, 0n), M(100));
});

test("a multi-room booking contributes rooms x nights, and its revenue is not multiplied again", () => {
  const agg = R.aggregate([stay("2026-06-01", "2026-06-03", 12000, { rooms: 3 })], { rooms: 5, currency: "INR" });
  assert.equal(agg.total.soldNights, 6);
  assert.equal(agg.total.roomRevenueMinor, M(12000));
  assert.equal(agg.total.adrMinor, M(2000));           // 12000 / 6 room-nights
});

/* ================= the metric definitions ========================================= */

test("occupancy, ADR and RevPAR follow the stated definitions", () => {
  // 10 rooms, the file covers 2026-04-01..2026-04-30 => 300 room-nights available.
  const bookings = [
    stay("2026-04-01", "2026-04-11", 30000),           // 10 nights
    stay("2026-04-05", "2026-04-15", 50000),           // 10 nights
    stay("2026-04-20", "2026-04-21", 4000),            //  1 night
    stay("2026-04-30", "2026-05-01", 4000)             //  1 night (extends the window)
  ];
  const agg = R.aggregate(bookings, { rooms: 10, currency: "INR" });
  const apr = agg.months[0];
  assert.equal(apr.key, "2026-04");
  assert.equal(apr.soldNights, 22);
  assert.equal(apr.grossAvailableNights, 300);
  assert.equal(apr.occupancyPct, 7.3);                 // 22/300
  assert.equal(apr.adrMinor, M(4000));                 // 88000 / 22
  assert.equal(apr.revparMinor, roundRef(M(88000), 300n));
  assert.ok(apr.identity.ok, apr.identity.reasons.join(" "));
});

function roundRef(num, den) { const q = num / den; return (num % den) * 2n >= den ? q + 1n : q; }

test("ADR and RevPAR round half-up to the minor unit", () => {
  assert.equal(R.roundHalfUp(5n, 2n), 3n);             // 2.5 -> 3
  assert.equal(R.roundHalfUp(7n, 2n), 4n);             // 3.5 -> 4
  assert.equal(R.roundHalfUp(4n, 2n), 2n);
  assert.equal(R.roundHalfUp(-5n, 2n), -3n);           // away from zero
  assert.equal(R.roundHalfUp(1n, 3n), 0n);
  assert.equal(R.roundHalfUp(5n, 0n), null, "a zero denominator is 'not computable', never Infinity");
  assert.equal(R.roundHalfUp(5n, -3n), null);
});

test("the period ADR is total revenue / total room-nights, not the mean of the monthly ADRs", () => {
  const agg = R.aggregate([
    stay("2026-01-01", "2026-01-02", 10000),           // Jan: 1 night at 10000
    stay("2026-02-01", "2026-02-11", 20000)            // Feb: 10 nights at 2000
  ], { rooms: 1, currency: "INR" });
  assert.equal(agg.months[0].adrMinor, M(10000));
  assert.equal(agg.months[1].adrMinor, M(2000));
  assert.equal(agg.total.adrMinor, roundRef(M(30000), 11n));   // 2727.27, not 6000
  assert.notEqual(agg.total.adrMinor, M(6000));
});

/* ================= the identity as a self-check =================================== */

test("RevPAR equals occupancy x ADR on consistent data, in every month", () => {
  const agg = R.aggregate([
    stay("2026-07-02", "2026-07-09", 21350),
    stay("2026-07-14", "2026-07-17", 9900),
    stay("2026-07-28", "2026-08-04", 24500),
    stay("2026-08-11", "2026-08-13", 7777)
  ], { rooms: 4, currency: "INR" });
  agg.months.concat([agg.total]).forEach((m) => {
    assert.ok(m.identity.ok, m.label + ": " + m.identity.reasons.join(" "));
    const recomputed = R.roundHalfUp(BigInt(m.soldNights) * m.adrMinor, BigInt(m.availableNights));
    assert.ok(m.revparMinor - recomputed <= 1n && recomputed - m.revparMinor <= 1n,
      m.label + ": RevPAR " + m.revparMinor + " vs occ x ADR " + recomputed);
  });
});

test("the identity check CATCHES a figure that no longer agrees with the others", () => {
  const agg = R.aggregate([stay("2026-07-01", "2026-07-11", 30000)], { rooms: 4, currency: "INR" });
  const m = agg.months[0];
  assert.ok(m.identity.ok);
  const tampered = Object.assign({}, m, { revparMinor: m.revparMinor + 500n });
  const check = R.checkIdentity(tampered, "INR");
  assert.equal(check.ok, false);
  assert.match(check.reasons.join(" "), /does not equal occupancy x ADR/);
});

test("revenue with zero room-nights sold is reported as inputs disagreeing, not as ADR 0", () => {
  const check = R.checkIdentity({ soldNights: 0, availableNights: 30, roomRevenueMinor: M(5000), adrMinor: null, revparMinor: R.roundHalfUp(M(5000), 30n) }, "INR");
  assert.equal(check.ok, false);
  assert.match(check.reasons.join(" "), /zero room-nights sold/);
});

test("occupancy over 100% is flagged rather than published quietly", () => {
  // 1 room, two overlapping bookings: 2 room-nights sold against 1 available.
  const agg = R.aggregate([
    stay("2026-09-01", "2026-09-02", 3000),
    stay("2026-09-01", "2026-09-02", 3200)
  ], { rooms: 1, currency: "INR" });
  assert.equal(agg.total.soldNights, 2);
  assert.equal(agg.total.availableNights, 1);
  assert.equal(agg.total.identity.ok, false);
  assert.match(agg.total.identity.reasons.join(" "), /over 100%/);
});

/* ================= cancellations, no-shows, comps, out-of-order ==================== */

test("each status category moves the numbers in its stated way", () => {
  const base = { rooms: 2, currency: "INR" };
  const nights = (c) => R.aggregate([
    stay("2026-03-01", "2026-03-06", 10000),
    stay("2026-03-02", "2026-03-04", 4000, { category: c })
  ], base).total;

  const sold = nights("sold");
  assert.equal(sold.soldNights, 7);
  assert.equal(sold.roomRevenueMinor, M(14000));

  const comp = nights("comp");                       // occupied, zero revenue -> ADR falls
  assert.equal(comp.soldNights, 7);
  assert.equal(comp.compNights, 2);
  assert.equal(comp.roomRevenueMinor, M(10000));
  assert.ok(comp.adrMinor < sold.adrMinor);

  const cancelled = nights("excluded");              // out of both numerator and revenue
  assert.equal(cancelled.soldNights, 5);
  assert.equal(cancelled.roomRevenueMinor, M(10000));
  assert.equal(cancelled.adrMinor, M(2000));

  const ooo = nights("ooo");                         // denominator only
  assert.equal(ooo.soldNights, 5);
  assert.equal(ooo.oooNights, 2);
  assert.equal(ooo.removedNights, 0, "not removed unless the operator asks");
});

test("out-of-order nights leave the denominator only when the setting says so", () => {
  const b = [stay("2026-03-01", "2026-03-06", 10000), stay("2026-03-01", "2026-03-06", 0, { category: "ooo" })];
  const keep = R.aggregate(b, { rooms: 2, currency: "INR", excludeOutOfOrder: false }).total;
  const drop = R.aggregate(b, { rooms: 2, currency: "INR", excludeOutOfOrder: true }).total;
  assert.equal(keep.availableNights, 10);
  assert.equal(drop.availableNights, 5);
  assert.ok(drop.occupancyPct > keep.occupancyPct);
  assert.equal(keep.occupancyPct, 50);
  assert.equal(drop.occupancyPct, 100);
});

/* ================= no file, no rooms, nothing measurable -> NO metrics ============= */

test("an unusable input yields no metrics at all — never 0% occupancy", () => {
  const noRooms = R.aggregate([stay("2026-01-01", "2026-01-02", 1000)], { rooms: 0, currency: "INR" });
  assert.equal(noRooms.ok, false);
  assert.equal(noRooms.total, null);
  assert.match(noRooms.reason, /how many rooms/);

  const noNights = R.aggregate([stay("2026-01-01", "2026-01-01", 1000)], { rooms: 5, currency: "INR" });
  assert.equal(noNights.ok, false);
  assert.equal(noNights.total, null);
  assert.match(noNights.reason, /occupies a night/);

  const empty = R.parseCsv("");
  assert.equal(empty.rows.length, 0);
  assert.ok(empty.errors.length > 0);
});

test("a month inside the window with no bookings is marked as such alongside its 0%", () => {
  const agg = R.aggregate([
    stay("2026-01-10", "2026-01-11", 2000),
    stay("2026-03-10", "2026-03-11", 2000)
  ], { rooms: 1, currency: "INR" });
  assert.equal(agg.months[1].key, "2026-02");
  assert.equal(agg.months[1].noBookings, true);
  assert.equal(agg.months[1].occupancyPct, 0);
  assert.equal(agg.months[0].partial, true, "an edge month covers only part of the calendar month");
  assert.equal(agg.months[1].partial, false);
});

/* ================= the CSV parser must refuse malformed rows loudly ================ */

const H = "Check-in,Check-out,Rooms,Room revenue,Status,Channel";

test("a quoted comma stays inside its field", () => {
  const p = R.parseCsv(H + '\n2026-01-01,2026-01-03,1,"1,234.50",Confirmed,"Booking.com, EU"\n');
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.rows[0].fields, ["2026-01-01", "2026-01-03", "1", "1,234.50", "Confirmed", "Booking.com, EU"]);
});

test("doubled quotes inside a quoted field become one quote", () => {
  const p = R.parseCsv('a,b\n"he said ""hi""",2\n');
  assert.deepEqual(p.errors, []);
  assert.equal(p.rows[0].fields[0], 'he said "hi"');
});

test("a SHORT row is refused with both field counts and the offending text quoted back", () => {
  const bad = "2026-01-01,2026-01-03,1,3000";
  const p = R.parseCsv(H + "\n" + bad + "\n");
  assert.equal(p.errors.length, 1);
  assert.equal(p.errors[0].kind, "fields");
  assert.equal(p.errors[0].line, 2);
  assert.match(p.errors[0].message, /4 fields, the header has 6/);
  assert.equal(p.errors[0].raw, bad);
});

test("a LONG row — the unquoted comma that silently shifts columns — is refused", () => {
  const bad = "2026-01-01,2026-01-03,1,3000,Confirmed,Agoda,Asia,extra";
  const p = R.parseCsv(H + "\n" + bad + "\n");
  assert.equal(p.errors.length, 1);
  assert.match(p.errors[0].message, /8 fields, the header has 6/);
  assert.match(p.errors[0].message, /wrapped in double quotes/);
  assert.equal(p.errors[0].raw, bad);
});

test("an unterminated quote is refused rather than swallowing the rest of the file", () => {
  const p = R.parseCsv('a,b\n"never closed,2\n3,4\n');
  assert.ok(p.errors.some((e) => e.kind === "quote" && /never closed/.test(e.message)));
});

test("a quote in the middle of an unquoted field is refused, not guessed", () => {
  const p = R.parseCsv('a,b\n12" pipe,2\n');
  assert.ok(p.errors.some((e) => e.kind === "quote"));
});

test("a BOM on the first header does not corrupt the first column name", () => {
  const p = R.parseCsv("﻿Check-in,Nights\n2026-01-01,2\n");
  assert.equal(p.header[0], "Check-in");
  assert.deepEqual(p.errors, []);
  assert.equal(p.header[0].charCodeAt(0), 67);
});

test("a blank or duplicated header name is refused: column mapping would be ambiguous", () => {
  assert.ok(R.parseCsv("a,,c\n1,2,3\n").errors.some((e) => e.kind === "header"));
  assert.ok(R.parseCsv("Rate,rate\n1,2\n").errors.some((e) => /more than once/.test(e.message)));
});

test("CRLF line endings and a trailing newline produce no phantom row", () => {
  const p = R.parseCsv("a,b\r\n1,2\r\n3,4\r\n");
  assert.deepEqual(p.errors, []);
  assert.equal(p.rows.length, 2);
});

/* ================= dates: formats read, ambiguity referred to the operator ========= */

test("unambiguous date formats are read without a setting", () => {
  const expect = day("2026-01-29");
  ["2026-01-29", "2026/01/29", "29 Jan 2026", "29-Jan-2026", "Jan 29, 2026", "January 29 2026", "29th Jan 2026"]
    .forEach((s) => assert.equal(R.parseDate(s, null), expect, s));
});

test("an ambiguous dd/mm vs mm/dd date is REFUSED until the operator states the order", () => {
  assert.throws(() => R.parseDate("05/06/2026", null), (e) => e.kind === "dateorder" && /will not guess/.test(e.message));
  assert.equal(R.parseDate("05/06/2026", "dmy"), day("2026-06-05"));
  assert.equal(R.parseDate("05/06/2026", "mdy"), day("2026-05-06"));
  assert.equal(R.parseDate("5-6-26", "dmy"), day("2026-06-05"));
});

test("an impossible date is named, with a hint that the order may be wrong", () => {
  assert.throws(() => R.parseDate("29/01/2026", "mdy"), (e) => /not 1-12/.test(e.message) && /day\/month\/year/.test(e.message));
  assert.throws(() => R.parseDate("2026-02-30", null), (e) => /does not exist in February 2026/.test(e.message));
  assert.throws(() => R.parseDate("", null), (e) => /blank/.test(e.message));
  assert.throws(() => R.parseDate("next tuesday", null), (e) => /Unrecognised date/.test(e.message));
  assert.doesNotThrow(() => R.parseDate("2024-02-29", null));
});

/* ================= money: symbols and separators read, garbage refused ============= */

test("currency symbols and thousands separators are read into exact minor units", () => {
  assert.equal(R.parseMoneyMinor("3000"), M(3000));
  assert.equal(R.parseMoneyMinor("1,234.50"), 123450n);
  assert.equal(R.parseMoneyMinor("₹1,234.50"), 123450n);
  assert.equal(R.parseMoneyMinor("₱ 1,234.5"), 123450n);
  assert.equal(R.parseMoneyMinor("Rs. 1,23,456.78"), 12345678n);   // Indian grouping
  assert.equal(R.parseMoneyMinor("1 234.50"), 123450n);            // space grouping
  assert.equal(R.parseMoneyMinor("1500/-"), 150000n);
  assert.equal(R.parseMoneyMinor("(250.00)"), -25000n);
  assert.equal(R.parseMoneyMinor("0"), 0n);
  assert.equal(R.parseMoneyMinor("0.07"), 7n);
});

test("an amount that cannot be read exactly is refused, never coerced to 0", () => {
  [["", /blank/], ["abc", /not a number/], ["12.345", /2 decimal places|at most 2/],
   ["1.2.3", /not digits|not a number/], ["12,3456", /comma group/], [",500", /cannot read as thousands/],
   ["1.234,56", /comma after the decimal/]].forEach(([s, re]) => {
    assert.throws(() => R.parseMoneyMinor(s), (e) => e.kind === "money" && re.test(e.message), JSON.stringify(s));
  });
});

test("money never passes through a binary float", () => {
  // 0.1 + 0.2 in minor units is exact; in floats it is not.
  assert.equal(R.parseMoneyMinor("0.10") + R.parseMoneyMinor("0.20"), R.parseMoneyMinor("0.30"));
  assert.equal(typeof R.parseMoneyMinor("1.00"), "bigint");
  assert.equal(R.formatMinor(12345678n, "INR"), "₹1,23,456.78");
  assert.equal(R.formatMinor(12345678n, "PHP"), "₱123,456.78");
  assert.equal(R.formatMinor(-5000n, "INR"), "-₹50.00");
  assert.equal(R.formatMinor(null, "INR"), "—");
});

/* ================= rows -> bookings: a bad row is named, never dropped quietly ===== */

const CSV = [
  "Check-in,Check-out,Rooms,Room revenue,Status,Channel",
  '2026-01-29,2026-02-03,1,"12,500.00",Checked out,Direct',
  "2026-02-01,2026-02-02,2,6400,Checked out,Agoda",
  "2026-02-10,2026-02-14,1,9000,Cancelled,Booking.com",
  "2026-02-11,2026-02-12,1,0,Complimentary,Direct",
  "2026-02-20,2026-02-20,1,1500,Checked out,Walk-in"
].join("\n") + "\n";

const MAP = { checkIn: "Check-in", checkOut: "Check-out", rooms: "Rooms", revenue: "Room revenue", status: "Status", channel: "Channel" };
const STATUSES = { "Checked out": "sold", "Cancelled": "excluded", "Complimentary": "comp" };

test("a realistic log reads end to end and the statuses do what the operator chose", () => {
  const p = R.parseCsv(CSV);
  assert.deepEqual(p.errors, []);
  assert.deepEqual(R.distinctValues(p, "Status"), ["Cancelled", "Checked out", "Complimentary"]);
  const got = R.readBookings(p, { map: MAP, dateOrder: null, statusMap: STATUSES });
  assert.deepEqual(got.rejects, []);
  assert.equal(got.bookings.length, 5);

  const agg = R.aggregate(got.bookings, { rooms: 6, currency: "INR", excludeOutOfOrder: false });
  assert.equal(agg.ok, true);
  assert.deepEqual(agg.months.map((m) => m.key), ["2026-01", "2026-02"]);
  assert.equal(agg.months[0].paidNights, 3);            // 29,30,31 Jan
  assert.equal(agg.months[1].paidNights, 4);            // 1,2 Feb from the split + 2 rooms x 1 night
  assert.equal(agg.months[1].compNights, 1);
  assert.equal(agg.excluded.count, 1);                 // the cancellation
  assert.equal(agg.dayUse.count, 1);                   // the same-day row
  assert.equal(agg.dayUse.revenueMinor, M(1500));
  assert.equal(agg.total.roomRevenueMinor, M(12500) + M(6400));
  agg.months.forEach((m) => assert.ok(m.identity.ok, m.label + ": " + m.identity.reasons.join(" ")));
});

test("an unmapped status stops the row loudly instead of counting it as sold", () => {
  const p = R.parseCsv(CSV);
  const got = R.readBookings(p, { map: MAP, dateOrder: null, statusMap: { "Checked out": "sold" } });
  assert.equal(got.rejects.length, 2);
  assert.ok(got.rejects.every((r) => r.kind === "status"));
  assert.match(got.rejects[0].message, /has not been told how to count/);
});

test("check-out before check-in, a bad night count and a silly stay are each refused by line", () => {
  const p = R.parseCsv("In,Out,Amount\n2026-01-05,2026-01-03,3000\n2026-01-05,2026-01-06,3000\n");
  const got = R.readBookings(p, { map: { checkIn: "In", checkOut: "Out", revenue: "Amount" }, dateOrder: null, statusMap: {} });
  assert.equal(got.bookings.length, 1);
  assert.equal(got.rejects.length, 1);
  assert.equal(got.rejects[0].line, 2);
  assert.match(got.rejects[0].message, /Check-out is before check-in/);

  const p2 = R.parseCsv("In,Nights,Amount\n2026-01-05,two,3000\n2026-01-05,900,3000\n");
  const got2 = R.readBookings(p2, { map: { checkIn: "In", nights: "Nights", revenue: "Amount" }, dateOrder: null, statusMap: {} });
  assert.equal(got2.bookings.length, 0);
  assert.match(got2.rejects[0].message, /not a whole number/);
  assert.match(got2.rejects[1].message, /at most 400/);
});

test("a missing required column is one configuration fault, not one fault per row", () => {
  const p = R.parseCsv("In,Out\n2026-01-05,2026-01-06\n2026-01-07,2026-01-08\n");
  const got = R.readBookings(p, { map: { checkIn: "In", checkOut: "Out" }, dateOrder: null, statusMap: {} });
  assert.equal(got.bookings.length, 0);
  assert.deepEqual(got.rejects, []);
  assert.match(got.configError, /room revenue/);
  assert.match(R.readBookings(p, { map: { revenue: "Out" } }).configError, /check-in date/);
});

test("a nights column is accepted when there is no check-out column", () => {
  const p = R.parseCsv("In,Nights,Amount\n2026-01-29,5,25000\n");
  const got = R.readBookings(p, { map: { checkIn: "In", nights: "Nights", revenue: "Amount" }, dateOrder: null, statusMap: {} });
  assert.deepEqual(got.rejects, []);
  assert.equal(got.bookings[0].nights, 5);
  assert.equal(R.isoOfDay(got.bookings[0].outDay), "2026-02-03");
});

test("rows already refused by the parser are not read a second time as bookings", () => {
  const p = R.parseCsv("In,Out,Amount\n2026-01-01,2026-01-02,1000\n2026-01-03,2026-01-04\n");
  assert.equal(p.errors.length, 1);
  const got = R.readBookings(p, { map: { checkIn: "In", checkOut: "Out", revenue: "Amount" }, dateOrder: null, statusMap: {} });
  assert.equal(got.bookings.length, 1);
  assert.deepEqual(got.rejects, []);
});

/* ================= channel mix ==================================================== */

test("channel mix counts room-nights, and a blank channel is named as not stated", () => {
  const p = R.parseCsv("In,Out,Amount,Source\n2026-05-01,2026-05-04,9000,Direct\n2026-05-02,2026-05-04,6000,Agoda\n2026-05-03,2026-05-04,3000,\n");
  const got = R.readBookings(p, { map: { checkIn: "In", checkOut: "Out", revenue: "Amount", channel: "Source" }, dateOrder: null, statusMap: {} });
  const agg = R.aggregate(got.bookings, { rooms: 3, currency: "INR" });
  assert.deepEqual(agg.channels.map((c) => [c.name, c.roomNights]), [["Direct", 3], ["Agoda", 2], ["(not stated)", 1]]);
  assert.equal(agg.channels[0].adrMinor, M(3000));
  assert.equal(agg.channels.reduce((t, c) => t + c.roomNights, 0), agg.total.soldNights);
});

/* ================= column-name suggestions are only suggestions ==================== */

test("suggest() proposes a column but never maps one by itself", () => {
  const header = ["Arrival", "Departure", "No of Rooms", "Room Revenue", "Booking Status", "Source"];
  assert.equal(R.suggest(header, "checkIn"), "Arrival");
  assert.equal(R.suggest(header, "checkOut"), "Departure");
  assert.equal(R.suggest(header, "rooms"), "No of Rooms");
  assert.equal(R.suggest(header, "revenue"), "Room Revenue");
  assert.equal(R.suggest(header, "status"), "Booking Status");
  assert.equal(R.suggest(header, "channel"), "Source");
  assert.equal(R.suggest(header, "nights"), "");
  assert.equal(R.suggest([], "checkIn"), "");
});
