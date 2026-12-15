/* RevPAR from your booking log — hotel performance engine. Pure: no DOM, no network, no I/O.

   WHY ROOM-NIGHTS, NOT BOOKINGS
   The single most common error in small-hotel reporting is counting a stay on its
   booking date. A 5-night stay that checks in on 29 January belongs to January for
   three nights and February for two. Every figure here is built from ROOM-NIGHTS:
   a stay is expanded into the nights it actually occupies (check-in .. check-out-1),
   its room revenue is spread across those nights, and months are accumulated from
   the nights. A stay crossing a month end or a year end therefore lands in both
   periods, in the right proportion, with no special case.

   THE NIGHT A STAY OCCUPIES
     check-in 2026-01-29, check-out 2026-02-03  ->  nights 29,30,31 Jan + 1,2 Feb = 5
     check-in and check-out on the same day      ->  0 nights (day use), reported
                                                    separately, never counted as 1

   METRIC DEFINITIONS (the definitions are the tool — they are also printed in the UI)
     occupancy = room-nights sold / room-nights available
     ADR       = ROOM revenue / room-nights sold      (non-room revenue excluded, or
                                                       ADR is inflated)
     RevPAR    = ROOM revenue / room-nights available
     identity  = RevPAR must equal occupancy x ADR. checkIdentity() recomputes RevPAR
                 from the published occupancy and ADR and flags any gap over one minor
                 unit, because a gap means the inputs disagree with each other.

   SCALES — money is never a binary float:
     ...Minor   integer paise / centavos (Rs 1,234.50 = 123450n), BigInt throughout
     nights, rooms, days: plain integer Numbers (counts)
   ROUNDING — stated here, in the UI and in the README, and tested:
     ADR and RevPAR round HALF-UP, away from zero, to the minor unit.
     A stay's revenue is spread as floor(total / nights) per night with the remaining
     minor units added to the LAST night of the stay, so the nightly amounts sum back
     to the booking total exactly, with no drift.

   FAILURE IS NEVER SILENT: a row that cannot be read is rejected by line number with
   the offending text quoted back; no metrics are produced while rejects stand unless
   the operator explicitly excludes them, and then every figure is stamped PARTIAL.

   Works as a browser global (window.RevPAR) and a CommonJS module. */
(function (root) {
  "use strict";

  var MAX_NIGHTS = 400;        // a plausible long stay; beyond this the dates are wrong
  var MAX_ROOMS = 500;         // rooms on one booking line
  var MAX_ROWS = 100000;       // refuse absurd files rather than hang the browser

  /* ---------------- integer arithmetic ---------------- */

  // Half-up, away from zero. den <= 0 yields null ("not computable"), never Infinity.
  function roundHalfUp(num, den) {
    if (den <= 0n) return null;
    var neg = num < 0n;
    var a = neg ? -num : num;
    var q = a / den;
    if ((a % den) * 2n >= den) q += 1n;
    return neg ? -q : q;
  }

  function isInt(n) { return typeof n === "number" && isFinite(n) && Math.floor(n) === n; }

  /* ---------------- calendar (no Date object: no timezone, no DST) ----------------
     days_from_civil / civil_from_days, after Howard Hinnant's public-domain algorithms.
     Day 0 is 1970-01-01. Using Date here would let a local timezone shift a night
     across a month boundary, which is the bug this whole tool exists to avoid. */

  function daysFromCivil(y, m, d) {
    var yy = y - (m <= 2 ? 1 : 0);
    var era = Math.floor(yy / 400);
    var yoe = yy - era * 400;
    var doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
    var doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
    return era * 146097 + doe - 719468;
  }

  function civilFromDays(z) {
    z += 719468;
    var era = Math.floor(z / 146097);
    var doe = z - era * 146097;
    var yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
    var y = yoe + era * 400;
    var doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
    var mp = Math.floor((5 * doy + 2) / 153);
    var d = doy - Math.floor((153 * mp + 2) / 5) + 1;
    var m = mp + (mp < 10 ? 3 : -9);
    return { y: y + (m <= 2 ? 1 : 0), m: m, d: d };
  }

  function isLeap(y) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; }

  function daysInMonth(y, m) {
    var t = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    return m === 2 && isLeap(y) ? 29 : t[m - 1];
  }

  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function monthKeyOfDay(day) { var c = civilFromDays(day); return c.y + "-" + pad2(c.m); }
  function monthKey(y, m) { return y + "-" + pad2(m); }
  function nextMonth(key) {
    var y = parseInt(key.slice(0, 4), 10), m = parseInt(key.slice(5, 7), 10);
    return m === 12 ? monthKey(y + 1, 1) : monthKey(y, m + 1);
  }
  var MONTH_NAMES = ["January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"];
  function monthLabel(key) {
    return MONTH_NAMES[parseInt(key.slice(5, 7), 10) - 1] + " " + key.slice(0, 4);
  }

  /* ---------------- CSV: refuse malformed rows loudly ----------------
     RFC 4180 fields: quoted fields may contain commas, newlines and doubled quotes.
     A row whose field count differs from the header is NEVER padded or truncated —
     column-shifted data looks plausible and poisons every figure downstream. */

  function parseCsv(text, delimiter) {
    var D = delimiter || ",";
    if (typeof text !== "string") return { header: [], rows: [], errors: [{ line: 0, kind: "input", message: "No file text was given.", raw: "" }] };
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);   // strip the BOM Excel writes

    var rows = [], errors = [];
    var field = "", rec = [], inQuotes = false, started = false;
    var line = 1, recLine = 1, rawStart = 0, i = 0;

    function pushField() { rec.push(field); field = ""; }
    function pushRec(endIdx) {
      pushField();
      var raw = text.slice(rawStart, endIdx).replace(/\r?\n$/, "");
      // A trailing newline at end of file yields one empty field; that is not a record.
      if (!(rec.length === 1 && rec[0] === "" && raw.trim() === "")) {
        rows.push({ line: recLine, fields: rec, raw: raw });
      }
      rec = []; rawStart = endIdx; recLine = line;
    }

    for (; i < text.length; i++) {
      var ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else { if (ch === "\n") line++; field += ch; }
        continue;
      }
      if (ch === '"') {
        if (field !== "") {
          // A quote after unquoted text ("12" Abc) is ambiguous; refuse rather than guess.
          errors.push({ line: recLine, kind: "quote", message: 'A quote appears in the middle of an unquoted field. Quote the whole field or remove the quote character.', raw: field + '"' });
        }
        inQuotes = true; started = true; continue;
      }
      if (ch === D) { pushField(); continue; }
      if (ch === "\r") { continue; }
      if (ch === "\n") { line++; pushRec(i + 1); continue; }
      field += ch; started = true;
    }
    if (inQuotes) {
      errors.push({ line: recLine, kind: "quote", message: "The file ends inside a quoted field — an opening quote was never closed.", raw: field.slice(0, 120) });
    }
    if (field !== "" || rec.length > 0) pushRec(text.length);
    if (started === false && rows.length === 0) {
      errors.push({ line: 0, kind: "empty", message: "The file is empty.", raw: "" });
    }

    var header = rows.length ? rows[0].fields.map(function (h) { return h.trim(); }) : [];
    var body = rows.slice(1);
    if (body.length > MAX_ROWS) {
      errors.push({ line: 0, kind: "size", message: "The file has " + body.length + " data rows; this tool reads at most " + MAX_ROWS + ".", raw: "" });
      body = [];
    }
    for (var r = 0; r < body.length; r++) {
      var got = body[r].fields.length;
      if (got !== header.length) {
        errors.push({
          line: body[r].line, kind: "fields",
          message: "Row has " + got + " field" + (got === 1 ? "" : "s") + ", the header has " + header.length +
            ". A comma inside a field must be wrapped in double quotes.",
          raw: body[r].raw
        });
      }
    }
    if (header.length) {
      var seen = {};
      for (var h = 0; h < header.length; h++) {
        if (header[h] === "") errors.push({ line: 1, kind: "header", message: "Header column " + (h + 1) + " has no name.", raw: rows[0].raw });
        else if (seen[header[h].toLowerCase()]) errors.push({ line: 1, kind: "header", message: 'The header names "' + header[h] + '" more than once; column mapping would be ambiguous.', raw: rows[0].raw });
        seen[header[h].toLowerCase()] = true;
      }
    }
    return { header: header, rows: body, errors: errors };
  }

  /* ---------------- dates: an ambiguous order is the operator's call, never a guess */

  var MONTH_ABBR = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
  var DATE_ORDERS = { dmy: "day/month/year", mdy: "month/day/year" };

  // Returns a day number, or throws { kind, message } for the caller to attach to a row.
  function parseDate(s, order) {
    var t = String(s == null ? "" : s).trim();
    if (t === "") throw { kind: "date", message: "The date is blank." };
    var y, m, d, mm;

    var iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(t);
    var dmyLike = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(t);
    var nameFirst = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{2}|\d{4})$/.exec(t);
    var dayFirst = /^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3,9})\.?[\s-]+(\d{2}|\d{4})$/.exec(t);

    if (iso) { y = +iso[1]; m = +iso[2]; d = +iso[3]; }
    else if (dayFirst) {
      mm = MONTH_ABBR[dayFirst[2].slice(0, 4).toLowerCase()] || MONTH_ABBR[dayFirst[2].slice(0, 3).toLowerCase()];
      if (!mm) throw { kind: "date", message: 'Unrecognised month name "' + dayFirst[2] + '".' };
      d = +dayFirst[1]; m = mm; y = +dayFirst[3];
    } else if (nameFirst) {
      mm = MONTH_ABBR[nameFirst[1].slice(0, 4).toLowerCase()] || MONTH_ABBR[nameFirst[1].slice(0, 3).toLowerCase()];
      if (!mm) throw { kind: "date", message: 'Unrecognised month name "' + nameFirst[1] + '".' };
      m = mm; d = +nameFirst[2]; y = +nameFirst[3];
    } else if (dmyLike) {
      if (order !== "dmy" && order !== "mdy") {
        throw {
          kind: "dateorder",
          message: '"' + t + '" could be day/month/year or month/day/year. Choose the date order used in your file — this tool will not guess it.'
        };
      }
      if (order === "dmy") { d = +dmyLike[1]; m = +dmyLike[2]; }
      else { m = +dmyLike[1]; d = +dmyLike[2]; }
      y = +dmyLike[3];
    } else {
      throw { kind: "date", message: 'Unrecognised date "' + t + '". Use 2026-01-29, 29/01/2026, 29 Jan 2026 or Jan 29, 2026.' };
    }

    if (y < 100) y += 2000;                       // a 2-digit year is this century
    if (y < 1900 || y > 2200) throw { kind: "date", message: 'Year ' + y + ' in "' + t + '" is outside 1900-2200.' };
    if (m < 1 || m > 12) throw { kind: "date", message: 'Month ' + m + ' in "' + t + '" is not 1-12' + (order === "mdy" ? " — is this file day/month/year?" : (order === "dmy" ? " — is this file month/day/year?" : "") ) + '.' };
    if (d < 1 || d > daysInMonth(y, m)) throw { kind: "date", message: 'Day ' + d + ' in "' + t + '" does not exist in ' + MONTH_NAMES[m - 1] + " " + y + "." };
    return daysFromCivil(y, m, d);
  }

  /* ---------------- money: integer minor units, currency noise removed, garbage refused */

  // "Rs 1,23,456.78" / "₱1,234.50" / "(250.00)" / "1 234.50/-"  ->  BigInt minor units.
  function parseMoneyMinor(s) {
    var t = String(s == null ? "" : s).trim();
    if (t === "") throw { kind: "money", message: "The amount is blank." };
    var neg = false;
    if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1).trim(); }    // (250.00) = -250.00
    t = t.replace(/\/-\s*$/, "");                                        // Indian "1500/-"
    t = t.replace(/^(?:rs\.?|inr|php|p|₹|₱|\$|usd)\s*/i, "");            // leading currency
    t = t.replace(/\s*(?:rs\.?|inr|php|₹|₱)$/i, "");                     // trailing currency
    t = t.replace(/[\s  ]/g, "");                              // spaces as grouping
    if (t[0] === "-") { neg = !neg; t = t.slice(1); }
    if (t[0] === "+") t = t.slice(1);
    if (t === "") throw { kind: "money", message: "The amount has no digits." };

    var intPart = t, fracPart = "";
    var dot = t.lastIndexOf(".");
    if (dot >= 0) {
      intPart = t.slice(0, dot); fracPart = t.slice(dot + 1);
      if (fracPart.indexOf(",") >= 0) throw { kind: "money", message: 'Amount "' + s + '" has a comma after the decimal point.' };
      if (!/^\d+$/.test(fracPart)) throw { kind: "money", message: 'Amount "' + s + '" has a decimal part that is not digits.' };
      if (fracPart.length > 2) throw { kind: "money", message: 'Amount "' + s + '" has ' + fracPart.length + ' decimal places; money has at most 2.' };
    }
    // Thousands separators: strip only if every group is 2 or 3 digits (1,234 / 1,23,456).
    if (intPart.indexOf(",") >= 0) {
      var parts = intPart.split(",");
      if (parts.length < 2 || parts[0] === "" || parts[0].length > 3) {
        throw { kind: "money", message: 'Amount "' + s + '" has commas this tool cannot read as thousands separators.' };
      }
      for (var p = 1; p < parts.length; p++) {
        if (!/^\d{2,3}$/.test(parts[p])) throw { kind: "money", message: 'Amount "' + s + '" has a comma group of ' + parts[p].length + ' digits; use 1,234.50 or 1,23,456.78.' };
      }
      intPart = parts.join("");
    }
    if (!/^\d*$/.test(intPart) || (intPart === "" && fracPart === "")) {
      throw { kind: "money", message: 'Amount "' + s + '" is not a number.' };
    }
    if (intPart.length > 15) throw { kind: "money", message: 'Amount "' + s + '" is implausibly large.' };
    var minor = BigInt(intPart === "" ? "0" : intPart) * 100n + BigInt((fracPart + "00").slice(0, 2));
    return neg ? -minor : minor;
  }

  function formatMinor(minor, currency) {
    if (minor === null || minor === undefined) return "—";
    var neg = minor < 0n, x = neg ? -minor : minor;
    var whole = (x / 100n).toString(), frac = (x % 100n).toString().padStart(2, "0");
    var grouped = currency === "PHP" ? groupWestern(whole) : groupIndian(whole);
    return (neg ? "-" : "") + (currency === "PHP" ? "₱" : "₹") + grouped + "." + frac;
  }
  function groupWestern(s) { return s.replace(/\B(?=(\d{3})+(?!\d))/g, ","); }
  function groupIndian(s) {
    if (s.length <= 3) return s;
    var last3 = s.slice(-3), rest = s.slice(0, -3);
    return rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + last3;
  }
  // Percent to 1 decimal from an exact integer ratio; null when the denominator is 0.
  function pctOf(num, den) {
    if (!den) return null;
    return Math.round((num / den) * 1000) / 10;
  }

  /* ---------------- how each booking status is counted (the operator's explicit choice) */

  var CATEGORIES = {
    sold: { label: "Sold", note: "counts in room-nights sold and in room revenue" },
    comp: { label: "Complimentary / house use — counts as occupied", note: "counts in room-nights sold, contributes zero room revenue (so it lowers ADR honestly)" },
    excluded: { label: "Not occupied (cancelled, no-show, comp you do not count)", note: "excluded from room-nights and from revenue" },
    ooo: { label: "Out of order / out of service", note: "the room was unavailable; its nights can be removed from the denominator" }
  };

  // Revenue basis: what the mapped revenue column actually contains (trap: ADR inflation).
  var REVENUE_BASES = {
    room: { label: "Room revenue only, before tax", adrNote: "ADR is room revenue per room-night sold — the correct basis.", inflates: false },
    roomWithTax: { label: "Room revenue including tax (GST / VAT)", adrNote: "ADR includes tax, so it is higher than the published rate. Compare only against other tax-inclusive figures.", inflates: true },
    total: { label: "Total folio: room + food, beverage and extras", adrNote: "ADR is INFLATED: it divides non-room revenue by room-nights. Map a room-only column, or read ADR as 'total revenue per occupied room'.", inflates: true }
  };

  /* ---------------- rows -> bookings, with every rejection named ---------------- */

  function distinctValues(parsed, column) {
    var idx = parsed.header.indexOf(column), seen = {}, out = [];
    if (idx < 0) return out;
    for (var i = 0; i < parsed.rows.length; i++) {
      var f = parsed.rows[i].fields;
      // A column-shifted row holds garbage in every column after the stray comma, so its
      // "status" is garbage too. Skip the rows parseCsv already refused.
      if (f.length !== parsed.header.length) continue;
      var v = String(f[idx]).trim();
      if (!seen[v]) { seen[v] = true; out.push(v); }
    }
    out.sort();
    return out;
  }

  // cfg: { map:{checkIn,checkOut,nights,revenue,rooms,status,channel}, dateOrder, statusMap }
  // Every map value is a header name, or "" for "not mapped".
  function readBookings(parsed, cfg) {
    var map = cfg.map || {}, statusMap = cfg.statusMap || {};
    // A missing required ROLE is one configuration fault, not one fault per row.
    var missing = [];
    if (!map.checkIn) missing.push("check-in date");
    if (!map.checkOut && !map.nights) missing.push("check-out date (or a nights column)");
    if (!map.revenue) missing.push("room revenue");
    if (missing.length) {
      return { bookings: [], rejects: [], warnings: [], configError: "Map one of your columns to: " + missing.join("; ") + "." };
    }
    var idx = {}, k;
    for (k in map) { if (map[k]) idx[k] = parsed.header.indexOf(map[k]); else idx[k] = -1; }

    var bookings = [], rejects = [], warnings = [];
    function get(fields, key) {
      var i = idx[key];
      if (i < 0 || i >= fields.length) return "";
      return String(fields[i]).trim();
    }

    for (var r = 0; r < parsed.rows.length; r++) {
      var row = parsed.rows[r];
      if (row.fields.length !== parsed.header.length) continue;   // already rejected by parseCsv
      try {
        var inDay = parseDate(get(row.fields, "checkIn"), cfg.dateOrder);
        var nights, outDay;
        if (idx.checkOut >= 0) {
          outDay = parseDate(get(row.fields, "checkOut"), cfg.dateOrder);
          nights = outDay - inDay;
          if (nights < 0) throw { kind: "range", message: "Check-out is before check-in." };
        } else {
          var nraw = get(row.fields, "nights");
          if (nraw === "") throw { kind: "range", message: "Nights is blank and no check-out column is mapped." };
          if (!/^\d+$/.test(nraw)) throw { kind: "range", message: 'Nights "' + nraw + '" is not a whole number.' };
          nights = parseInt(nraw, 10);
          outDay = inDay + nights;
        }
        if (nights > MAX_NIGHTS) throw { kind: "range", message: "Stay is " + nights + " nights; this tool reads at most " + MAX_NIGHTS + ". Check the year in the dates." };

        var rooms = 1;
        if (idx.rooms >= 0) {
          var rraw = get(row.fields, "rooms");
          if (rraw !== "") {
            if (!/^\d+$/.test(rraw)) throw { kind: "range", message: 'Rooms "' + rraw + '" is not a whole number.' };
            rooms = parseInt(rraw, 10);
            if (rooms < 1 || rooms > MAX_ROOMS) throw { kind: "range", message: "Rooms on this booking is " + rooms + "; expected 1 to " + MAX_ROOMS + "." };
          }
        }

        var category = "sold";
        if (idx.status >= 0) {
          var sraw = get(row.fields, "status");
          if (!Object.prototype.hasOwnProperty.call(statusMap, sraw)) {
            throw { kind: "status", message: 'Status "' + sraw + '" has not been told how to count. Set it in "How each status counts".' };
          }
          category = statusMap[sraw];
          if (!CATEGORIES[category]) throw { kind: "status", message: 'Status "' + sraw + '" is mapped to an unknown category "' + category + '".' };
        }

        var revenueMinor = 0n;
        if (category === "sold") {
          revenueMinor = parseMoneyMinor(get(row.fields, "revenue"));
          if (revenueMinor < 0n) warnings.push("Line " + row.line + ": room revenue is negative (" + get(row.fields, "revenue") + ").");
        }

        bookings.push({
          line: row.line, inDay: inDay, outDay: outDay, nights: nights, rooms: rooms,
          revenueMinor: revenueMinor, category: category,
          channel: idx.channel >= 0 ? (get(row.fields, "channel") || "(not stated)") : "(no channel column)",
          raw: row.raw
        });
      } catch (e) {
        if (!e || !e.kind) throw e;                      // a real bug must not be swallowed
        rejects.push({ line: row.line, kind: e.kind, message: e.message, raw: row.raw });
      }
    }
    return { bookings: bookings, rejects: rejects, warnings: warnings };
  }

  /* ---------------- a stay -> the nights it occupies ----------------
     Revenue is floor(total / nights) per night, the remaining minor units on the LAST
     night, so the nightly amounts sum back to the booking total exactly. */

  function spreadNights(b) {
    var out = [];
    if (b.nights <= 0) return out;
    var n = BigInt(b.nights);
    var base = b.revenueMinor / n;
    var rem = b.revenueMinor - base * n;
    for (var i = 0; i < b.nights; i++) {
      out.push({
        day: b.inDay + i,
        roomNights: b.rooms,
        revenueMinor: base + (i === b.nights - 1 ? rem : 0n)
      });
    }
    return out;
  }

  /* ---------------- the identity as a self-check ----------------
     RevPAR must equal occupancy x ADR. Recompute RevPAR from the PUBLISHED occupancy
     and ADR; a gap over one minor unit means the inputs disagree with each other. */

  function checkIdentity(m, currency) {
    var reasons = [], gap = null;
    if (m.availableNights <= 0) {
      reasons.push("No room-nights were available in this period, so occupancy and RevPAR cannot be computed. Check the room count and the out-of-order nights.");
    }
    if (m.soldNights === 0 && m.roomRevenueMinor !== 0n) {
      reasons.push("There is room revenue (" + formatMinor(m.roomRevenueMinor, currency) + ") but zero room-nights sold. The revenue and the stay dates disagree — same-day (day-use) rows or a wrong check-out column are the usual cause.");
    }
    if (m.availableNights > 0 && m.soldNights > m.availableNights) {
      reasons.push("Occupancy is over 100%: " + m.soldNights + " room-nights sold against " + m.availableNights + " available. Either the room count is too low, rooms are double-booked in the log, or out-of-order nights overlap sold nights.");
    }
    if (m.adrMinor !== null && m.revparMinor !== null && m.availableNights > 0) {
      var recomputed = roundHalfUp(BigInt(m.soldNights) * m.adrMinor, BigInt(m.availableNights));
      gap = m.revparMinor - recomputed;
      if (gap > 1n || gap < -1n) {
        reasons.push("RevPAR " + formatMinor(m.revparMinor, currency) + " does not equal occupancy x ADR (" +
          formatMinor(recomputed, currency) + "): the figures disagree by " + formatMinor(gap < 0n ? -gap : gap, currency) + ".");
      }
    }
    return { ok: reasons.length === 0, gapMinor: gap, reasons: reasons };
  }

  /* ---------------- aggregation by calendar month of the NIGHT ----------------
     Availability is counted over the window the file actually covers (the first night
     to the last night), not over whole calendar months. A file that stops on the 10th
     would otherwise report a catastrophic-looking month that never happened. Months at
     the edge of the window are marked partial with the nights they cover. */

  function aggregate(bookings, settings) {
    var rooms = settings.rooms, cur = settings.currency || "INR";
    var excludeOoo = !!settings.excludeOutOfOrder;
    if (!isInt(rooms) || rooms < 1) {
      return { ok: false, reason: "Enter how many rooms the property has (a whole number, 1 or more) before any figure can be computed.", months: [], total: null };
    }

    var occ = {}, firstDay = null, lastDay = null;
    var dayUse = { count: 0, revenueMinor: 0n };
    var excluded = { count: 0, roomNights: 0 };
    var oooTotal = 0;
    var channels = {}, channelOrder = [];
    var i, j, n, key;

    function bucket(k) {
      if (!occ[k]) occ[k] = { soldNights: 0, compNights: 0, oooNights: 0, roomRevenueMinor: 0n, rows: 0 };
      return occ[k];
    }

    for (i = 0; i < bookings.length; i++) {
      var b = bookings[i];
      if (b.category === "excluded") { excluded.count++; excluded.roomNights += b.rooms * b.nights; continue; }
      if (b.nights === 0) {
        if (b.category !== "ooo") { dayUse.count++; dayUse.revenueMinor += b.revenueMinor; }
        continue;                                   // occupies no night: no room-night, no ADR
      }
      var nights = spreadNights(b);
      for (j = 0; j < nights.length; j++) {
        var nn = nights[j];
        if (firstDay === null || nn.day < firstDay) firstDay = nn.day;
        if (lastDay === null || nn.day > lastDay) lastDay = nn.day;
        var bk = bucket(monthKeyOfDay(nn.day));
        if (b.category === "ooo") { bk.oooNights += nn.roomNights; oooTotal += nn.roomNights; }
        else if (b.category === "comp") { bk.compNights += nn.roomNights; }
        // The booking's revenue already covers all its rooms, so it is spread over the
        // nights only — never multiplied by the room count a second time.
        else { bk.soldNights += nn.roomNights; bk.roomRevenueMinor += nn.revenueMinor; }
      }
      if (b.category !== "ooo") {
        if (!channels[b.channel]) { channels[b.channel] = { name: b.channel, roomNights: 0, roomRevenueMinor: 0n, bookings: 0 }; channelOrder.push(b.channel); }
        channels[b.channel].roomNights += b.rooms * b.nights;
        channels[b.channel].roomRevenueMinor += b.revenueMinor;
        channels[b.channel].bookings++;
      }
    }

    if (firstDay === null) {
      return { ok: false, reason: "No row in this file occupies a night, so there is nothing to measure. Check the check-in and check-out columns.", months: [], total: null, dayUse: dayUse, excluded: excluded };
    }

    // Walk every month in the covered window, including months with no bookings.
    var months = [], endKey = monthKeyOfDay(lastDay);
    key = monthKeyOfDay(firstDay);
    for (var guard = 0; guard < 600; guard++) {
      var y = parseInt(key.slice(0, 4), 10), m = parseInt(key.slice(5, 7), 10);
      var mStart = daysFromCivil(y, m, 1), mEnd = mStart + daysInMonth(y, m) - 1;
      var from = Math.max(mStart, firstDay), to = Math.min(mEnd, lastDay);
      var coveredDays = to - from + 1;
      var bk2 = occ[key] || { soldNights: 0, compNights: 0, oooNights: 0, roomRevenueMinor: 0n };
      var gross = rooms * coveredDays;
      var removed = excludeOoo ? Math.min(bk2.oooNights, gross) : 0;
      months.push(monthRow(key, bk2, gross, removed, coveredDays, daysInMonth(y, m), cur));
      if (key === endKey) break;
      key = nextMonth(key);
    }

    var sum = { soldNights: 0, compNights: 0, oooNights: 0, roomRevenueMinor: 0n };
    var grossAll = 0, removedAll = 0, coveredAll = lastDay - firstDay + 1;
    for (i = 0; i < months.length; i++) {
      sum.soldNights += months[i].paidNights;
      sum.compNights += months[i].compNights;
      sum.oooNights += months[i].oooNights;
      sum.roomRevenueMinor += months[i].roomRevenueMinor;
      grossAll += months[i].grossAvailableNights;
      removedAll += months[i].removedNights;
    }
    var total = monthRow("TOTAL", sum, grossAll, removedAll, coveredAll, coveredAll, cur);
    total.label = "Whole period";

    var chans = channelOrder.map(function (name) { return channels[name]; });
    for (i = 0; i < chans.length; i++) {
      chans[i].sharePct = pctOf(chans[i].roomNights, sum.soldNights + sum.compNights);
      chans[i].adrMinor = roundHalfUp(chans[i].roomRevenueMinor, BigInt(chans[i].roomNights));
    }
    chans.sort(function (a, b2) { return b2.roomNights - a.roomNights || (a.name < b2.name ? -1 : 1); });

    return {
      ok: true, months: months, total: total, channels: chans,
      dayUse: dayUse, excluded: excluded, oooNights: oooTotal,
      firstDay: firstDay, lastDay: lastDay,
      firstDate: isoOfDay(firstDay), lastDate: isoOfDay(lastDay),
      coveredNights: coveredAll, rooms: rooms, excludeOutOfOrder: excludeOoo, currency: cur
    };
  }

  // One period row. soldNights is the OCCUPANCY numerator and the ADR denominator:
  // complimentary nights are inside it with zero revenue, so they lower ADR.
  function monthRow(key, bk, gross, removed, coveredDays, monthDays, cur) {
    var soldNights = bk.soldNights + bk.compNights;
    var available = Math.max(gross - removed, 0);
    var row = {
      key: key, label: key === "TOTAL" ? "Whole period" : monthLabel(key),
      paidNights: bk.soldNights, compNights: bk.compNights, soldNights: soldNights,
      oooNights: bk.oooNights, removedNights: removed,
      grossAvailableNights: gross, availableNights: available,
      roomRevenueMinor: bk.roomRevenueMinor,
      occupancyPct: pctOf(soldNights, available),
      adrMinor: roundHalfUp(bk.roomRevenueMinor, BigInt(soldNights)),
      revparMinor: roundHalfUp(bk.roomRevenueMinor, BigInt(available)),
      coveredDays: coveredDays, monthDays: monthDays,
      partial: coveredDays < monthDays,
      noBookings: soldNights === 0 && bk.oooNights === 0
    };
    row.identity = checkIdentity(row, cur);
    return row;
  }

  function isoOfDay(day) { var c = civilFromDays(day); return c.y + "-" + pad2(c.m) + "-" + pad2(c.d); }

  /* ---------------- header guessing is a SUGGESTION the operator confirms ----------
     Nothing is mapped automatically: suggest() only pre-selects a <select> the operator
     still has to look at, and the UI never computes until every required role is set. */

  var SUGGEST = {
    checkIn: ["check-in", "check in", "checkin", "arrival", "arrive", "from", "start date", "date in"],
    checkOut: ["check-out", "check out", "checkout", "departure", "depart", "to", "end date", "date out"],
    nights: ["nights", "no of nights", "number of nights", "los", "length of stay"],
    revenue: ["room revenue", "room charges", "room amount", "room rate total", "amount", "total", "revenue", "rate"],
    rooms: ["rooms", "no of rooms", "number of rooms", "room count", "qty"],
    status: ["status", "booking status", "reservation status", "state"],
    channel: ["channel", "source", "booking source", "ota", "platform", "agent"]
  };

  function suggest(header, role) {
    var want = SUGGEST[role] || [], i, j, h;
    for (i = 0; i < want.length; i++) {
      for (j = 0; j < header.length; j++) {
        h = header[j].toLowerCase().trim();
        if (h === want[i]) return header[j];
      }
    }
    for (i = 0; i < want.length; i++) {
      for (j = 0; j < header.length; j++) {
        h = header[j].toLowerCase().trim();
        if (h.indexOf(want[i]) >= 0) return header[j];
      }
    }
    return "";
  }

  var api = {
    MAX_NIGHTS: MAX_NIGHTS, MAX_ROOMS: MAX_ROOMS, MAX_ROWS: MAX_ROWS,
    CATEGORIES: CATEGORIES, REVENUE_BASES: REVENUE_BASES, DATE_ORDERS: DATE_ORDERS,
    roundHalfUp: roundHalfUp, daysFromCivil: daysFromCivil, civilFromDays: civilFromDays,
    daysInMonth: daysInMonth, monthKeyOfDay: monthKeyOfDay, monthLabel: monthLabel, isoOfDay: isoOfDay,
    parseCsv: parseCsv, parseDate: parseDate, parseMoneyMinor: parseMoneyMinor,
    formatMinor: formatMinor, pctOf: pctOf,
    distinctValues: distinctValues, readBookings: readBookings, spreadNights: spreadNights,
    checkIdentity: checkIdentity, aggregate: aggregate, suggest: suggest
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RevPAR = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
