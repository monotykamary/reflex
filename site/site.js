(() => {
  // Split each headline into masked words; reveal them and fades on scroll, once.
  document.querySelectorAll(".rise").forEach((h) => {
    let i = 0;
    const split = (node) =>
      node.textContent
        .trim()
        .split(/\s+/)
        .map((w) => `<span class="m"><span class="w" style="--i:${i++}">${w}</span></span>`)
        .join(" ");
    const parts = h.querySelectorAll(".l");
    if (parts.length) parts.forEach((l) => { l.innerHTML = split(l); });
    else h.innerHTML = split(h);
  });

  const io = new IntersectionObserver(
    (entries) =>
      entries.forEach((e) => {
        if (e.isIntersecting) {
          e.target.classList.add("in");
          io.unobserve(e.target);
        }
      }),
    { rootMargin: "0px 0px -8% 0px" }
  );
  document.querySelectorAll(".rise, .fade").forEach((el) => io.observe(el));

  // Hero relaunch video stage (muted autoplay loop, unmute + restart on click, paused off-screen).
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const film = document.getElementById("film");
  if (film && film.tagName === "VIDEO") {
    const soundBtn = document.getElementById("film-sound");
    const soundLabel = document.getElementById("film-sound-label");
    const toggleBtn = document.getElementById("film-toggle");
    const bar = document.getElementById("film-bar");
    let userPaused = reduce;

    const syncUI = () => {
      if (soundBtn) {
        const unmuted = !film.muted;
        soundBtn.classList.toggle("live", unmuted);
        soundBtn.setAttribute("aria-label", unmuted ? "Mute relaunch film" : "Watch relaunch film with sound");
        const off = soundBtn.querySelector(".ic-off");
        const on = soundBtn.querySelector(".ic-on");
        if (off) off.hidden = unmuted;
        if (on) on.hidden = !unmuted;
        if (soundLabel) soundLabel.textContent = unmuted ? "Mute" : "Watch with sound";
      }
      if (toggleBtn) {
        const paused = film.paused;
        toggleBtn.setAttribute("aria-label", paused ? "Play video" : "Pause video");
        const p = toggleBtn.querySelector(".ic-pause");
        const pl = toggleBtn.querySelector(".ic-play");
        if (p) p.hidden = paused;
        if (pl) pl.hidden = !paused;
      }
    };

    if (reduce) {
      film.removeAttribute("autoplay");
      film.pause();
    }

    if (soundBtn) {
      soundBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (film.muted) {
          film.muted = false;
          film.currentTime = 0;
          userPaused = false;
          film.play().catch(() => {});
        } else {
          film.muted = true;
        }
        syncUI();
      });
    }

    const togglePlay = () => {
      if (film.paused) {
        userPaused = false;
        film.play().catch(() => {});
      } else {
        userPaused = true;
        film.pause();
      }
      syncUI();
    };

    if (toggleBtn) {
      toggleBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        togglePlay();
      });
    }
    film.addEventListener("click", togglePlay);
    film.addEventListener("play", syncUI);
    film.addEventListener("pause", syncUI);
    film.addEventListener("volumechange", syncUI);
    film.addEventListener("timeupdate", () => {
      if (bar && film.duration) bar.style.transform = `scaleX(${film.currentTime / film.duration})`;
    });

    new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) {
        if (!film.paused) film.pause();
      } else if (!userPaused) {
        film.play().catch(() => {});
      }
    }, { threshold: 0.15 }).observe(film);

    syncUI();
  }

  // Hydrate latest signed release directly from Sparkle's appcast.xml.
  const dl = (q) => document.querySelectorAll(q);
  fetch("appcast.xml", { cache: "no-cache" })
    .then((r) => (r.ok ? r.text() : Promise.reject()))
    .then((xml) => {
      const item = new DOMParser().parseFromString(xml, "application/xml").querySelector("item");
      const enc = item?.querySelector("enclosure");
      if (!enc) return Promise.reject();
      const version = item.getElementsByTagName("sparkle:shortVersionString")[0]?.textContent ?? "";
      const mb = Math.round(+enc.getAttribute("length") / 1e6);
      dl("[data-get]").forEach((a) => { a.href = enc.getAttribute("url"); });
      dl("[data-version]").forEach((v) => { v.textContent = `v${version}`; });
      dl("[data-get-fine]").forEach((d) => {
        d.textContent = `Version ${version}${mb ? ` · ${mb} MB` : ""} · Free and open source · macOS 26 · Apple Silicon`;
      });
      dl("[data-get-step]").forEach((d) => {
        d.textContent = `Reflex ${version}, signed and notarized. Updates itself automatically alongside herdr-core and jev-fabric.`;
      });
    })
    .catch(() => {
      dl("[data-get]").forEach((a) => { a.href = "https://github.com/monotykamary/reflex/releases/latest"; });
    });

  // Copy buttons for shell snippets.
  dl("[data-copy]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const target = btn.previousElementSibling;
      const text = target ? target.textContent.trim() : "";
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = "Copied";
      } catch {
        btn.textContent = "Select it";
      }
      setTimeout(() => { btn.textContent = "Copy"; }, 1600);
    })
  );
})();
