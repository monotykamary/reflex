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

  // Interactive video stages. Videos with preload="none" start loading on first play.
  // Muted autoplay loop when visible, unmute + restart on click, single unmuted stage at a time, paused off-screen.
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const stages = [];
  document.querySelectorAll("[data-stage]").forEach((stageEl) => {
    const video = stageEl.querySelector("video");
    if (!video) return;
    const soundBtn = stageEl.querySelector("[data-stage-sound], #film-sound");
    const soundLabel = stageEl.querySelector("[data-stage-sound-label], #film-sound-label");
    const toggleBtn = stageEl.querySelector("[data-stage-toggle], #film-toggle");
    const bar = stageEl.querySelector("[data-stage-bar], #film-bar");
    const title = stageEl.getAttribute("data-stage-title") || "film";
    let userPaused = reduce;

    const syncUI = () => {
      if (soundBtn) {
        const unmuted = !video.muted;
        soundBtn.classList.toggle("live", unmuted);
        soundBtn.setAttribute("aria-label", unmuted ? `Mute ${title}` : `Watch ${title} with sound`);
        const off = soundBtn.querySelector(".ic-off");
        const on = soundBtn.querySelector(".ic-on");
        if (off) off.hidden = unmuted;
        if (on) on.hidden = !unmuted;
        if (soundLabel) soundLabel.textContent = unmuted ? "Mute" : "Watch with sound";
      }
      if (toggleBtn) {
        const paused = video.paused;
        toggleBtn.setAttribute("aria-label", paused ? `Play ${title}` : `Pause ${title}`);
        const p = toggleBtn.querySelector(".ic-pause");
        const pl = toggleBtn.querySelector(".ic-play");
        if (p) p.hidden = paused;
        if (pl) pl.hidden = !paused;
      }
    };

    const entry = { video, syncUI };
    stages.push(entry);

    if (reduce) {
      video.removeAttribute("autoplay");
      video.pause();
    }

    if (soundBtn) {
      soundBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (video.muted) {
          stages.forEach((other) => {
            if (other.video !== video) {
              other.video.muted = true;
              other.syncUI();
            }
          });
          video.muted = false;
          video.currentTime = 0;
          userPaused = false;
          video.play().catch(() => {});
        } else {
          video.muted = true;
        }
        syncUI();
      });
    }

    const togglePlay = () => {
      if (video.paused) {
        userPaused = false;
        video.play().catch(() => {});
      } else {
        userPaused = true;
        video.pause();
      }
      syncUI();
    };

    if (toggleBtn) {
      toggleBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        togglePlay();
      });
    }
    video.addEventListener("click", togglePlay);
    video.addEventListener("play", syncUI);
    video.addEventListener("pause", syncUI);
    video.addEventListener("volumechange", syncUI);
    video.addEventListener("timeupdate", () => {
      if (bar && video.duration) bar.style.transform = `scaleX(${video.currentTime / video.duration})`;
    });

    new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) {
        if (!video.paused) video.pause();
      } else if (!userPaused) {
        video.play().catch(() => {});
      }
    }, { threshold: 0.15 }).observe(video);

    syncUI();
  });

  // Hydrate latest signed release directly from Sparkle's appcast.xml.
  const dl = (q) => document.querySelectorAll(q);
  // Only the generic navigation button follows the device. The appcast is Mac-only.
  const apk = document.querySelector("[data-android]");
  if (apk && /Android/i.test(navigator.userAgent)) {
    dl("[data-platform-download]").forEach((link) => {
      link.removeAttribute("data-get");
      link.href = apk.href;
      link.textContent = "Get APK";
    });
    dl("[data-android]").forEach((link) => {
      const mac = link.parentElement.querySelector("[data-get]");
      if (!mac) return;
      mac.classList.replace("primary", "ghost");
      link.classList.replace("ghost", "primary");
      mac.before(link);
    });
  }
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
