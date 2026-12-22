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

  // First-party iOS & iPhone Duo TestFlight Waitlist hydration & submission.
  const wlForm = document.getElementById("waitlist-form");
  if (wlForm) {
    const emailInput = wlForm.querySelector("#wl-email");
    const noteInput = wlForm.querySelector("#wl-note");
    const honeypotInput = wlForm.querySelector("#wl-company");
    const errorBox = wlForm.querySelector("[data-waitlist-error]");
    const offlineBox = wlForm.querySelector("[data-waitlist-offline]");
    const submitBtn = wlForm.querySelector("[data-waitlist-submit]");
    const submitLabel = wlForm.querySelector("[data-waitlist-submit-label]");
    const confirmBox = document.querySelector("[data-waitlist-confirm]");
    const confirmBadge = document.querySelector("[data-waitlist-badge]");
    const confirmTitle = document.querySelector("[data-waitlist-confirm-title]");
    const confirmSub = document.querySelector("[data-waitlist-confirm-sub]");
    const confirmEmail = document.querySelector("[data-waitlist-confirm-email]");
    const confirmPos = document.querySelector("[data-waitlist-position]");
    const confirmPosTotal = document.querySelector("[data-waitlist-pos-total]");
    const resetBtn = document.querySelector("[data-waitlist-reset]");
    const liveCounterEls = dl("[data-waitlist-counter]");
    const totalNumEls = dl("[data-waitlist-total]");
    const duoNumEls = dl("[data-waitlist-duo]");

    const renderStats = (count, duoCount) => {
      const safeCount = Number.isFinite(count) && count >= 0 ? count : null;
      const safeDuo = Number.isFinite(duoCount) && duoCount >= 0 ? duoCount : null;
      if (safeCount === null) return;

      totalNumEls.forEach((el) => { el.textContent = safeCount.toLocaleString(); });
      if (safeDuo !== null) {
        duoNumEls.forEach((el) => { el.textContent = safeDuo.toLocaleString(); });
      }

      const summary =
        safeCount === 0
          ? "Wave 1 open · Claim a founding spot"
          : safeDuo && safeDuo > 0
            ? `${safeCount.toLocaleString()} ${safeCount === 1 ? "tester" : "testers"} queued · ${safeDuo.toLocaleString()} on iPhone Duo`
            : `${safeCount.toLocaleString()} ${safeCount === 1 ? "tester" : "testers"} queued for TestFlight`;
      liveCounterEls.forEach((el) => { el.textContent = summary; });
    };

    fetch("/api/waitlist/stats", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((data) => {
        if (data && data.ok) renderStats(data.count, data.duoCount);
      })
      .catch(() => {
        // Static preview or offline fallback — keep graceful default copy.
        totalNumEls.forEach((el) => { if (el.textContent === "—") el.textContent = "Wave 1"; });
        duoNumEls.forEach((el) => { if (el.textContent === "—") el.textContent = "Priority"; });
      });

    const showError = (msg) => {
      if (offlineBox) offlineBox.hidden = true;
      if (errorBox) {
        errorBox.textContent = msg;
        errorBox.hidden = false;
      }
    };
    const clearAlerts = () => {
      if (errorBox) { errorBox.textContent = ""; errorBox.hidden = true; }
      if (offlineBox) offlineBox.hidden = true;
    };

    const isLikelyEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);

    wlForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      clearAlerts();

      const email = (emailInput?.value || "").trim().toLowerCase();
      if (!isLikelyEmail(email)) {
        showError("Please enter a valid Apple ID email address (e.g. you@icloud.com).");
        emailInput?.focus();
        return;
      }

      const devices = Array.from(wlForm.querySelectorAll('input[name="devices"]:checked')).map((el) => el.value);
      if (devices.length === 0) {
        showError("Select at least one Apple device so we send the right TestFlight build.");
        return;
      }

      const harnesses = Array.from(wlForm.querySelectorAll('input[name="harnesses"]:checked')).map((el) => el.value);
      const note = (noteInput?.value || "").trim();
      const company = honeypotInput?.value || "";

      if (submitBtn) submitBtn.disabled = true;
      if (submitLabel) submitLabel.textContent = "Reserving your spot…";

      try {
        const res = await fetch("/api/waitlist", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email, devices, harnesses, note, company }),
        });

        let payload = null;
        try {
          payload = await res.json();
        } catch {
          payload = null;
        }

        if (res.ok && payload && payload.ok) {
          const position = Number(payload.position) || 1;
          const total = Number(payload.total) || position;
          if (typeof payload.total === "number") {
            const currentDuo = Number(payload.duoCount);
            renderStats(payload.total, Number.isFinite(currentDuo) ? currentDuo : undefined);
          }

          if (confirmBadge) {
            confirmBadge.textContent = payload.alreadyRegistered ? "Already Registered" : "Spot Reserved";
          }
          if (confirmTitle) {
            confirmTitle.textContent = payload.alreadyRegistered
              ? "Your Apple ID is already in the TestFlight queue."
              : "You’re on the iOS & iPhone Duo TestFlight list.";
          }
          if (confirmSub) {
            confirmSub.textContent = payload.alreadyRegistered
              ? "Your original wave position is preserved — no need to register again."
              : `Registered for ${devices.join(", ")}. We’ll invite testers in wave order.`;
          }
          if (confirmEmail) confirmEmail.textContent = email;
          if (confirmPos) confirmPos.textContent = `#${position.toLocaleString()}`;
          if (confirmPosTotal) {
            confirmPosTotal.textContent = `of ${total.toLocaleString()} ${total === 1 ? "tester" : "testers"}`;
          }

          wlForm.hidden = true;
          if (confirmBox) confirmBox.hidden = false;
          return;
        }

        if (res.status === 400 || res.status === 429) {
          showError(payload?.error || "Could not complete signup. Please check your details and try again.");
          return;
        }

        if (offlineBox) offlineBox.hidden = false;
      } catch {
        if (offlineBox) offlineBox.hidden = false;
      } finally {
        if (submitBtn) submitBtn.disabled = false;
        if (submitLabel) submitLabel.textContent = "Reserve TestFlight Spot →";
      }
    });

    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        clearAlerts();
        if (confirmBox) confirmBox.hidden = true;
        wlForm.hidden = false;
        if (emailInput) {
          emailInput.value = "";
          emailInput.focus();
        }
        if (noteInput) noteInput.value = "";
      });
    }
  }

  // Smooth jump to waitlist focuses email gently when clicking TestFlight CTAs.
  dl('a[href="#testflight"]').forEach((link) => {
    link.addEventListener("click", () => {
      const target = document.getElementById("wl-email");
      if (target && !document.getElementById("waitlist-form")?.hidden) {
        setTimeout(() => target.focus({ preventScroll: true }), 420);
      }
    });
  });
})();
