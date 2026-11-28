(() => {
  const $ = (id) => document.getElementById(id);

  // ---- formatting -------------------------------------------------
  const inr = new Intl.NumberFormat("en-IN");
  function money(lakh) {
    return lakh >= 100
      ? { num: (lakh / 100).toFixed(2), unit: "crore" }
      : { num: lakh.toFixed(lakh < 10 ? 2 : 1), unit: "lakh" };
  }
  const moneyText = (lakh) => { const m = money(lakh); return `\u20B9${m.num} ${m.unit}`; };
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  // ---- searchable location dropdown ------------------------------
  const LOC = JSON.parse($("locData").textContent);
  const input = $("location"), list = $("locList"), combo = $("combo");
  let selected = (LOC.find((l) => l.name === input.value) || LOC[0]).name;
  let shown = [], active = -1;

  input.value = selected;

  function renderList(filter) {
    const q = (filter || "").trim().toLowerCase();
    shown = q ? LOC.filter((l) => l.name.toLowerCase().includes(q)) : LOC.slice();
    if (q) shown.sort((a, b) =>
      b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q));

    list.replaceChildren();
    if (!shown.length) {
      list.appendChild(el("li", "empty", "No location matches that search"));
      active = -1;
      return;
    }
    shown.forEach((l, i) => {
      const li = el("li");
      li.id = "opt-" + i;
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", String(l.name === selected));
      li.append(el("span", "name", l.name), el("span", "meta", `\u20B9${inr.format(l.ppsf)} per sq ft`));
      li.addEventListener("mousedown", (e) => { e.preventDefault(); choose(l.name); });
      list.appendChild(li);
    });
    const at = q ? 0 : shown.findIndex((l) => l.name === selected);
    setActive(at < 0 ? 0 : at);
  }

  function setActive(i) {
    const items = list.querySelectorAll("li[role=option]");
    items.forEach((li) => li.classList.remove("active"));
    active = i;
    if (i < 0 || !items[i]) { input.removeAttribute("aria-activedescendant"); return; }
    items[i].classList.add("active");
    input.setAttribute("aria-activedescendant", items[i].id);
    items[i].scrollIntoView({ block: "nearest" });
  }

  function openList(showAll) {
    renderList(showAll ? "" : input.value);
    list.hidden = false;
    combo.dataset.open = "true";
    input.setAttribute("aria-expanded", "true");
  }
  function closeList() {
    list.hidden = true;
    combo.dataset.open = "false";
    input.setAttribute("aria-expanded", "false");
  }
  function choose(name) {
    selected = name; input.value = name; closeList();
  }
  const findLoc = (text) =>
    LOC.find((l) => l.name.toLowerCase() === text.trim().toLowerCase());

  input.addEventListener("focus", () => { input.select(); openList(true); });
  input.addEventListener("click", () => { if (list.hidden) openList(true); });
  input.addEventListener("input", () => openList(false));
  input.addEventListener("blur", () => {
    const hit = findLoc(input.value);
    if (hit) selected = hit.name;
    input.value = selected;
    closeList();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (list.hidden) { openList(true); return; }
      if (!shown.length) return;
      const d = e.key === "ArrowDown" ? 1 : -1;
      setActive((active + d + shown.length) % shown.length);
    } else if (e.key === "Enter" && !list.hidden && active >= 0 && shown[active]) {
      e.preventDefault();
      choose(shown[active].name);
    } else if (e.key === "Escape") {
      closeList();
    }
  });
  $("comboBtn").addEventListener("mousedown", (e) => e.preventDefault());
  $("comboBtn").addEventListener("click", () => {
    if (list.hidden) { input.focus(); openList(true); } else { closeList(); }
  });

  // ---- form controls ---------------------------------------------
  const state = { bhk: 2, bath: 2 };
  const limits = { bhk: [1, 11], bath: [1, 10] };
  function setStep(key, v) {
    state[key] = Math.max(limits[key][0], Math.min(limits[key][1], v));
    $(key + "Out").textContent = state[key];
  }
  document.querySelectorAll(".stepper button").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.target;
      setStep(key, state[key] + Number(btn.dataset.step));
    });
  });

  const sqft = $("sqft"), range = $("sqftRange"), budget = $("budget");
  range.addEventListener("input", () => { sqft.value = range.value; });
  sqft.addEventListener("input", () => {
    const v = Number(sqft.value);
    if (v >= 300 && v <= 5000) range.value = v;
  });

  // ---- recent estimates ------------------------------------------
  const KEY = "recentEstimates";
  let recent = [];
  try { recent = JSON.parse(localStorage.getItem(KEY) || "[]"); } catch { recent = []; }

  function saveRecent(item) {
    recent = [item, ...recent.filter((r) =>
      !(r.location === item.location && r.sqft === item.sqft && r.bhk === item.bhk &&
        r.bath === item.bath && r.budget === item.budget))].slice(0, 5);
    try { localStorage.setItem(KEY, JSON.stringify(recent)); } catch { /* private mode */ }
    renderRecent();
  }
  function renderRecent() {
    $("recent").hidden = !recent.length;
    const box = $("chips");
    box.replaceChildren();
    recent.forEach((r) => {
      const b = el("button", "", `${r.location}, ${r.bhk} BHK, ${moneyText(r.price)}`);
      b.type = "button";
      b.addEventListener("click", () => {
        choose(r.location);
        sqft.value = r.sqft; if (r.sqft <= 5000) range.value = r.sqft;
        setStep("bhk", r.bhk); setStep("bath", r.bath);
        budget.value = r.budget || "";
        estimate(false);
      });
      box.appendChild(b);
    });
  }
  renderRecent();

  // ---- estimate ---------------------------------------------------
  const form = $("form"), err = $("formError"), btn = $("goBtn");
  const showError = (msg) => { err.textContent = msg; err.hidden = !msg; };

  async function estimate(remember) {
    showError("");
    const hit = findLoc(input.value);
    if (!hit) return showError("Pick a location from the list.");
    selected = hit.name; input.value = hit.name;
    if (!sqft.value) return showError("Enter the total area in sq ft.");

    btn.disabled = true; btn.textContent = "Estimating...";
    try {
      const res = await fetch("/api/predict", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          location: hit.name, total_sqft: sqft.value,
          bhk: state.bhk, bath: state.bath, budget: budget.value,
        }),
      });
      const data = await res.json();
      if (!res.ok) { showError(data.error || "Something went wrong."); return; }
      renderResult(data);
      if (remember) saveRecent({
        location: hit.name, sqft: Number(sqft.value), bhk: state.bhk, bath: state.bath,
        budget: budget.value ? Number(budget.value) : null, price: data.price,
      });
    } catch (e) {
      showError("Could not reach the server. Is app.py still running?");
    } finally {
      btn.disabled = false; btn.textContent = "Estimate price";
    }
  }
  form.addEventListener("submit", (e) => { e.preventDefault(); estimate(true); });

  function renderResult(d) {
    const inp = d.input;
    const m = money(d.price);
    const price = $("rPrice");
    price.textContent = "\u20B9" + m.num;
    price.appendChild(el("small", "", m.unit));

    const range_ = $("rRange");
    range_.hidden = false;
    range_.textContent = `Likely between ${moneyText(d.low)} and ${moneyText(d.high)}`;

    const diff = Math.round(((d.per_sqft - d.area_ppsf) / d.area_ppsf) * 100);
    const vs = Math.abs(diff) < 2 ? "in line with" : `${Math.abs(diff)}% ${diff > 0 ? "above" : "below"}`;
    $("rSub").textContent =
      `About \u20B9${inr.format(Math.round(d.per_sqft))} per sq ft, ${vs} the ${inp.location} median of \u20B9${inr.format(Math.round(d.area_ppsf))}.`;

    const rb = $("rBudget");
    if (d.budget.custom) {
      const gap = d.budget.value - d.price;
      rb.hidden = false;
      rb.textContent = Math.abs(gap) < 0.5
        ? `Your budget of ${moneyText(d.budget.value)} matches the estimate.`
        : `Your budget of ${moneyText(d.budget.value)} is ${moneyText(Math.abs(gap))} ${gap > 0 ? "above" : "below"} the estimate.`;
    } else {
      rb.hidden = true;
    }

    const p = d.peers;
    $("place").hidden = false;
    $("placeTitle").textContent = `Compared with ${p.n} similar homes (${p.label})`;
    const lo = Math.min(p.q10, d.price), hi = Math.max(p.q90, d.price);
    const span = hi - lo || 1;
    const pos = (v) => Math.max(0, Math.min(100, ((v - lo) / span) * 100));
    $("band").style.left = pos(p.q25) + "%";
    $("band").style.width = Math.max(1, pos(p.q75) - pos(p.q25)) + "%";
    $("tickMed").style.left = pos(p.median) + "%";
    $("pin").style.left = pos(d.price) + "%";
    $("tLow").textContent = `Lower end ${moneyText(p.q10)}`;
    $("tMed").textContent = `Median ${moneyText(p.median)}`;
    $("tHigh").textContent = `Upper end ${moneyText(p.q90)}`;
    const pct = Math.round(p.percentile);
    $("placeNote").textContent = pct >= 50
      ? `This estimate is higher than ${pct}% of these homes. The green band is where the middle half of them sit.`
      : `This estimate is lower than ${100 - pct}% of these homes. The green band is where the middle half of them sit.`;

    renderHomes(d);
  }

  // ---- similar homes and budget alternatives ---------------------
  function homeCard(h, ref, head) {
    const delta = h.delta;
    const kind = Math.abs(delta) < 0.5 ? "same" : delta < 0 ? "under" : "over";
    const card = el("article", "home " + (kind === "same" ? "" : kind));
    card.appendChild(el("h3", "", head === "location" ? h.location : `${inr.format(Math.round(h.sqft))} sq ft`));
    card.appendChild(el("p", "home-price", moneyText(h.price)));
    const specs = el("ul", "specs");
    const items = head === "location"
      ? [`${inr.format(Math.round(h.sqft))} sq ft`, `${h.bhk} BHK`, `${h.bath} bath`]
      : [`${h.bhk} BHK`, `${h.bath} bath`];
    items.forEach((t) => specs.appendChild(el("li", "", t)));
    card.appendChild(specs);
    card.appendChild(el("p", "per", `\u20B9${inr.format(Math.round(h.per_sqft))} per sq ft`));
    card.appendChild(el("span", "chip " + kind,
      kind === "same" ? `About the same as ${ref}`
        : `${moneyText(Math.abs(delta))} ${delta < 0 ? "below" : "above"} ${ref}`));
    return card;
  }

  function fillCards(box, items, ref, head, emptyText) {
    box.replaceChildren();
    if (!items.length) { box.appendChild(el("p", "empty-note", emptyText)); return; }
    items.forEach((h) => box.appendChild(homeCard(h, ref, head)));
  }

  let areaChart;
  function renderHomes(d) {
    const inp = d.input;
    const ref = d.budget.custom ? "your budget" : "the estimate";
    $("homesBlock").hidden = false;

    $("hereTitle").textContent = `Similar homes in ${inp.location}`;
    $("hereHint").textContent =
      `Real listings from the data, closest to ${inr.format(Math.round(inp.sqft))} sq ft and ${inp.bhk} BHK, compared with ${ref}.`;
    fillCards($("hereCards"), d.similar, ref, "size", "No similar listings found in this area.");

    $("altTitle").textContent = d.budget.custom ? "Other areas near your budget" : "Other areas at a similar price";
    $("altHint").textContent =
      `${inp.bhk} BHK homes outside ${inp.location}, priced near ${moneyText(d.budget.value)} with a similar size.`;
    fillCards($("altCards"), d.alternatives, ref, "location",
      "No homes in other areas match this budget and size. Try a different budget or area.");

    // chart: this area's listings with the estimate marked
    $("areaChartTitle").textContent = `Your home among ${d.area_points.length} listings in ${inp.location}`;
    const groups = {};
    d.area_points.forEach((p) => {
      const key = p.b >= 4 ? "4+ BHK" : `${p.b} BHK`;
      (groups[key] = groups[key] || []).push({ x: p.x, y: p.y });
    });
    const names = Object.keys(groups).sort();
    const datasets = names.map((n, i) => ({
      label: n, data: groups[n], backgroundColor: PALETTE[i % PALETTE.length] + "cc",
      pointRadius: 4, pointHoverRadius: 6,
    }));
    datasets.push({
      label: "Your estimate", data: [{ x: inp.sqft, y: d.price }],
      backgroundColor: "#f0a919", borderColor: "#241f4a", borderWidth: 3,
      pointRadius: 11, pointHoverRadius: 13, pointStyle: "rectRot",
    });
    if (areaChart) areaChart.destroy();
    areaChart = new Chart($("chArea"), {
      type: "scatter", data: { datasets },
      options: {
        plugins: {
          legend: { display: true, position: "bottom", labels: { usePointStyle: true, boxWidth: 8 } },
          tooltip: { callbacks: { label: (c) =>
            `${c.dataset.label}: ${inr.format(c.parsed.x)} sq ft, \u20B9${c.parsed.y.toFixed(1)} lakh` } },
        },
        scales: { x: axis("Area (sq ft)"), y: axis("Price (\u20B9 lakh)") },
      },
    });
  }

  // ---- market charts ---------------------------------------------
  const PALETTE = ["#2f8fe0", "#6f4fcf", "#12a38a", "#e8508f"];

  Chart.defaults.font.family = "'Figtree', system-ui, sans-serif";
  Chart.defaults.font.size = 12;
  Chart.defaults.color = "#6a6780";
  Chart.defaults.maintainAspectRatio = false;
  Chart.defaults.plugins.legend.display = false;
  Chart.defaults.plugins.tooltip.backgroundColor = "#241f4a";
  Chart.defaults.plugins.tooltip.padding = 10;
  Chart.defaults.plugins.tooltip.cornerRadius = 8;

  function axis(title, extra = {}) {
    return { title: title ? { display: true, text: title } : undefined,
             grid: { color: "#ebe8f3" }, border: { display: false }, ...extra };
  }

  async function loadStats() {
    let s;
    try { s = await (await fetch("/api/stats")).json(); } catch { return; }

    const k = s.kpis;
    $("kHomes").textContent = inr.format(k.homes);
    $("kLocs").textContent = k.locations;
    $("kPrice").textContent = moneyText(k.median_price);
    $("kPpsf").textContent = "\u20B9" + inr.format(Math.round(k.median_ppsf));

    if (s.metrics) {
      $("modelNote").textContent =
        `Prices are in lakh (1 lakh = 100,000 rupees). The estimate comes from a Ridge regression that explains ${(s.metrics.r2 * 100).toFixed(0)}% of the variation in price on test homes, with an average miss of ${moneyText(s.metrics.mae)}. The similar homes are real listings from the dataset.`;
    }

    new Chart($("chLoc"), {
      type: "bar",
      data: { labels: s.top_locations.labels,
              datasets: [{ data: s.top_locations.values, backgroundColor: "#6f4fcf", borderRadius: 4 }] },
      options: { indexAxis: "y",
        plugins: { tooltip: { callbacks: { label: (c) => `\u20B9${inr.format(c.parsed.x)} per sq ft` } } },
        scales: { x: axis("\u20B9 per sq ft", { beginAtZero: true }), y: { grid: { display: false }, border: { display: false } } } },
    });

    new Chart($("chHist"), {
      type: "bar",
      data: { labels: s.histogram.labels,
              datasets: [{ data: s.histogram.values, backgroundColor: "#9ae0d2", hoverBackgroundColor: "#12a38a",
                           borderRadius: 3, categoryPercentage: 1, barPercentage: .94 }] },
      options: {
        plugins: { tooltip: { callbacks: {
          title: (c) => `\u20B9${c[0].label} lakh`, label: (c) => `${inr.format(c.parsed.y)} homes` } } },
        scales: { x: axis("Price (\u20B9 lakh)", { grid: { display: false }, ticks: { maxRotation: 60, autoSkip: true } }),
                  y: axis("Homes") } },
    });

    new Chart($("chScatter"), {
      type: "scatter",
      data: { datasets: Object.entries(s.scatter).map(([name, pts], i) => ({
        label: name, data: pts, backgroundColor: PALETTE[i] + "bb", pointRadius: 3.5, pointHoverRadius: 6 })) },
      options: {
        plugins: { legend: { display: true, position: "bottom", labels: { usePointStyle: true, boxWidth: 8 } },
          tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${inr.format(c.parsed.x)} sq ft, \u20B9${c.parsed.y} lakh` } } },
        scales: { x: axis("Area (sq ft)"), y: axis("Price (\u20B9 lakh)") } },
    });

    new Chart($("chBhk"), {
      type: "bar",
      data: { labels: s.bhk.labels,
              datasets: [{ data: s.bhk.values, backgroundColor: PALETTE, borderRadius: 4 }] },
      options: {
        plugins: { tooltip: { callbacks: {
          label: (c) => `Median \u20B9${c.parsed.y.toFixed(0)} lakh`,
          afterLabel: (c) => `${inr.format(s.bhk.counts[c.dataIndex])} homes` } } },
        scales: { x: { grid: { display: false }, border: { display: false } }, y: axis("\u20B9 lakh", { beginAtZero: true }) } },
    });
  }

  loadStats();
  estimate(false); // show a first estimate with the default values
})();
