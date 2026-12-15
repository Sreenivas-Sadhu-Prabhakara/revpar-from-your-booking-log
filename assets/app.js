/* RevPAR from your booking log — DOM wiring. All computation is in assets/revpar.js.

   The file is read with FileReader and never leaves the page: there is no fetch, no
   XMLHttpRequest, no form post and no storage of booking data anywhere in this file.
   Every <option> is created with an explicit value, never an implicit label value. */
(function () {
  "use strict";

  var R = window.RevPAR;
  var ROLES = [
    { key: "checkIn", label: "Check-in date", req: true, why: "The first night of the stay." },
    { key: "checkOut", label: "Check-out date", req: "pair", why: "The morning the guest leaves. The check-out date is NOT a room-night." },
    { key: "nights", label: "Nights", req: "pair", why: "Only if your file has no check-out column. One of the two is required." },
    { key: "revenue", label: "Room revenue for the stay", req: true, why: "The whole stay, not per night — it is spread across the nights automatically." },
    { key: "rooms", label: "Rooms on the booking", req: false, why: "Blank or unmapped means one room per booking." },
    { key: "status", label: "Booking status", req: false, why: "Unmapped means every row counts as sold — cancellations included." },
    { key: "channel", label: "Channel or source", req: false, why: "Unmapped means no channel mix can be shown." }
  ];

  var S = {
    parsed: null, fileName: "", map: {}, dateOrder: "", basis: "",
    statusMap: {}, rooms: null, excludeOoo: false, currency: "INR", allowPartial: false
  };

  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function clear(node) { while (node && node.firstChild) node.removeChild(node.firstChild); }
  function opt(sel, value, label) { sel.appendChild(new Option(label, value)); }   // value always explicit
  function money(m) { return R.formatMinor(m, S.currency); }
  function pct(p) { return p === null ? "—" : p.toFixed(1) + "%"; }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }

  /* ---------------- loading a file ---------------- */

  function loadText(text, name) {
    S.parsed = R.parseCsv(text);
    S.fileName = name;
    S.statusMap = {};
    S.allowPartial = false;
    $("filename").textContent = name + " · " + plural(S.parsed.rows.length, "data row", "data rows") +
      " · " + plural(S.parsed.header.length, "column", "columns");
    S.map = {};
    for (var i = 0; i < ROLES.length; i++) S.map[ROLES[i].key] = R.suggest(S.parsed.header, ROLES[i].key);
    if (S.map.checkOut && S.map.nights) S.map.nights = "";     // check-out wins; nights is the fallback
    buildMapRows();
    buildStatusRows();
    ["step-map", "step-status", "step-property"].forEach(function (id) { $(id).hidden = false; });
    recompute();
  }

  $("file").addEventListener("change", function (e) {
    var f = e.target.files && e.target.files[0];
    if (!f) return;
    var fr = new FileReader();
    fr.onload = function () { loadText(String(fr.result), f.name); };
    fr.onerror = function () {
      $("filename").textContent = "The browser could not read that file.";
      S.parsed = null; recompute();
    };
    fr.readAsText(f);
  });

  // The example is a made-up 4-room homestay, so its room count and revenue basis are
  // facts about the fixture, not guesses about anyone's data — they are pre-filled.
  // The status mapping is deliberately left for you to set: it is the choice that moves
  // every number, and the tool will not make it on your behalf.
  $("sample").addEventListener("click", function () {
    loadText(SAMPLE, "worked example — a made-up 4-room homestay, Dec 2025 to Mar 2026. Not a real property.");
    $("rooms").value = "4"; S.rooms = 4;
    $("basis").value = "room"; S.basis = "room";
    $("basis-hint").textContent = R.REVENUE_BASES.room.adrNote;
    recompute();
  });

  $("clear").addEventListener("click", function () {
    S.parsed = null; S.fileName = ""; S.statusMap = {}; S.map = {}; S.allowPartial = false;
    $("file").value = "";
    $("filename").textContent = "No file loaded.";
    clear($("parse-report"));
    ["step-map", "step-status", "step-property"].forEach(function (id) { $(id).hidden = true; });
    recompute();
  });

  /* ---------------- step 2: column mapping ---------------- */

  function firstValue(column) {
    var idx = S.parsed.header.indexOf(column);
    if (idx < 0) return "";
    for (var i = 0; i < S.parsed.rows.length && i < 50; i++) {
      var f = S.parsed.rows[i].fields;
      if (f.length !== S.parsed.header.length) continue;        // a refused row holds garbage
      if (String(f[idx]).trim() !== "") return String(f[idx]).trim();
    }
    return "";
  }

  function buildMapRows() {
    var host = $("maprows");
    clear(host);
    ROLES.forEach(function (role) {
      var box = el("div", "maprow");
      var lab = el("label", null, role.label);
      lab.setAttribute("for", "map-" + role.key);
      lab.appendChild(el("span", role.req ? "req" : "opt", role.req === true ? "required" : (role.req === "pair" ? "one of the two" : "optional")));
      box.appendChild(lab);

      var sel = el("select");
      sel.id = "map-" + role.key;
      opt(sel, "", "— not mapped —");
      S.parsed.header.forEach(function (h) { opt(sel, h, h); });
      sel.value = S.map[role.key] || "";
      if (sel.value !== (S.map[role.key] || "")) { S.map[role.key] = ""; sel.value = ""; }
      sel.addEventListener("change", function () {
        S.map[role.key] = sel.value;
        if (role.key === "status") buildStatusRows();
        if (role.key === "checkOut" && sel.value) { S.map.nights = ""; buildMapRows(); }
        if (role.key === "nights" && sel.value) { S.map.checkOut = ""; buildMapRows(); }
        var sampled = box.querySelector(".sampled");
        if (sampled) sampled.textContent = sel.value ? "first value: " + (firstValue(sel.value) || "(all blank)") : "";
        recompute();
      });
      box.appendChild(sel);
      box.appendChild(el("p", "why", role.why));
      box.appendChild(el("p", "sampled", S.map[role.key] ? "first value: " + (firstValue(S.map[role.key]) || "(all blank)") : ""));
      host.appendChild(box);
    });
  }

  /* ---------------- step 3: status mapping ---------------- */

  function statusValues() {
    if (!S.parsed || !S.map.status) return [];
    return R.distinctValues(S.parsed, S.map.status);
  }

  function buildStatusRows() {
    var host = $("statusrows");
    clear(host);
    var vals = statusValues();
    if (!S.map.status) {
      var p = el("p", "msg warn");
      p.appendChild(el("h4", null, "No status column is mapped"));
      p.appendChild(el("div", null, "Every row in the file will count as sold — including any cancellations and no-shows it contains. Map a status column in step 2 if your log has one."));
      host.appendChild(p);
      return;
    }
    if (!vals.length) { host.appendChild(el("p", "hintline", "That column is empty in every row.")); return; }
    vals.forEach(function (v) {
      var row = el("div", "statusrow");
      var name = el("div", "name");
      if (v === "") name.appendChild(el("em", null, "(blank)"));
      else name.appendChild(document.createTextNode(v));
      row.appendChild(name);

      var right = el("div");
      var sel = el("select");
      sel.setAttribute("aria-label", "How to count status " + (v === "" ? "(blank)" : v));
      opt(sel, "", "— choose how this counts —");
      opt(sel, "sold", "Sold — counts in room-nights and in room revenue");
      opt(sel, "comp", "Complimentary / house use — counts as occupied, zero room revenue");
      opt(sel, "excluded", "Not occupied — cancelled, no-show, or a comp you do not want counted");
      opt(sel, "ooo", "Out of order — the room was unavailable, not sellable");
      sel.value = S.statusMap[v] || "";
      var note = el("p", "catnote", "");
      function paint() {
        note.textContent = R.CATEGORIES[sel.value] ? R.CATEGORIES[sel.value].note : "Nothing is counted for this status until you choose.";
      }
      paint();
      sel.addEventListener("change", function () {
        if (sel.value === "") delete S.statusMap[v];
        else S.statusMap[v] = sel.value;
        paint();
        recompute();
      });
      right.appendChild(sel);
      right.appendChild(note);
      row.appendChild(right);
      host.appendChild(row);
    });
  }

  /* ---------------- step 2/4 controls ---------------- */

  $("dateorder").addEventListener("change", function () { S.dateOrder = this.value; recompute(); });
  $("basis").addEventListener("change", function () {
    S.basis = this.value;
    var b = R.REVENUE_BASES[S.basis];
    $("basis-hint").textContent = b ? b.adrNote : "ADR is room revenue per room-night. Anything else in the column inflates it.";
    recompute();
  });
  $("rooms").addEventListener("input", function () {
    var v = parseInt(this.value, 10);
    S.rooms = (isFinite(v) && String(this.value).trim() !== "") ? v : null;
    recompute();
  });
  $("excl-ooo").addEventListener("change", function () { S.excludeOoo = this.checked; recompute(); });
  Array.prototype.forEach.call(document.querySelectorAll("[data-cur]"), function (btn) {
    btn.addEventListener("click", function () {
      S.currency = btn.getAttribute("data-cur") === "PHP" ? "PHP" : "INR";
      Array.prototype.forEach.call(document.querySelectorAll("[data-cur]"), function (b) {
        b.setAttribute("aria-pressed", b.getAttribute("data-cur") === S.currency ? "true" : "false");
      });
      recompute();
    });
  });
  $("print").addEventListener("click", function () { window.print(); });

  /* ---------------- problem reporting ---------------- */

  // Rejected rows are quoted back with their line number: a shifted column is never repaired.
  function rejectBox(title, list) {
    var box = el("div", "msg bad");
    box.appendChild(el("h4", null, title));
    var ul = el("ul");
    list.slice(0, 25).forEach(function (e) {
      var li = el("li");
      li.appendChild(document.createTextNode("Line " + e.line + ": " + e.message));
      if (e.raw) li.appendChild(el("code", "rowquote", e.raw.length > 300 ? e.raw.slice(0, 300) + " …" : e.raw));
      ul.appendChild(li);
    });
    if (list.length > 25) ul.appendChild(el("li", "more", "… and " + (list.length - 25) + " more."));
    box.appendChild(ul);
    return box;
  }

  function partialToggle(count) {
    var wrap = el("label", "check");
    var cb = el("input");
    cb.type = "checkbox";
    cb.checked = S.allowPartial;
    cb.addEventListener("change", function () { S.allowPartial = cb.checked; recompute(); });
    wrap.appendChild(cb);
    wrap.appendChild(el("span", null, "Exclude these " + count + " row" + (count === 1 ? "" : "s") +
      " and compute on the rest. Every figure will be stamped PARTIAL, because excluded nights understate occupancy."));
    return wrap;
  }

  function blocked(reasons) {
    var panel = $("blocked");
    panel.hidden = false;
    $("results").hidden = true;
    var ul = $("blocked-why");
    clear(ul);
    reasons.forEach(function (r) { ul.appendChild(el("li", null, r)); });
  }

  /* ---------------- the main pass ---------------- */

  function recompute() {
    var report = $("parse-report");
    clear(report);

    if (!S.parsed) { blocked(["Load a booking CSV to begin."]); return; }

    var hard = [], fieldErrs = [];
    S.parsed.errors.forEach(function (e) { (e.kind === "fields" ? fieldErrs : hard).push(e); });

    if (hard.length) {
      report.appendChild(rejectBox("This file cannot be read", hard));
      blocked(["The file has " + plural(hard.length, "problem", "problems") + " listed above that stop it being read at all."]);
      return;
    }

    var why = [];
    if (!S.map.checkIn) why.push("Map your check-in date column (step 2).");
    if (!S.map.checkOut && !S.map.nights) why.push("Map a check-out date column, or a nights column (step 2).");
    if (!S.map.revenue) why.push("Map the room revenue column (step 2).");
    if (!S.basis) why.push("Say what the revenue column contains (step 2) — it decides whether ADR is ADR.");
    if (S.map.status) {
      var unmapped = statusValues().filter(function (v) { return !S.statusMap[v]; });
      if (unmapped.length) {
        why.push("Set how " + plural(unmapped.length, "status counts", "statuses count") + " (step 3): " +
          unmapped.map(function (v) { return v === "" ? "(blank)" : v; }).join(", ") + ".");
      }
    }
    if (S.rooms === null) why.push("Enter how many rooms the property has (step 4).");
    else if (!(S.rooms >= 1)) why.push("Rooms in inventory must be a whole number of 1 or more (step 4).");

    if (fieldErrs.length) {
      var fb = rejectBox(plural(fieldErrs.length, "row was", "rows were") + " refused: the field count does not match the header", fieldErrs);
      fb.appendChild(partialToggle(fieldErrs.length));
      report.appendChild(fb);
    }

    if (why.length) { blocked(why); return; }

    var got = R.readBookings(S.parsed, { map: S.map, dateOrder: S.dateOrder || null, statusMap: S.statusMap });
    if (got.configError) { blocked([got.configError]); return; }

    var allRejects = fieldErrs.concat(got.rejects);
    if (got.rejects.length) {
      var rb = rejectBox(plural(got.rejects.length, "row was", "rows were") + " refused and no figure includes " + (got.rejects.length === 1 ? "it" : "them"), got.rejects);
      if (got.rejects.some(function (e) { return e.kind === "dateorder"; })) {
        rb.appendChild(el("p", null, "Your file uses dates like 05/06/2026. Choose the date order in step 2 — reading them the wrong way round moves nights into the wrong month."));
      }
      rb.appendChild(partialToggle(got.rejects.length + fieldErrs.length));
      report.appendChild(rb);
    }
    if (allRejects.length && !S.allowPartial) {
      blocked([plural(allRejects.length, "row could", "rows could") + " not be read (listed above). Fix the file and load it again, or tick the box above to exclude " +
        (allRejects.length === 1 ? "it" : "them") + " and compute on the rest."]);
      return;
    }

    var agg = R.aggregate(got.bookings, { rooms: S.rooms, currency: S.currency, excludeOutOfOrder: S.excludeOoo });
    if (!agg.ok) { blocked([agg.reason]); return; }

    render(agg, got, allRejects.length);
  }

  /* ---------------- rendering the numbers ---------------- */

  function render(agg, got, rejectCount) {
    $("blocked").hidden = true;
    clear($("blocked-why"));          // a hidden stale reason must never resurface
    $("results").hidden = false;
    var t = agg.total, basis = R.REVENUE_BASES[S.basis];

    $("k-occ").textContent = pct(t.occupancyPct);
    $("k-adr").textContent = money(t.adrMinor);
    $("k-revpar").textContent = money(t.revparMinor);

    var period = el("span");
    period.appendChild(document.createTextNode(
      agg.firstDate + " to " + agg.lastDate + " · " + plural(agg.coveredNights, "night", "nights") +
      " · " + plural(agg.rooms, "room", "rooms") + " · out-of-order nights are " +
      (agg.excludeOutOfOrder ? "REMOVED from" : "kept in") + " room-nights available"));
    clear($("k-period"));
    $("k-period").appendChild(period);
    if (rejectCount) {
      var st = el("span", "stamp", "PARTIAL — " + rejectCount + " ROW" + (rejectCount === 1 ? "" : "S") + " EXCLUDED");
      $("k-period").appendChild(st);
    }

    $("t-sold").textContent = t.soldNights.toLocaleString("en-IN") +
      (t.compNights ? " (incl. " + t.compNights + " complimentary)" : "");
    $("t-avail").textContent = t.availableNights.toLocaleString("en-IN") +
      (t.removedNights ? " (after removing " + t.removedNights + " out-of-order)" : "");
    $("t-rev").textContent = money(t.roomRevenueMinor);
    $("t-basis").textContent = basis ? "· " + basis.label : "";

    var idCell = $("t-identity");
    clear(idCell);
    var recomputed = (t.adrMinor !== null && t.availableNights > 0)
      ? R.roundHalfUp(BigInt(t.soldNights) * t.adrMinor, BigInt(t.availableNights)) : null;
    idCell.appendChild(document.createTextNode(money(recomputed)));
    idCell.appendChild(el("span", t.identity.ok ? "badge" : "badge disagree", t.identity.ok ? "agrees with RevPAR" : "disagrees"));

    renderWarnings(agg, got, basis);
    renderMonths(agg);
    renderChannels(agg);
  }

  function renderWarnings(agg, got, basis) {
    var host = $("result-warnings"), notesHost = $("result-notes");
    clear(host); clear(notesHost);

    if (basis && basis.inflates) {
      var b = el("div", "msg warn");
      b.appendChild(el("h4", null, S.basis === "total" ? "ADR on this page is inflated" : "ADR on this page includes tax"));
      b.appendChild(el("div", null, basis.adrNote));
      host.appendChild(b);
    }

    var idReasons = [];
    agg.months.concat([agg.total]).forEach(function (m) {
      if (!m.identity.ok) m.identity.reasons.forEach(function (r) { idReasons.push(m.label + ": " + r); });
    });
    if (idReasons.length) {
      var ib = el("div", "msg bad");
      ib.appendChild(el("h4", null, "The figures disagree with each other"));
      ib.appendChild(el("div", null, "RevPAR must equal occupancy × ADR. Where it does not, something in the inputs is inconsistent — read these before quoting any number:"));
      var ul = el("ul");
      idReasons.slice(0, 12).forEach(function (r) { ul.appendChild(el("li", null, r)); });
      if (idReasons.length > 12) ul.appendChild(el("li", "more", "… and " + (idReasons.length - 12) + " more."));
      ib.appendChild(ul);
      host.appendChild(ib);
    }

    var notes = [];
    if (agg.dayUse.count) {
      notes.push(plural(agg.dayUse.count, "row has", "rows have") + " the same check-in and check-out date. " +
        (agg.dayUse.count === 1 ? "It occupies" : "They occupy") + " no night, so " + money(agg.dayUse.revenueMinor) +
        " of day-use revenue is outside occupancy, ADR and RevPAR. Counting a same-day stay as one night would overstate occupancy.");
    }
    if (agg.excluded.count) {
      notes.push(plural(agg.excluded.count, "row is", "rows are") + " mapped to “not occupied” (cancelled, no-show or an uncounted comp): " +
        agg.excluded.roomNights + " room-nights and their revenue are excluded from every figure.");
    }
    if (agg.oooNights) {
      notes.push(agg.oooNights + " out-of-order room-nights were found and are " +
        (agg.excludeOutOfOrder ? "removed from room-nights available." : "still inside room-nights available — tick the box in step 4 to remove them."));
    }
    if (agg.total.compNights) {
      notes.push(plural(agg.total.compNights, "complimentary room-night is", "complimentary room-nights are") +
        " counted as occupied with zero revenue, which lowers ADR. Map the status to “not occupied” if you want ADR on paid nights only.");
    }
    if (got.warnings.length) notes = notes.concat(got.warnings.slice(0, 10));
    var partialMonths = agg.months.filter(function (m) { return m.partial; });
    if (partialMonths.length) {
      notes.push("Your file covers only part of " + partialMonths.map(function (m) { return m.label; }).join(" and ") +
        ". Availability for " + (partialMonths.length === 1 ? "that month is" : "those months is") +
        " counted over the nights the file covers, not the whole calendar month, so occupancy is not understated.");
    }
    if (notes.length) {
      var nb = el("div", "msg");
      nb.appendChild(el("h4", null, "What is in these figures, and what is not"));
      var ul2 = el("ul");
      notes.forEach(function (n) { ul2.appendChild(el("li", null, n)); });
      nb.appendChild(ul2);
      notesHost.appendChild(nb);   // below the headline figures: context, not a warning
    }
  }

  function renderMonths(agg) {
    var body = $("month-body");
    clear(body);
    agg.months.forEach(function (m) { body.appendChild(monthTr(m, false)); });
    body.appendChild(monthTr(agg.total, true));

    clear($("month-notes"));
    $("month-notes").appendChild(el("p", "hintline",
      "The whole-period ADR is total room revenue ÷ total room-nights sold — not the average of the monthly ADRs, which would weight a quiet month the same as a full one."));
  }

  function monthTr(m, isTotal) {
    var tr = el("tr", isTotal ? "total" : null);
    var name = el("td", "mname");
    name.appendChild(document.createTextNode(m.label));
    if (m.partial && !isTotal) name.appendChild(el("span", "badge part", m.coveredDays + " of " + m.monthDays + " nights"));
    if (m.noBookings && !isTotal) name.appendChild(el("span", "badge none", "no bookings in file"));
    if (!m.identity.ok) name.appendChild(el("span", "badge disagree", "figures disagree"));
    tr.appendChild(name);

    var occ = el("td", "num");
    occ.appendChild(document.createTextNode(pct(m.occupancyPct)));
    if (m.occupancyPct !== null) {
      var bar = el("div", "bar"), fill = el("span");
      fill.style.width = Math.max(0, Math.min(100, m.occupancyPct)) + "%";
      bar.appendChild(fill);
      occ.appendChild(bar);
    }
    tr.appendChild(occ);

    tr.appendChild(el("td", "num", String(m.soldNights)));
    tr.appendChild(el("td", "num", String(m.availableNights)));
    tr.appendChild(el("td", "num", money(m.adrMinor)));
    tr.appendChild(el("td", "num", money(m.revparMinor)));
    tr.appendChild(el("td", "num", money(m.roomRevenueMinor)));
    return tr;
  }

  function renderChannels(agg) {
    var body = $("chan-body");
    clear(body);
    agg.channels.forEach(function (c) {
      var tr = el("tr");
      tr.appendChild(el("td", null, c.name));
      tr.appendChild(el("td", "num", String(c.roomNights)));
      tr.appendChild(el("td", "num", pct(c.sharePct)));
      tr.appendChild(el("td", "num", money(c.adrMinor)));
      tr.appendChild(el("td", "num", money(c.roomRevenueMinor)));
      body.appendChild(tr);
    });
    $("chan-note").textContent = S.map.channel
      ? "Share is of occupied room-nights. A booking with no channel in the file is shown as “(not stated)”, never folded into Direct. Day-use rows are not in this table because they occupy no room-night."
      : "No channel column is mapped, so every booking is in one bucket. Map one in step 2 to see the mix.";
  }

  /* ---------------- worked example: made-up data, not a real property ---------------- */

  var SAMPLE = [
    'Booking ref,Check-in,Check-out,Rooms,Room revenue,Status,Channel',
    'BK-1001,2025-12-20,2025-12-23,1,"16,200.00",Checked out,Booking.com',
    'BK-1002,2025-12-20,2025-12-23,1,"14,700.00",Checked out,Booking.com',
    'BK-1003,2025-12-20,2025-12-24,1,"17,400.00",Checked out,Direct',
    'BK-1004,2025-12-23,2025-12-29,1,"27,300.00",Checked out,Agoda',
    'BK-1005,2025-12-23,2025-12-29,2,"54,000.00",Checked out,Walk-in',
    'BK-1006,2025-12-29,2026-01-02,1,"18,800.00",Checked out,Walk-in',
    'BK-1007,2025-12-29,2026-01-04,2,"57,000.00",Checked out,Booking.com',
    'BK-1008,2026-01-02,2026-01-07,2,"36,500.00",Checked out,Agoda',
    'BK-1009,2026-01-04,2026-01-10,1,"22,800.00",Checked out,Agoda',
    'BK-1010,2026-01-07,2026-01-10,1,"10,050.00",Checked out,Booking.com',
    'BK-1011,2026-01-07,2026-01-11,1,"14,800.00",Checked out,Direct',
    'BK-1012,2026-01-10,2026-01-15,1,"19,000.00",Checked out,MakeMyTrip',
    'BK-1013,2026-01-10,2026-01-13,1,"10,650.00",Checked out,Direct',
    'BK-1014,2026-01-11,2026-01-16,2,"29,500.00",Checked out,Walk-in',
    'BK-1900,2026-01-12,2026-01-14,1,7200,Cancelled,MakeMyTrip',
    'BK-1015,2026-01-15,2026-01-18,1,"12,150.00",Checked out,Booking.com',
    'BK-1016,2026-01-16,2026-01-20,1,"13,800.00",Checked out,MakeMyTrip',
    'BK-1017,2026-01-16,2026-01-18,1,7700,Checked out,Agoda',
    'BK-1018,2026-01-18,2026-01-22,1,"13,400.00",Checked out,MakeMyTrip',
    'BK-1019,2026-01-18,2026-01-23,1,"15,750.00",Checked out,Walk-in',
    'BK-1020,2026-01-20,2026-01-23,2,"21,900.00",Checked out,Direct',
    'BK-1021,2026-01-23,2026-01-26,1,8550,Checked out,Walk-in',
    'BK-1022,2026-01-23,2026-01-27,1,"13,000.00",Checked out,Direct',
    'BK-1023,2026-01-23,2026-01-29,1,"21,600.00",Checked out,Direct',
    'BK-1024,2026-01-26,2026-01-31,1,"19,500.00",Checked out,Agoda',
    'BK-1903,2026-01-26,2026-01-27,1,0,Complimentary,Direct',
    'BK-1025,2026-01-27,2026-01-31,1,"12,400.00",Checked out,Walk-in',
    'BK-1026,2026-01-29,2026-02-04,1,"21,300.00",Checked out,MakeMyTrip',
    'BK-1027,2026-01-31,2026-02-02,1,7300,Checked out,Direct',
    'BK-1028,2026-01-31,2026-02-06,1,"19,200.00",Checked out,MakeMyTrip',
    'BK-1029,2026-02-04,2026-02-09,1,"16,750.00",Checked out,Agoda',
    'BK-1030,2026-02-06,2026-02-08,1,5200,Checked out,MakeMyTrip',
    'BK-1901,2026-02-07,2026-02-08,1,2900,No show,Agoda',
    'BK-1031,2026-02-08,2026-02-12,1,"10,200.00",Checked out,Direct',
    'BK-1032,2026-02-09,2026-02-14,2,"26,000.00",Checked out,Direct',
    'BK-1904,2026-02-09,2026-02-20,1,0,Out of order,',
    'BK-1033,2026-02-14,2026-02-16,1,6400,Checked out,Agoda',
    'BK-1034,2026-02-14,2026-02-17,1,9600,Checked out,Agoda',
    'BK-1035,2026-02-16,2026-02-18,1,5900,Checked out,Direct',
    'BK-1036,2026-02-17,2026-02-23,2,"34,800.00",Checked out,Agoda',
    'BK-1037,2026-02-23,2026-03-01,1,"17,400.00",Checked out,Direct',
    'BK-1038,2026-02-23,2026-02-27,1,"11,600.00",Checked out,Booking.com',
    'BK-1039,2026-02-27,2026-03-04,1,"15,250.00",Checked out,Direct',
    'BK-1040,2026-03-01,2026-03-04,2,"18,900.00",Checked out,MakeMyTrip',
    'BK-1041,2026-03-04,2026-03-06,1,5500,Checked out,Direct',
    'BK-1042,2026-03-04,2026-03-10,2,"36,600.00",Checked out,Agoda',
    'BK-1902,2026-03-09,2026-03-09,1,1500,Checked out,Walk-in',
    'BK-1043,2026-03-10,2026-03-16,1,"20,100.00",Checked out,Booking.com',
    'BK-1044,2026-03-10,2026-03-15,2,"35,500.00",Checked out,Agoda'
  ].join("\n") + "\n";

  recompute();
})();
