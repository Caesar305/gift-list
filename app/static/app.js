"use strict";
const SIDES = { us: "Each other", caesar: "Caesar's family", sarah: "Sarah's family", both: "Both of us" };
const SIDE_ORDER = Object.keys(SIDES);
const STATUS = { idea: "Idea", bought: "Bought", wrapped: "Wrapped", given: "Given" };
const BASE_OCC = ["Christmas", "Birthday", "Mother's Day", "Father's Day", "Valentine's Day", "Anniversary", "Graduation", "Other"];
const THIS_YEAR = new Date().getFullYear();
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => n == null || n === "" ? "" : Number(n).toLocaleString("en-US", { style: "currency", currency: "USD" });
const fmtDate = (d) => { if (!d) return ""; const [y, m, dd] = d.split("-").map(Number); return new Date(y, m - 1, dd).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); };
const fmtDob = (d) => { if (!d) return ""; const [y, m, dd] = d.split("-").map(Number); return new Date(y, m - 1, dd).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); };
// age on a given date (default: today); null when unknown or not born yet
const ageOn = (dob, at = new Date()) => {
  if (!dob) return null; const [y, m, d] = dob.split("-").map(Number); if (!y) return null;
  let a = at.getFullYear() - y; if (at.getMonth() + 1 < m || (at.getMonth() + 1 === m && at.getDate() < d)) a--;
  return a < 0 ? null : a;
};
const ageLabel = (a) => a == null ? "" : a === 0 ? "under 1" : "age " + a;
// age at a gift: its date, else Dec 25 of its year
const giftAge = (dob, g) => { if (g.gift_date) { const [y, m, d] = g.gift_date.split("-").map(Number); return ageOn(dob, new Date(y, m - 1, d)); } return ageOn(dob, new Date(g.year, 11, 25)); };
const isUrl = (s) => /^https?:\/\//i.test(s || "");

let state = { people: [], occasions: [] };

async function api(path, opts = {}) {
  const res = await fetch("/api" + path, {
    method: opts.method || "GET",
    headers: opts.body ? { "Content-Type": "application/json" } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: "same-origin",
  });
  if (res.status === 401 && path !== "/login") { showLogin(); throw new Error("login"); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Something went wrong");
  return data;
}

function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("show"), 1800);
}

/* ---------- routing ---------- */
function params() { return new URLSearchParams(location.search); }
function go(q, replace) {
  const url = "?" + new URLSearchParams(q).toString();
  (replace ? history.replaceState : history.pushState).call(history, null, "", url);
  render();
}
window.addEventListener("popstate", render);
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[href^='?']");
  if (a && !e.metaKey && !e.ctrlKey) { e.preventDefault(); history.pushState(null, "", a.getAttribute("href")); render(); }
});

async function render() {
  const p = params();
  const tab = p.get("person") ? "people" : (p.get("tab") || "year");
  document.querySelectorAll(".tabs a").forEach((a) => a.classList.toggle("active", a.dataset.tab === tab));
  $("#view").onclick = null; $("#view").onchange = null;
  try {
    if (p.get("person")) await renderPerson(Number(p.get("person")));
    else if (tab === "people") await renderPeople();
    else if (tab === "santa") await renderSanta(Number(p.get("y")) || THIS_YEAR);
    else await renderYear(Number(p.get("y")) || THIS_YEAR, p.get("occ") ?? "Christmas", p.get("show") || "all");
  } catch (e) { if (e.message !== "login") $("#view").innerHTML = `<div class="empty"><h3>Could not load</h3><p>${esc(e.message)}</p></div>`; }
}

function occOptions(extra = []) {
  return [...new Set([...BASE_OCC, ...state.occasions, ...extra].filter(Boolean))];
}

/* ---------- year view ---------- */
async function renderYear(year, occ, show) {
  const data = await api("/year/" + year);
  state.occasions = data.occasions;
  const people = data.people;
  const matchOcc = (g) => !occ || g.occasion === occ;
  const gifts = data.gifts.filter(matchOcc);
  const skipped = new Set(data.skips.filter((s) => !occ || s.occasion === occ).map((s) => s.person_id));
  const byPerson = {};
  gifts.forEach((g) => (byPerson[g.person_id] ||= []).push(g));

  const statusOf = (p) => {
    const gs = byPerson[p.id] || [];
    if (gs.some((g) => g.status !== "idea")) return "covered";
    if (skipped.has(p.id)) return "skip";
    return gs.length ? "idea" : "need";
  };
  const listed = people.filter((p) => p.active || (byPerson[p.id] || []).length);
  const counted = listed.filter((p) => statusOf(p) !== "skip");
  const covered = counted.filter((p) => statusOf(p) === "covered").length;
  const spent = gifts.filter((g) => g.status !== "idea").reduce((s, g) => s + (g.price || 0), 0);
  const pct = counted.length ? Math.round((covered / counted.length) * 100) : 0;
  const yearsWithData = data.years;
  const inSanta = new Set(data.santa.filter((m) => !occ || m.occasion === occ).map((m) => m.person_id));

  const q = (o) => "?" + new URLSearchParams({ tab: "year", y: year, occ, show, ...o }).toString();
  const occSel = `<select class="select" id="occSel" aria-label="Occasion">
      <option value="">All occasions</option>
      ${occOptions(occ ? [occ] : []).map((o) => `<option ${o === occ ? "selected" : ""}>${esc(o)}</option>`).join("")}
    </select>`;
  const showSel = `<select class="select" id="showSel" aria-label="Show">
      <option value="all" ${show === "all" ? "selected" : ""}>Everyone</option>
      <option value="need" ${show === "need" ? "selected" : ""}>Still need a gift</option>
    </select>`;

  let html = `
  <h1 class="sr-only">Gifts for ${year}</h1>
  <div class="page-head year-head">
    <div class="year-switch">
      <a class="icon-btn" href="${q({ y: year - 1 })}" aria-label="Previous year" style="display:grid;place-items:center;text-decoration:none">&#8249;</a>
      <div class="year">${year}</div>
      <a class="icon-btn" href="${q({ y: year + 1 })}" aria-label="Next year" style="display:grid;place-items:center;text-decoration:none">&#8250;</a>
    </div>
    ${year !== THIS_YEAR ? `<a class="btn ghost sm" href="${q({ y: THIS_YEAR })}">Back to ${THIS_YEAR}</a>` : ""}
    <div class="actions filters">${occSel}${showSel}</div>
    <button class="btn primary add-top" id="addGiftTop" type="button">+ Add gift</button>
  </div>
  <div class="stats">
    <div class="stat"><div class="k">Covered</div><div class="v">${covered} <span style="font-size:15px;color:var(--muted);font-weight:600">of ${counted.length}</span></div><div class="progress"><span style="width:${pct}%"></span></div></div>
    <div class="stat"><div class="k">Still need</div><div class="v" style="color:${counted.length - covered ? "var(--red)" : "inherit"}">${counted.length - covered}</div></div>
    <div class="stat"><div class="k">Gifts${occ ? " (" + esc(occ) + ")" : ""}</div><div class="v">${gifts.filter((g) => g.status !== "idea").length}</div></div>
    <div class="stat"><div class="k">Spent</div><div class="v">${money(spent) || "$0.00"}</div></div>
  </div>`;

  if (!state.people.length && !people.length) {
    html += emptyPeople();
  } else {
    for (const side of SIDE_ORDER) {
      let rows = listed.filter((p) => p.side === side);
      if (!rows.length) continue;
      if (show === "need") rows = rows.filter((p) => ["need", "idea"].includes(statusOf(p)));
      const sideCovered = listed.filter((p) => p.side === side && statusOf(p) === "covered").length;
      const sideCount = listed.filter((p) => p.side === side && statusOf(p) !== "skip").length;
      html += `<section class="section">
        <div class="section-head"><h2><span class="side-dot ${side}"></span>${SIDES[side]}</h2><span class="count">${sideCovered} of ${sideCount} covered</span></div>`;
      if (!rows.length) { html += `<div class="empty" style="padding:18px"><p style="margin:0">Everyone here is covered.</p></div></section>`; continue; }
      html += `<table class="table yt"><thead><tr><th class="c-person">Person</th><th>Gift</th><th class="c-status">Status</th><th class="c-act"><span class="sr-only">Actions</span></th></tr></thead><tbody>`;
      for (const p of rows) {
        const st = statusOf(p);
        const gs = byPerson[p.id] || [];
        const pill = st === "need" ? `<span class="pill need">Needs a gift</span>` : st === "skip" ? `<span class="pill skip">Skipping</span>` : st === "idea" ? `<span class="pill idea">Ideas only</span>` : `<span class="pill given">Covered</span>`;
        const giftHtml = gs.length ? `<div class="gift-list">${gs.map((g) => `
            <button type="button" class="gift" data-gift="${g.id}">
              <span class="item">${esc(g.item)}</span>
              <span class="pill ${g.status}">${STATUS[g.status]}</span>
              ${g.exchange_id ? `<span class="pill santa">Secret Santa</span>` : ""}
              ${!occ ? `<span class="pill occ">${esc(g.occasion)}</span>` : ""}
              <span class="meta">${[money(g.price), fmtDate(g.gift_date)].filter(Boolean).join(" · ")}</span>
            </button>`).join("")}</div>` : `<span class="meta" style="color:var(--muted)">Nothing yet</span>`;
        html += `<tr class="click ${st === "skip" ? "skipped" : ""}" data-person="${p.id}">
          <td class="person-cell c-person"><div class="name">${esc(p.name)}${p.active || inSanta.has(p.id) ? "" : ` <span class="pill inactive">Inactive</span>`}</div><div class="sub">${[esc(p.relationship), ageLabel(ageOn(p.birthday, new Date(year, 11, 25)))].filter(Boolean).join(" · ")}${inSanta.has(p.id) ? ` <span class="pill santa-in" title="In a Secret Santa this year">In Secret Santa</span>` : ""}</div></td>
          <td class="c-gifts">${giftHtml}</td>
          <td class="c-status">${pill}</td>
          <td class="c-act"><div class="row-actions">
            <button class="btn sm" type="button" data-add="${p.id}">+ Gift</button>
            ${st === "need" || st === "skip" ? `<button class="btn ghost sm" type="button" data-skip="${p.id}" data-on="${st === "skip" ? 0 : 1}">${st === "skip" ? "Unskip" : "Skip"}</button>` : ""}
          </div></td></tr>`;
      }
      html += `</tbody></table></section>`;
    }
    if (!listed.length) html += `<div class="empty"><div class="icon">🎁</div><h3>No one on the list for ${year}</h3><p>Add people on the People tab.</p><a class="btn primary" href="?tab=people">Go to People</a></div>`;
  }
  if (yearsWithData.length) {
    html += `<p style="color:var(--muted);font-size:14px">Years with gifts: ${yearsWithData.map((y) => y === year ? `<strong>${y}</strong>` : `<a href="${q({ y })}">${y}</a>`).join(", ")}</p>`;
  }
  $("#view").innerHTML = html;

  $("#occSel").onchange = (e) => go({ tab: "year", y: year, occ: e.target.value, show });
  $("#showSel").onchange = (e) => go({ tab: "year", y: year, occ, show: e.target.value });
  $("#addGiftTop").onclick = () => giftForm({ year, occasion: occ || "Christmas" });
  const emptyAdd = $("#emptyAddPerson"); if (emptyAdd) emptyAdd.onclick = () => personForm({});
  $("#view").querySelectorAll("tr[data-person]").forEach((tr) => {
    tr.onclick = (e) => {
      const gb = e.target.closest("[data-gift]");
      if (gb) { e.stopPropagation(); const g = data.gifts.find((x) => x.id == gb.dataset.gift); return giftForm(g); }
      const ab = e.target.closest("[data-add]");
      if (ab) { e.stopPropagation(); return giftForm({ person_id: Number(ab.dataset.add), year, occasion: occ || "Christmas" }); }
      const sb = e.target.closest("[data-skip]");
      if (sb) {
        e.stopPropagation();
        return api("/skips", { method: "POST", body: { person_id: Number(sb.dataset.skip), year, occasion: occ || "Christmas", skip: sb.dataset.on === "1" } }).then(render);
      }
      go({ person: tr.dataset.person });
    };
  });
}

function emptyPeople() {
  return `<div class="empty"><div class="icon">🎁</div><h3>Start with the people you buy for</h3>
    <p>Add family members once. Every year they show up here until you mark them inactive.</p>
    <button class="btn primary" id="emptyAddPerson" type="button">+ Add person</button></div>`;
}

/* ---------- people ---------- */
async function loadPeople() { state.people = await api("/people"); return state.people; }

async function renderPeople() {
  const people = await loadPeople();
  let html = `<div class="page-head"><h1>People</h1><span style="color:var(--muted)">${people.filter((p) => p.active).length} active</span>
    <div class="actions"><a class="btn ghost sm" href="/api/export" download>Export backup</a><button class="btn primary" id="addPerson" type="button">+ Add person</button></div></div>`;
  if (!people.length) html += emptyPeople();
  else {
    for (const side of SIDE_ORDER) {
      const rows = people.filter((p) => p.side === side);
      if (!rows.length) continue;
      html += `<section class="section"><div class="section-head"><h2><span class="side-dot ${side}"></span>${SIDES[side]}</h2><span class="count">${rows.length}</span></div>
      <table class="table pt"><thead><tr><th>Name</th><th>Relationship</th><th>Date of birth</th><th class="num">Age</th><th class="num">Gifts logged</th><th class="shrink"><span class="sr-only">Status</span></th></tr></thead><tbody>
      ${rows.map((p) => `<tr class="click" data-person="${p.id}">
        <td class="person-cell"><div class="name">${esc(p.name)}</div></td>
        <td class="${p.relationship ? "" : "na"}">${esc(p.relationship) || "<span style='color:var(--muted)'>-</span>"}</td>
        <td class="${p.birthday ? "" : "na"}" ><span class="m-only">Born </span>${fmtDob(p.birthday) || "<span style='color:var(--muted)'>-</span>"}</td>
        <td class="num ${ageOn(p.birthday) == null ? "na" : ""}" ><span class="m-only">age </span>${ageOn(p.birthday) ?? "<span style='color:var(--muted)'>-</span>"}</td>
        <td class="num" >${p.gift_count}<span class="m-only"> gift${p.gift_count === 1 ? "" : "s"}</span></td>
        <td class="shrink">${p.active ? "" : `<span class="pill inactive">Inactive</span>`}</td></tr>`).join("")}
      </tbody></table></section>`;
    }
  }
  $("#view").innerHTML = html;
  $("#addPerson").onclick = () => personForm({});
  const emptyAdd = $("#emptyAddPerson"); if (emptyAdd) emptyAdd.onclick = () => personForm({});
  $("#view").querySelectorAll("tr[data-person]").forEach((tr) => (tr.onclick = () => go({ person: tr.dataset.person })));
}

async function renderPerson(id) {
  const { person: p, gifts } = await api("/people/" + id);
  const years = [...new Set(gifts.map((g) => g.year))];
  const total = gifts.filter((g) => g.status !== "idea").reduce((s, g) => s + (g.price || 0), 0);
  let html = `<div class="crumbs"><a href="?tab=people">People</a> / ${esc(p.name)}</div>
  <div class="person-head"><div><h1>${esc(p.name)} ${p.active ? "" : `<span class="pill inactive">Inactive</span>`}</h1>
    <div class="sub"><span class="side-dot ${p.side}"></span>${SIDES[p.side]}${p.relationship ? " · " + esc(p.relationship) : ""}${p.birthday ? " · Born " + fmtDob(p.birthday) + (ageOn(p.birthday) != null ? " (" + ageLabel(ageOn(p.birthday)) + ")" : "") : ""}</div>
    <div class="sub">${gifts.length} gift${gifts.length === 1 ? "" : "s"} logged${total ? " · " + money(total) + " total" : ""}</div></div>
    <div class="actions"><button class="btn" id="editPerson" type="button">Edit</button><button class="btn primary" id="addGift" type="button">+ Add gift</button></div></div>
  ${p.notes ? `<div class="notes">${esc(p.notes)}</div>` : ""}`;
  if (!gifts.length) html += `<div class="empty"><div class="icon">🎁</div><h3>No gifts logged yet</h3><p>Add what you got ${esc(p.name)} this year or in past years.</p><button class="btn primary" id="addGift2" type="button">+ Add gift</button></div>`;
  else {
    html += `<table class="table"><thead><tr><th class="shrink">Year</th><th>Item</th><th>Occasion</th><th>Date</th><th class="num">Price</th><th>Where</th><th class="shrink">Status</th></tr></thead><tbody>`;
    for (const y of years) {
      gifts.filter((g) => g.year === y).forEach((g, i) => {
        html += `<tr class="click year-group" data-gift="${g.id}">
          <td class="yr shrink">${i === 0 ? `<a href="?tab=year&y=${y}&occ=" style="text-decoration:none" title="Open ${y}">${y}</a>` : `<span class="sr-only">${y}</span>`}${giftAge(p.birthday, g) != null ? `<div class="age-at">${ageLabel(giftAge(p.birthday, g))}</div>` : ""}</td>
          <td><strong>${esc(g.item)}</strong>${g.exchange_id ? ` <span class="pill santa">Secret Santa</span>` : ""}${g.notes ? `<div style="color:var(--muted);font-size:13.5px">${esc(g.notes)}</div>` : ""}</td>
          <td data-label="Occasion">${esc(g.occasion)}</td>
          <td data-label="Date">${fmtDate(g.gift_date) || "<span style='color:var(--muted)'>-</span>"}</td>
          <td class="num" data-label="Price">${money(g.price) || "<span style='color:var(--muted)'>-</span>"}</td>
          <td data-label="Where">${isUrl(g.store) ? `<a href="${esc(g.store)}" target="_blank" rel="noopener noreferrer">${esc(new URL(g.store).hostname.replace(/^www\./, ""))}</a>` : esc(g.store) || "<span style='color:var(--muted)'>-</span>"}</td>
          <td class="shrink"><span class="pill ${g.status}">${STATUS[g.status]}</span></td></tr>`;
      });
    }
    html += `</tbody></table>`;
  }
  $("#view").innerHTML = html;
  $("#editPerson").onclick = () => personForm(p);
  [$("#addGift"), $("#addGift2")].forEach((b) => b && (b.onclick = () => giftForm({ person_id: p.id, year: THIS_YEAR })));
  $("#view").querySelectorAll("tr[data-gift]").forEach((tr) => (tr.onclick = (e) => {
    if (e.target.closest("a")) return;
    giftForm(gifts.find((g) => g.id == tr.dataset.gift));
  }));
}

/* ---------- forms ---------- */
let sheetSubmit = null, sheetDelete = null;
function openSheet(title, body, onSubmit, onDelete) {
  $("#sheetTitle").textContent = title;
  $("#sheetBody").innerHTML = body;
  $("#sheetError").textContent = "";
  $("#sheetDelete").hidden = !onDelete;
  sheetSubmit = onSubmit; sheetDelete = onDelete;
  $("#sheet").showModal();
  const first = $("#sheetBody").querySelector("input:not([type=radio]):not([type=checkbox]),select,textarea");
  if (first && matchMedia("(min-width: 761px)").matches) first.focus();
}
function closeSheet() { $("#sheet").close(); }
document.addEventListener("DOMContentLoaded", () => {
  $("#sheet").querySelectorAll("[data-close]").forEach((b) => (b.onclick = closeSheet));
  $("#sheet").addEventListener("click", (e) => { if (e.target === $("#sheet")) closeSheet(); });
  $("#sheetForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target).entries());
    $("#sheetSave").disabled = true;
    try { await sheetSubmit(data); closeSheet(); render(); }
    catch (err) { if (err.message !== "login") $("#sheetError").textContent = err.message; }
    finally { $("#sheetSave").disabled = false; }
  });
  $("#sheetDelete").onclick = async () => {
    if (!sheetDelete) return;
    try { if (await sheetDelete()) { closeSheet(); render(); } }
    catch (err) { $("#sheetError").textContent = err.message; }
  };
});

function seg(name, options, value) {
  return `<div class="seg" role="radiogroup">${Object.entries(options).map(([k, v]) => `
    <label><input type="radio" name="${name}" value="${k}" ${k === value ? "checked" : ""}><span>${esc(v)}</span></label>`).join("")}</div>`;
}

function personForm(p) {
  const editing = !!p.id;
  openSheet(editing ? "Edit person" : "Add person", `
    <label class="field"><span>Name</span><input name="name" required maxlength="120" value="${esc(p.name)}" autocomplete="off"></label>
    <div class="field"><span>Group</span>${seg("side", { caesar: "Caesar's", sarah: "Sarah's", both: "Both", us: "Each other" }, p.side || "caesar")}</div>
    <div class="grid2">
      <label class="field"><span>Relationship</span><input name="relationship" maxlength="80" placeholder="Mom, nephew, friend" value="${esc(p.relationship)}"></label>
      <label class="field"><span>Date of birth</span><input name="birthday" type="date" max="${new Date().toISOString().slice(0, 10)}" value="${esc(p.birthday)}"></label>
    </div>
    <label class="field"><span>Notes (sizes, likes, don't buy)</span><textarea name="notes" maxlength="2000">${esc(p.notes)}</textarea></label>
    ${editing ? `<label class="check"><input type="checkbox" name="active" ${p.active ? "checked" : ""}> On the gift list (uncheck to stop showing them in new years)</label>` : ""}
  `, async (d) => {
    const body = { ...d, active: editing ? d.active === "on" : true };
    if (editing) await api("/people/" + p.id, { method: "PUT", body });
    else { const np = await api("/people", { method: "POST", body }); toast(`${np.name} added`); }
  }, editing ? async () => {
    if (!confirm(`Delete ${p.name} and all ${p.gift_count ?? "their"} logged gifts? To keep history, uncheck "On the gift list" instead.`)) return false;
    await api("/people/" + p.id, { method: "DELETE" });
    history.replaceState(null, "", "?tab=people");
    return true;
  } : null);
}

async function giftForm(g) {
  if (!state.people.length) await loadPeople();
  if (!state.people.length) { personForm({}); return; }
  const editing = !!g.id;
  const year = g.year || THIS_YEAR;
  const people = state.people.filter((p) => p.active || p.id === g.person_id);
  const today = new Date().toISOString().slice(0, 10);
  let exchanges = [];
  try { exchanges = (await api("/exchanges?year=" + year)).exchanges; } catch (e) { if (e.message === "login") return; }
  if (g.exchange_id && !exchanges.some((x) => x.id === g.exchange_id)) exchanges.push({ id: g.exchange_id, name: "Secret Santa (other year)" });
  openSheet(editing ? "Edit gift" : "Add gift", `
    <label class="field"><span>For</span><select name="person_id" required>
      ${g.person_id ? "" : `<option value="">Pick a person</option>`}
      ${SIDE_ORDER.map((s) => {
        const ps = people.filter((p) => p.side === s);
        return ps.length ? `<optgroup label="${SIDES[s]}">${ps.map((p) => `<option value="${p.id}" ${p.id === g.person_id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</optgroup>` : "";
      }).join("")}
    </select></label>
    <label class="field"><span>Item</span><input name="item" required maxlength="300" value="${esc(g.item)}" placeholder="What is it" autocomplete="off"></label>
    ${exchanges.length ? `<label class="field"><span>Kind of gift</span><select name="exchange_id">
      <option value="">Direct gift</option>
      ${exchanges.map((x) => `<option value="${x.id}" ${x.id === g.exchange_id ? "selected" : ""}>Secret Santa: ${esc(x.name)}</option>`).join("")}
    </select></label>` : ""}
    <div class="field"><span>Status</span>${seg("status", STATUS, g.status || "bought")}</div>
    <div class="grid2">
      <label class="field"><span>Year</span><input name="year" type="number" min="1990" max="2200" required value="${year}"></label>
      <label class="field"><span>Occasion</span><input name="occasion" list="occList" required maxlength="60" value="${esc(g.occasion || "Christmas")}"></label>
    </div>
    <datalist id="occList">${occOptions().map((o) => `<option value="${esc(o)}">`).join("")}</datalist>
    <div class="grid2">
      <label class="field"><span>Date</span><input name="gift_date" type="date" value="${esc(g.gift_date ?? (year === THIS_YEAR ? today : ""))}"></label>
      <label class="field"><span>Price</span><input name="price" type="number" inputmode="decimal" step="0.01" min="0" value="${g.price ?? ""}" placeholder="0.00"></label>
    </div>
    <label class="field"><span>Where (store or link)</span><input name="store" maxlength="300" value="${esc(g.store)}" placeholder="Amazon, Target, https://..."></label>
    <label class="field"><span>Notes</span><textarea name="notes" maxlength="2000" placeholder="Size, color, gift receipt in drawer...">${esc(g.notes)}</textarea></label>
  `, async (d) => {
    if (!d.person_id) throw new Error("Pick who the gift is for");
    if (editing) { await api("/gifts/" + g.id, { method: "PUT", body: d }); toast("Saved"); }
    else { await api("/gifts", { method: "POST", body: d }); toast("Gift added"); }
  }, editing ? async () => {
    if (!confirm(`Delete "${g.item}"?`)) return false;
    await api("/gifts/" + g.id, { method: "DELETE" });
    return true;
  } : null);
}

/* ---------- secret santa ---------- */
const DRAWERS = [["caesar_drew", "Caesar"], ["sarah_drew", "Sarah"]];
let santaData = null;

async function renderSanta(year) {
  const data = await api("/exchanges?year=" + year);
  santaData = data;
  if (!state.people.length) await loadPeople();
  const q = (o) => "?" + new URLSearchParams({ tab: "santa", y: year, ...o }).toString();
  let html = `
  <h1 class="sr-only">Secret Santa ${year}</h1>
  <div class="page-head year-head">
    <div class="year-switch">
      <a class="icon-btn" href="${q({ y: year - 1 })}" aria-label="Previous year" style="display:grid;place-items:center;text-decoration:none">&#8249;</a>
      <div class="year">${year}</div>
      <a class="icon-btn" href="${q({ y: year + 1 })}" aria-label="Next year" style="display:grid;place-items:center;text-decoration:none">&#8250;</a>
    </div>
    ${year !== THIS_YEAR ? `<a class="btn ghost sm" href="${q({ y: THIS_YEAR })}">Back to ${THIS_YEAR}</a>` : ""}
    <button class="btn primary add-top" type="button" data-act="new-ex">+ New Secret Santa</button>
  </div>`;
  if (!data.exchanges.length) {
    html += `<div class="empty"><div class="icon">🎅</div><h3>No Secret Santa for ${year}</h3>
      <p>Add the group, who is in it and who you drew. Gifts you buy for people in it can still be direct gifts.</p>
      <button class="btn primary" type="button" data-act="new-ex">+ New Secret Santa</button></div>`;
  }
  for (const ex of data.exchanges) html += exchangeHtml(ex);
  if (data.years.length) html += `<p style="color:var(--muted);font-size:14px">Years with a Secret Santa: ${data.years.map((y) => y === year ? `<strong>${y}</strong>` : `<a href="${q({ y })}">${y}</a>`).join(", ")}</p>`;
  $("#view").innerHTML = html;
  $("#view").onclick = (e) => santaClick(e, year);
  $("#view").onchange = (e) => santaChange(e);
}

function wishHtml(ex, m, w) {
  const label = isUrl(w.link) ? `<a href="${esc(w.link)}" target="_blank" rel="noopener noreferrer">${esc(w.item)}</a>` : esc(w.item);
  return `<li class="wish"><span class="wish-item">${label}${w.price != null ? ` <span class="meta">${money(w.price)}</span>` : ""}${w.notes ? `<div class="meta">${esc(w.notes)}</div>` : ""}</span>
    <span class="wish-act"><button class="btn sm" type="button" data-act="buy-wish" data-ex="${ex.id}" data-m="${m.id}" data-w="${w.id}">Gift this</button>
    <button class="btn ghost sm" type="button" data-act="edit-wish" data-ex="${ex.id}" data-m="${m.id}" data-w="${w.id}">Edit</button></span></li>`;
}

function giftChips(gs) {
  return gs.map((g) => `<button type="button" class="gift" data-act="edit-gift" data-g="${g.id}">
    <span class="item">${esc(g.item)}</span><span class="pill ${g.status}">${STATUS[g.status]}</span>
    <span class="meta">${money(g.price)}</span></button>`).join("");
}

function exchangeHtml(ex) {
  const byId = Object.fromEntries(ex.members.map((m) => [m.id, m]));
  const drawnBy = {};
  DRAWERS.forEach(([k, who]) => { if (ex[k]) drawnBy[ex[k]] = who; });
  const facts = [ex.exchange_date && "Exchange " + fmtDate(ex.exchange_date), ex.budget != null && "Budget " + money(ex.budget),
    ex.members.length + " people", ex.occasion !== "Christmas" && esc(ex.occasion)].filter(Boolean).join(" · ");
  let html = `<section class="section santa-ex">
    <div class="person-head"><div><h2 class="ex-name">🎅 ${esc(ex.name)}</h2><div class="sub">${facts}</div></div>
      <div class="actions">${isUrl(ex.link) ? `<a class="btn ghost" href="${esc(ex.link)}" target="_blank" rel="noopener noreferrer">Open group site</a>` : ""}
      <button class="btn" type="button" data-act="edit-ex" data-ex="${ex.id}">Edit</button></div></div>
    ${ex.notes ? `<div class="notes">${esc(ex.notes)}</div>` : ""}
    <div class="draws">`;
  for (const [k, who] of DRAWERS) {
    const m = byId[ex[k]];
    if (!m) {
      html += `<div class="draw-card empty-draw"><div class="k">${who} drew</div><div class="draw-name muted">Not set</div>
        <button class="btn sm" type="button" data-act="edit-ex" data-ex="${ex.id}">Set who ${who} drew</button></div>`;
      continue;
    }
    const bought = m.santa_gifts.filter((g) => g.status !== "idea");
    const spent = bought.reduce((s, g) => s + (g.price || 0), 0);
    const pct = ex.budget ? Math.min(100, Math.round((spent / ex.budget) * 100)) : 0;
    const pill = bought.length ? `<span class="pill given">Covered</span>` : m.santa_gifts.length ? `<span class="pill idea">Ideas only</span>` : `<span class="pill need">Needs a gift</span>`;
    html += `<div class="draw-card"><div class="k">${who} drew</div>
      <div class="draw-name">${esc(m.name)} ${pill}</div>
      ${ex.budget != null ? `<div class="meta">${money(spent)} of ${money(ex.budget)} spent</div><div class="progress"><span style="width:${pct}%"></span></div>` : ""}
      ${m.santa_gifts.length ? `<div class="gift-list" style="margin-top:10px">${giftChips(m.santa_gifts)}</div>` : ""}
      <div style="margin-top:10px"><button class="btn primary sm" type="button" data-act="santa-gift" data-ex="${ex.id}" data-m="${m.id}">+ Log Secret Santa gift</button></div>
      ${m.wishes.length ? `<div class="wish-head">${esc(m.name)}'s wish list</div><ul class="wishes">${m.wishes.map((w) => wishHtml(ex, m, w)).join("")}</ul>`
        : `<p class="meta" style="margin:10px 0 0">No wish list saved for ${esc(m.name)}.</p>`}
    </div>`;
  }
  html += `</div>
    <table class="table st"><thead><tr><th>Person</th><th>On our list</th><th>Our direct gift</th><th>Wish list</th></tr></thead><tbody>`;
  const peopleOpts = (sel) => `<option value="">Not on our list</option>${SIDE_ORDER.map((s) => {
      const ps = state.people.filter((p) => p.side === s);
      return ps.length ? `<optgroup label="${SIDES[s]}">${ps.map((p) => `<option value="${p.id}" ${p.id === sel ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</optgroup>` : "";
    }).join("")}<option value="new">+ Add ${""}to People</option>`;
  for (const m of ex.members) {
    const drew = drawnBy[m.id];
    html += `<tr><td class="person-cell"><div class="name">${esc(m.name)}</div>${drew ? `<div class="sub">${drew}'s Secret Santa pick</div>` : ""}</td>
      <td data-label="On our list"><select class="select sm-select" data-act="link" data-m="${m.id}" aria-label="Link ${esc(m.name)} to a person">${peopleOpts(m.person_id)}</select></td>
      <td data-label="Direct gift">${m.direct_gifts.length ? `<div class="gift-list">${giftChips(m.direct_gifts)}</div>` : `<span class="meta">None</span>`}
        <div><button class="btn ghost sm" type="button" data-act="direct-gift" data-ex="${ex.id}" data-m="${m.id}">+ Direct gift</button></div></td>
      <td data-label="Wish list">${m.wishes.length ? `<details><summary>${m.wishes.length} item${m.wishes.length === 1 ? "" : "s"}</summary><ul class="wishes">${m.wishes.map((w) => wishHtml(ex, m, w)).join("")}</ul></details>` : `<span class="meta">None</span>`}
        <div><button class="btn ghost sm" type="button" data-act="add-wish" data-ex="${ex.id}" data-m="${m.id}">+ Add wish</button></div></td></tr>`;
  }
  html += `</tbody></table></section>`;
  return html;
}

function findEx(id) { return santaData.exchanges.find((x) => x.id === Number(id)); }
function findMember(ex, mid) { return ex.members.find((m) => m.id === Number(mid)); }

// make sure a member is linked to a person before logging a gift for them
async function ensurePerson(m) {
  if (m.person_id) return m.person_id;
  const r = await api("/exchange-members/" + m.id, { method: "PUT", body: { create: true, side: "caesar" } });
  await loadPeople();
  toast(`${m.name} added to People`);
  return r.person_id;
}

async function santaClick(e, year) {
  const b = e.target.closest("[data-act]");
  if (!b || b.tagName === "SELECT") return;
  const act = b.dataset.act;
  const ex = b.dataset.ex ? findEx(b.dataset.ex) : null;
  const m = ex && b.dataset.m ? findMember(ex, b.dataset.m) : null;
  try {
    if (act === "new-ex") return exchangeForm({ year, occasion: "Christmas", members: [] });
    if (act === "edit-ex") return exchangeForm(ex);
    if (act === "edit-gift") {
      const g = santaData.exchanges.flatMap((x) => x.members.flatMap((mm) => [...mm.santa_gifts, ...mm.direct_gifts])).find((x) => x.id === Number(b.dataset.g));
      return giftForm(g);
    }
    if (act === "add-wish") return wishForm({ member_id: m.id }, m);
    if (act === "edit-wish") return wishForm(m.wishes.find((w) => w.id === Number(b.dataset.w)), m);
    if (act === "santa-gift" || act === "direct-gift" || act === "buy-wish") {
      const w = act === "buy-wish" ? m.wishes.find((x) => x.id === Number(b.dataset.w)) : null;
      const isSanta = act === "santa-gift" || (act === "buy-wish" && DRAWERS.some(([k]) => ex[k] === m.id));
      const pid = await ensurePerson(m);
      return giftForm({ person_id: pid, year: ex.year, occasion: ex.occasion, exchange_id: isSanta ? ex.id : null,
        item: w ? w.item : "", store: w ? w.link : "", price: w ? w.price : null, notes: w ? w.notes : "", status: "bought" });
    }
  } catch (err) { if (err.message !== "login") toast(err.message); }
}

async function santaChange(e) {
  const sel = e.target.closest("select[data-act=link]");
  if (!sel) return;
  const body = sel.value === "new" ? { create: true, side: "caesar" } : { person_id: sel.value || null };
  try {
    await api("/exchange-members/" + sel.dataset.m, { method: "PUT", body });
    if (sel.value === "new") { await loadPeople(); toast("Added to People"); } else toast("Saved");
    render();
  } catch (err) { if (err.message !== "login") toast(err.message); }
}

function exchangeForm(ex) {
  const editing = !!ex.id;
  const names = (ex.members || []).map((m) => m.name);
  const drewName = (k) => { const m = (ex.members || []).find((mm) => mm.id === ex[k]); return m ? m.name : ""; };
  openSheet(editing ? "Edit Secret Santa" : "New Secret Santa", `
    <label class="field"><span>Name</span><input name="name" required maxlength="120" value="${esc(ex.name)}" placeholder="Dad's side Secret Santa" autocomplete="off"></label>
    <div class="grid2">
      <label class="field"><span>Year</span><input name="year" type="number" min="1990" max="2200" required value="${ex.year}"></label>
      <label class="field"><span>Occasion</span><input name="occasion" list="occList2" maxlength="60" value="${esc(ex.occasion || "Christmas")}"></label>
    </div>
    <datalist id="occList2">${occOptions().map((o) => `<option value="${esc(o)}">`).join("")}</datalist>
    <div class="grid2">
      <label class="field"><span>Exchange date</span><input name="exchange_date" type="date" value="${esc(ex.exchange_date)}"></label>
      <label class="field"><span>Budget</span><input name="budget" type="number" inputmode="decimal" step="0.01" min="0" value="${ex.budget ?? ""}" placeholder="100.00"></label>
    </div>
    <label class="field"><span>Who is in it (one name per line)</span><textarea name="members" rows="8" placeholder="Ashley&#10;Chris&#10;Kaitlyn">${esc(names.join("\n"))}</textarea></label>
    <datalist id="memberList">${names.map((n) => `<option value="${esc(n)}">`).join("")}</datalist>
    <div class="grid2">
      <label class="field"><span>Caesar drew</span><input name="caesar_drew" list="memberList" maxlength="120" value="${esc(drewName("caesar_drew"))}" autocomplete="off"></label>
      <label class="field"><span>Sarah drew</span><input name="sarah_drew" list="memberList" maxlength="120" value="${esc(drewName("sarah_drew"))}" autocomplete="off"></label>
    </div>
    <label class="field"><span>Group site link (Drawnames, Elfster...)</span><input name="link" maxlength="500" value="${esc(ex.link)}" placeholder="https://..."></label>
    <label class="field"><span>Notes</span><textarea name="notes" maxlength="2000">${esc(ex.notes)}</textarea></label>
  `, async (d) => {
    if (editing) { await api("/exchanges/" + ex.id, { method: "PUT", body: d }); toast("Saved"); }
    else { await api("/exchanges", { method: "POST", body: d }); toast("Secret Santa added"); }
  }, editing ? async () => {
    if (!confirm(`Delete "${ex.name}" with its members and wish lists? Gifts you logged stay, as direct gifts.`)) return false;
    await api("/exchanges/" + ex.id, { method: "DELETE" });
    return true;
  } : null);
}

function wishForm(w, m) {
  const editing = !!w.id;
  openSheet(editing ? `Edit wish for ${m.name}` : `Add wish for ${m.name}`, `
    <label class="field"><span>Item</span><input name="item" required maxlength="300" value="${esc(w.item)}" autocomplete="off"></label>
    <label class="field"><span>Link</span><input name="link" maxlength="500" value="${esc(w.link)}" placeholder="https://..."></label>
    <label class="field"><span>Price</span><input name="price" type="number" inputmode="decimal" step="0.01" min="0" value="${w.price ?? ""}" placeholder="0.00"></label>
    <label class="field"><span>Notes</span><textarea name="notes" maxlength="1000" placeholder="Size, color...">${esc(w.notes)}</textarea></label>
  `, async (d) => {
    if (editing) await api("/wishes/" + w.id, { method: "PUT", body: d });
    else await api("/wishes", { method: "POST", body: { ...d, member_id: m.id } });
    toast("Saved");
  }, editing ? async () => {
    if (!confirm(`Remove "${w.item}" from ${m.name}'s wish list?`)) return false;
    await api("/wishes/" + w.id, { method: "DELETE" });
    return true;
  } : null);
}

/* ---------- auth ---------- */
function showLogin() { $("#app").hidden = true; $("#login").hidden = false; $("#loginForm input").focus(); }
async function boot() {
  const me = await api("/me");
  if (!me.ok) return showLogin();
  $("#login").hidden = true; $("#app").hidden = false;
  await loadPeople();
  render();
}
$("#loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#loginError").textContent = "";
  try { await api("/login", { method: "POST", body: { password: e.target.password.value } }); e.target.reset(); boot(); }
  catch (err) { $("#loginError").textContent = err.message; }
});
$("#logoutBtn").onclick = async () => { await api("/logout", { method: "POST" }); showLogin(); };
boot();
