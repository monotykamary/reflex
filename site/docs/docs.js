(() => {
  const PAGES = [
    { group: "Start Here", step: "00", title: "Overview & Quickstart", path: "/docs/", desc: "Architecture, requirements, and the 5-minute path on herdr-core." },
    { group: "Start Here", step: "01", title: "Install & First Launch", path: "/docs/install/", desc: "DMG to /Applications, herdr-core, Accessibility AccessGuide, Edge vs Menu Bar." },
    { group: "Start Here", step: "02", title: "Ask Bar & Routing", path: "/docs/routing/", desc: "jev-fabric, TypeSafe / Gemini / OpenAI / SubQ / OpenRouter / Vercel, /resume, @machine." },
    { group: "Start Here", step: "03", title: "For You Feed & Comments", path: "/docs/feed/", desc: "Reels-style feed, Stories autoplay, Hide HUD, slide comments, reflex post & phone doc reader." },
    { group: "Safety & Fleet", step: "04", title: "Permission Guard", path: "/docs/permissions/", desc: "Thin-Wall Intent Policy, hard-never guardrails, Away mode, hooks & gate-log." },
    { group: "Safety & Fleet", step: "05", title: "Other Macs", path: "/docs/machines/", desc: "hc machine add, SSH checks, Full Disk Access, session moves, reflex files." },
    { group: "Safety & Fleet", step: "06", title: "Reflex Link", path: "/docs/reflex-link/", desc: "Pair machines, test direct QUIC connections, and understand SSH fallback, terminal recovery and v6 compression." },
    { group: "Safety & Fleet", step: "07", title: "Sandboxes & Lanes", path: "/docs/sandboxes/", desc: "Cloud sandboxes (Instabox, Boat), templates, idle auto-pause & reflex lane." },
    { group: "Safety & Fleet", step: "08", title: "Profiles & Usage", path: "/docs/profiles/", desc: "7 harnesses, named accounts, reflex-keys single-holder sync & 5h/weekly bars." },
    { group: "Remote & Upgrade", step: "09", title: "Phone, voxl & Camera", path: "/docs/phone-and-desktops/", desc: "Tailscale HTTPS QR, mobile terminal, 60 fps voxl, Reflex Microphone & Reflex Camera." },
    { group: "Remote & Upgrade", step: "10", title: "Migrating from herdr", path: "/docs/migrating-from-herdr/", desc: "Why herdr-core is now recommended and one-click Move from herdr." }
  ];

  const norm = (p) => (p.endsWith("/") ? p : p + "/").replace(/index\.html\/$/, "");
  const current = norm(location.pathname);

  // Render sidebar navigation
  const sideEl = document.getElementById("docs-sidebar");
  if (sideEl) {
    const groups = [...new Set(PAGES.map((p) => p.group))];
    sideEl.innerHTML = groups
      .map((g) => {
        const items = PAGES.filter((p) => p.group === g)
          .map((p) => {
            const active = current === p.path ? " active" : "";
            return `<a class="nav-item${active}" href="${p.path}"><span class="step-n">${p.step}</span><span>${p.title}</span></a>`;
          })
          .join("");
        return `<div class="nav-group"><div class="nav-group-title">${g}</div>${items}</div>`;
      })
      .join("");
  }

  // Render Prev / Next pager automatically
  const pagerEl = document.getElementById("docs-pager");
  if (pagerEl) {
    const idx = PAGES.findIndex((p) => p.path === current);
    const prev = idx > 0 ? PAGES[idx - 1] : null;
    const next = idx >= 0 && idx < PAGES.length - 1 ? PAGES[idx + 1] : null;
    pagerEl.innerHTML =
      (prev
        ? `<a class="prev" href="${prev.path}"><span class="dir">← Previous</span><span class="ttl">${prev.title}</span></a>`
        : `<div></div>`) +
      (next
        ? `<a class="next" href="${next.path}"><span class="dir">Next →</span><span class="ttl">${next.title}</span></a>`
        : `<div></div>`);
  }

  // Auto-generate right-hand TOC from h2 & h3 in .doc
  const tocEl = document.getElementById("docs-toc");
  const headings = [...document.querySelectorAll(".doc h2[id], .doc h3[id]")];
  if (tocEl && headings.length) {
    tocEl.innerHTML =
      `<div class="toc-title">On this page</div>` +
      headings
        .map((h) => `<a class="${h.tagName === "H3" ? "sub" : ""}" href="#${h.id}">${h.textContent}</a>`)
        .join("");
    const links = [...tocEl.querySelectorAll("a")];
    const spy = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) {
            links.forEach((a) => a.classList.toggle("active", a.getAttribute("href") === `#${e.target.id}`));
          }
        });
      },
      { rootMargin: "-72px 0px -70% 0px" }
    );
    headings.forEach((h) => spy.observe(h));
  }

  // Mobile drawer
  const menuBtn = document.getElementById("menu-btn");
  const backdrop = document.getElementById("drawer-backdrop");
  const closeNav = () => document.body.classList.remove("nav-open");
  menuBtn?.addEventListener("click", () => document.body.classList.toggle("nav-open"));
  backdrop?.addEventListener("click", closeNav);

  // Copy buttons inside .code-block
  document.querySelectorAll("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const pre = btn.closest(".code-block")?.querySelector("pre");
      const text = pre ? pre.textContent.trim() : "";
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = "Copied";
      } catch {
        btn.textContent = "Select it";
      }
      setTimeout(() => { btn.textContent = "Copy"; }, 1600);
    });
  });

  // Quick-jump search modal (Cmd/Ctrl+K or /)
  const modal = document.createElement("div");
  modal.className = "search-modal";
  modal.innerHTML = `
    <div class="search-box" role="dialog" aria-label="Search Reflex docs">
      <input type="search" id="docs-search-input" placeholder="Jump to a guide (feed, stories, herdr-core, voxl, permissions, sandbox…)" autocomplete="off">
      <div class="search-results" id="docs-search-results"></div>
    </div>`;
  document.body.appendChild(modal);

  const input = modal.querySelector("#docs-search-input");
  const results = modal.querySelector("#docs-search-results");
  let sel = 0;
  let filtered = PAGES;

  const renderResults = (q = "") => {
    const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    // Rank whole words above partial matches (e.g. QUIC before Quickstart).
    const searchText = (p) => `${p.title} ${p.desc} ${p.group} ${p.path}`.toLowerCase();
    const score = (p) => {
      const words = searchText(p).split(/\W+/);
      return terms.filter((term) => words.includes(term)).length;
    };
    filtered = PAGES.filter((p) => terms.every((term) => searchText(p).includes(term)));
    if (terms.length) filtered.sort((a, b) => score(b) - score(a));
    sel = 0;
    results.innerHTML = filtered.length
      ? filtered
          .map(
            (p, i) =>
              `<a class="sr-item${i === 0 ? " sel" : ""}" href="${p.path}"><strong>${p.step} · ${p.title}</strong><span>${p.desc}</span></a>`
          )
          .join("")
      : `<div class="sr-item"><strong>No matching guide</strong><span>Try "herdr-core", "voxl", "camera", "permissions", or "profiles".</span></div>`;
  };

  const openSearch = () => {
    closeNav();
    modal.classList.add("open");
    input.value = "";
    renderResults("");
    input.focus();
  };
  const closeSearch = () => modal.classList.remove("open");

  // Close overlays before following a link, including same-page navigation.
  // A page restored from the back/forward cache retains its previous DOM.
  const closeOverlays = () => { closeSearch(); closeNav(); };
  document.addEventListener("click", (e) => {
    if (e.target.closest("a[href]")) closeOverlays();
  });
  window.addEventListener("pagehide", closeOverlays);

  document.getElementById("search-trigger")?.addEventListener("click", openSearch);
  modal.addEventListener("click", (e) => { if (e.target === modal) closeSearch(); });
  input.addEventListener("input", () => renderResults(input.value));
  input.addEventListener("keydown", (e) => {
    const rows = [...results.querySelectorAll("a.sr-item")];
    if (!rows.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); sel = (sel + 1) % rows.length; }
    else if (e.key === "ArrowUp") { e.preventDefault(); sel = (sel - 1 + rows.length) % rows.length; }
    else if (e.key === "Enter") { e.preventDefault(); rows[sel].click(); return; }
    rows.forEach((r, i) => r.classList.toggle("sel", i === sel));
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (modal.classList.contains("open")) {
        e.preventDefault();
        closeSearch();
        document.getElementById("search-trigger")?.focus();
      } else if (document.body.classList.contains("nav-open")) {
        closeNav();
        menuBtn?.focus();
      }
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      modal.classList.contains("open") ? closeSearch() : openSearch();
    } else if (e.key === "/" && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName ?? "")) {
      e.preventDefault();
      openSearch();
    }
  });

  // Hydrate latest download link from /appcast.xml
  fetch("/appcast.xml", { cache: "no-cache" })
    .then((r) => (r.ok ? r.text() : Promise.reject()))
    .then((xml) => {
      const item = new DOMParser().parseFromString(xml, "application/xml").querySelector("item");
      const enc = item?.querySelector("enclosure");
      if (!enc) return;
      const version = item.getElementsByTagName("sparkle:shortVersionString")[0]?.textContent ?? "";
      document.querySelectorAll("[data-get]").forEach((a) => { a.href = enc.getAttribute("url"); });
      document.querySelectorAll("[data-version]").forEach((el) => { el.textContent = `v${version}`; });
    })
    .catch(() => {});
})();
