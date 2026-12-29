(() => {
  const PAGES = [
    { group: "Start Here", step: "00", title: "Overview & Quickstart", path: "/docs/", desc: "Architecture, requirements, and the 5-minute path on herdr-core." },
    { group: "Start Here", step: "01", title: "Install & First Launch", path: "/docs/install/", desc: "DMG to /Applications, herdr-core, Accessibility AccessGuide, Edge vs Menu Bar." },
    { group: "Start Here", step: "02", title: "Ask Bar & Routing", path: "/docs/routing/", desc: "jev-fabric, TypeSafe / Gemini / OpenAI / SubQ / OpenRouter / Vercel, /resume, @machine." },
    { group: "Start Here", step: "03", title: "For You Feed & Comments", path: "/docs/feed/", desc: "Reels-style feed, Stories autoplay, Hide HUD, slide comments, reflex post & phone doc reader." },
    { group: "Safety & Fleet", step: "04", title: "Permission Guard", path: "/docs/permissions/", desc: "Thin-Wall Intent Policy, hard-never guardrails, Away mode, hooks & gate-log." },
    { group: "Safety & Fleet", step: "05", title: "Other Macs", path: "/docs/machines/", desc: "hc machine add, SSH checks, folder permissions, session moves, reflex files." },
    { group: "Safety & Fleet", step: "06", title: "Reflex Link", path: "/docs/reflex-link/", desc: "Pair machines, test direct QUIC connections, and understand SSH fallback, terminal recovery and v6 compression." },
    { group: "Safety & Fleet", step: "07", title: "Sandboxes & Lanes", path: "/docs/sandboxes/", desc: "Cloud sandboxes (Google Cloud, Boat, Instabox), templates, idle lifecycle & reflex lane." },
    { group: "Safety & Fleet", step: "08", title: "Profiles & Usage", path: "/docs/profiles/", desc: "7 harnesses, named accounts, reflex-keys single-holder sync & 5h/weekly bars." },
    { group: "Safety & Fleet", step: "09", title: "Amp & standalone adapter", path: "/docs/amp/", desc: "Launch a named Amp profile, use Permission Guard, run Orb tasks from Codex or Claude, and import transcripts privately." },
    { group: "Remote & Upgrade", step: "10", title: "Phone, voxl & Camera", path: "/docs/phone-and-desktops/", desc: "Tailscale HTTPS QR, mobile terminal, 60 fps voxl, Reflex Microphone & Reflex Camera." },
    { group: "Remote & Upgrade", step: "11", title: "Migrating from herdr", path: "/docs/migrating-from-herdr/", desc: "Why herdr-core is now recommended and one-click Move from herdr." }
  ];

  const norm = (p) => (p.endsWith("/") ? p : p + "/").replace(/index\.html\/$/, "");
  let current = norm(location.pathname);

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

  // Mobile drawer
  const menuBtn = document.getElementById("menu-btn");
  const backdrop = document.getElementById("drawer-backdrop");
  const closeNav = () => document.body.classList.remove("nav-open");
  menuBtn?.addEventListener("click", () => document.body.classList.toggle("nav-open"));
  backdrop?.addEventListener("click", closeNav);

  // Keep whitespace literal so copy, selection and line continuations stay intact.
  function highlightShell(code) {
    const source = code.textContent;
    // The guides also contain an architecture diagram and a JSON credential array.
    if (!/^(?:reflex(?:-keys)?|hc|herdr|gcloud|boat|instabox|curl|brew|cargo)\s/m.test(source)) return;
    const parts = document.createDocumentFragment();
    // Color the verb too, so "reflex amp orb" stands apart from the project name.
    let command = true, verb = false;
    const tokens = /\\\n|\n|[ \t]+|#[^\n]*|&&|\|\|?|;|'[^'\n]*'|"(?:\\.|[^"\\\n])*"|[^\s|;&]+|./g;
    for (const [word] of source.matchAll(tokens)) {
      let kind;
      if (word === "\n") command = true;
      else if (/^[|;&]/.test(word)) {
        kind = "operator";
        command = true;
      } else if (word.startsWith("#")) kind = "comment";
      else if (!/^\s/.test(word) && word !== "\\\n") {
        if (command) {
          kind = "command";
          verb = word !== "curl" && word !== "sh";
        } else if (word.startsWith("-")) kind = "flag";
        else if (/^['"]/.test(word)) kind = "string";
        else if (verb) {
          kind = "command";
          verb = /^(amp|lane|link|permissions|machine|files|keys|profile|feed|server|integration)$/.test(word);
        }
        if (kind !== "command") verb = false;
        command = false;
      }
      if (!kind) {
        parts.append(word);
        continue;
      }
      const span = document.createElement("span");
      span.className = "sh-" + kind;
      span.textContent = word;
      parts.append(span);
    }
    code.replaceChildren(parts);
  }

  let spy, release;
  function renderGuide() {
    spy?.disconnect();
    document.getElementById("docs-toc").replaceChildren();
    sideEl.querySelectorAll("a").forEach((link) => {
      const active = link.pathname === current;
      link.classList.toggle("active", active);
      if (active) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
    if (release) release();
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
      spy = new IntersectionObserver(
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

    document.querySelectorAll(".code-block pre code").forEach(highlightShell);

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

  }
  renderGuide();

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
  // Keep the shell mounted when moving between guides. Static HTML links
  // still work without JS, in a new tab, and when a fetch fails.
  let pending;
  async function navigate(url, restore) {
    pending?.abort();
    const controller = pending = new AbortController();
    const path = norm(url.pathname);
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok || response.redirected) throw Error("Guide unavailable");
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      const article = page.querySelector("main.doc");
      if (!article || !article.querySelector("#docs-pager")) throw Error("Unknown layout");
      if (controller.signal.aborted) return;
      if (restore === undefined) {
        history.replaceState({ y: scrollY }, "", location.href);
        history.pushState({}, "", url);
      }
      current = path;
      document.title = page.title;
      document.querySelector('meta[name="description"]').content = page.querySelector('meta[name="description"]').content;
      document.querySelector("main.doc").replaceWith(article);
      renderGuide();
      article.tabIndex = -1;
      article.focus({ preventScroll: true });
      const anchor = url.hash && document.getElementById(decodeURIComponent(url.hash.slice(1)));
      if (restore == null && anchor) anchor.scrollIntoView({ behavior: "instant" });
      else scrollTo({ top: restore ?? 0, behavior: "instant" });
    } catch {
      if (!controller.signal.aborted) location.assign(url.href);
    }
  }
  document.addEventListener("click", (e) => {
    const link = e.target.closest("a[href]");
    if (!link || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey ||
        link.target || link.hasAttribute("download")) return;
    closeOverlays();
    pending?.abort();
    const url = new URL(link.href);
    const path = norm(url.pathname);
    if (url.origin !== location.origin || url.search || !PAGES.some(p => p.path === path)) return;
    if (path === current && url.hash) return;
    e.preventDefault();
    if (path === current && !location.hash) scrollTo({top: 0, behavior: "instant"});
    else navigate(url);
  });
  window.addEventListener("popstate", (event) => {
    pending?.abort();
    closeOverlays();
    if (norm(location.pathname) !== current) navigate(new URL(location.href), event.state?.y ?? null);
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
      release = () => {
        document.querySelectorAll("[data-get]").forEach((a) => { a.href = enc.getAttribute("url"); });
        document.querySelectorAll("[data-version]").forEach((el) => { el.textContent = `v${version}`; });
      };
      release();
    })
    .catch(() => {});
})();
