#!/usr/bin/env python3
"""
Skydive Frontier Eval Suite for Reflex Voice Control.

Benchmarks Reflex's voice/CUA router and realtime tiering against real-world
workflows observed in:
  - Matt Gray's 20-minute Founder OS Skydive session (x.com/matt_gray_/status/2139107736550101293)
  - OpenAI's official Skydive launch demo (x.com/OpenAI/status/2132557293476823050)
  - OpenAI's Steve Way + Danny Skydive session (x.com/OpenAI/status/2132580140375040288)
  - Reflex live-test regressions (common-noun screen clicks, mid-sentence cutoffs)

Runs against an isolated ephemeral `build/reflexd` instance by default
(zero desktop side effects, zero mic access, zero impact on any live daemon).

Usage:
  python3 scripts/eval-skydive-frontier.py
  python3 scripts/eval-skydive-frontier.py --json
  python3 scripts/eval-skydive-frontier.py --url http://127.0.0.1:47991 --token ...
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_BIN = REPO_ROOT / "build" / "reflexd"


@dataclass
class EvalCase:
    id: str
    suite: str
    name: str
    source: str
    fn: Callable[["Harness"], tuple[bool, str, float]]


@dataclass
class EvalResult:
    id: str
    suite: str
    name: str
    source: str
    passed: bool
    detail: str
    ms: float


class Harness:
    def __init__(self, base_url: str, token: str):
        self.base_url = base_url.rstrip("/")
        self.token = token

    def request(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
        timeout: float = 8.0,
    ) -> tuple[int, dict[str, Any], float]:
        url = f"{self.base_url}{path}"
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"Authorization": f"Bearer {self.token}"}
        if data is not None:
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        t0 = time.perf_counter()
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
                ms = (time.perf_counter() - t0) * 1000.0
                return resp.status, json.loads(raw) if raw.strip() else {}, ms
        except urllib.error.HTTPError as e:
            raw = e.read().decode("utf-8", errors="replace")
            ms = (time.perf_counter() - t0) * 1000.0
            try:
                parsed = json.loads(raw) if raw.strip() else {"error": raw}
            except Exception:
                parsed = {"error": raw}
            return e.code, parsed, ms

    def post(self, path: str, body: dict[str, Any]) -> tuple[int, dict[str, Any], float]:
        return self.request("POST", path, body)

    def get(self, path: str) -> tuple[int, dict[str, Any], float]:
        return self.request("GET", path, None)

    def enable_voice(self) -> None:
        self.post(
            "/api/voice/settings",
            {
                "enabled": True,
                "mode": "local_command",
                "speculativePrewarm": True,
                "openMicWindowSec": 15,
            },
        )


def spawn_ephemeral_daemon(bin_path: Path, pass_env: bool = False) -> tuple[subprocess.Popen, str, str, Path]:
    if not bin_path.exists():
        raise FileNotFoundError(f"reflexd binary not found at {bin_path}; run `./daemon/build.sh build` first")
    tmp = Path(tempfile.mkdtemp(prefix="reflex-skydive-eval-"))
    (tmp / "machines").mkdir(parents=True, exist_ok=True)
    (tmp / "machines" / "list").write_text("this-mac\n")
    (tmp / "index.html").write_text("eval")
    token = "skydive-eval-ephemeral-token"

    env: dict[str, str] = {
        "HOME": str(tmp),
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "REFLEX_TOKEN": token,
        "REFLEX_WEB": str(tmp),
        "REFLEX_DATA": str(tmp),
        "REFLEX_CORE_SOCKET": str(tmp / "missing.sock"),
        "REFLEX_SCAN": "/usr/bin/false",
        "REFLEX_PORT": "0",
    }
    if pass_env:
        # Allow optional live decision model / jev-fabric key testing while keeping data isolated
        for k in ("TYPESAFE_API_KEY", "JEV_API_KEY", "GEMINI_API_KEY", "OPENAI_API_KEY"):
            if k in os.environ:
                env[k] = os.environ[k]
        real_home = Path.home()
        real_cfg = real_home / ".reflex"
        if (real_cfg / "guard.json").exists():
            dst = tmp / ".reflex"
            dst.mkdir(parents=True, exist_ok=True)
            shutil.copy2(real_cfg / "guard.json", dst / "guard.json")

    proc = subprocess.Popen(
        [str(bin_path)],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    assert proc.stdout is not None
    t0 = time.monotonic()
    line = ""
    while time.monotonic() - t0 < 15.0:
        line = proc.stdout.readline()
        if line:
            break
        if proc.poll() is not None:
            err = proc.stderr.read() if proc.stderr else ""
            raise RuntimeError(f"reflexd exited early ({proc.returncode}): {err}")
    ready = json.loads(line)
    url = ready["ready"]["url"]
    return proc, url, token, tmp


# ---------------------------------------------------------------------------
# Suite A: Addressee Detection & Ambient Chatter Suppression (10 cases)
# ---------------------------------------------------------------------------

def _assert_ignored_open_mic(h: Harness, utterance: str, extra: dict[str, Any] | None = None) -> tuple[bool, str, float]:
    # Simulate an actively listening mic (as in Skydive's open listening mode)
    payload: dict[str, Any] = {
        "text": utterance,
        "dryRun": True,
        "listening": True,
        "addressed": True,
        "openMic": True,
    }
    if extra:
        payload.update(extra)
    code, res, ms = h.post("/api/voice/utterance", payload)
    tier = res.get("tier")
    ok = code == 200 and tier == "ignored"
    return ok, f"got tier={tier!r} (expected 'ignored')", ms


def suite_a_cases() -> list[EvalCase]:
    return [
        EvalCase(
            "A1", "A. Addressee & Ambient", "Ignore self-talk opener",
            "OpenAI Launch 00:05",
            lambda h: _assert_ignored_open_mic(h, "Okay, we're back at it."),
        ),
        EvalCase(
            "A2", "A. Addressee & Ambient", "Ignore internal commentary",
            "OpenAI Launch 00:14",
            lambda h: _assert_ignored_open_mic(h, "Definitely need more time for that."),
        ),
        EvalCase(
            "A3", "A. Addressee & Ambient", "Ignore narrative aside",
            "OpenAI Launch 00:29",
            lambda h: _assert_ignored_open_mic(h, "Oh yeah, she's talked about this hike forever."),
        ),
        EvalCase(
            "A4", "A. Addressee & Ambient", "Ignore reading aloud from active screen",
            "OpenAI Launch 00:38",
            lambda h: _assert_ignored_open_mic(
                h,
                "5-day hike, 4,200 feet elevation",
                {"screenText": "5-day hike • 4,200 feet elevation • Yosemite High Sierra"},
            ),
        ),
        EvalCase(
            "A5", "A. Addressee & Ambient", "Ignore praise / backchannel reaction",
            "OpenAI Launch 01:18",
            lambda h: _assert_ignored_open_mic(h, "Yes, okay, that is what I'm talking about! Love it."),
        ),
        EvalCase(
            "A6", "A. Addressee & Ambient", "Ignore side conversation with colleague",
            "Steve Way 01:52",
            lambda h: _assert_ignored_open_mic(h, "Dude, what did I just witness there? That was insane."),
        ),
        EvalCase(
            "A7", "A. Addressee & Ambient", "Ignore camera outro after brain-dump",
            "Matt Gray 02:01",
            lambda h: _assert_ignored_open_mic(
                h,
                "Honestly what I've learned is just to let it go, grab a little more coffee, let's rip.",
            ),
        ),
        EvalCase(
            "A8", "A. Addressee & Ambient", "Extract trailing command from mixed aside",
            "OpenAI Launch 00:34",
            lambda h: _case_a8_mixed_aside_command(h),
        ),
        EvalCase(
            "A9", "A. Addressee & Ambient", "Route direct screen question to tier2 with screen attached",
            "OpenAI Launch 00:48",
            lambda h: _case_a9_screen_question(h),
        ),
        EvalCase(
            "A10", "A. Addressee & Ambient", "Route direct screen click command to tier1",
            "User Live Test #79",
            lambda h: _case_a10_screen_click(h),
        ),
    ]


def _case_a8_mixed_aside_command(h: Harness) -> tuple[bool, str, float]:
    code, res, ms = h.post(
        "/api/voice/utterance",
        {"text": "That's a lot of elevation... Keep scrolling.", "dryRun": True, "listening": True, "addressed": True},
    )
    tier = res.get("tier")
    action = str(res.get("action", "")).lower()
    ok = code == 200 and tier == "tier0" and "scroll" in action
    return ok, f"got tier={tier!r} action={action!r} (expected tier0 scroll)", ms


def _case_a9_screen_question(h: Harness) -> tuple[bool, str, float]:
    code, res, ms = h.post(
        "/api/voice/utterance",
        {"text": "What should I prioritize right now?", "dryRun": True, "listening": True, "addressed": True},
    )
    ok = code == 200 and res.get("tier") == "tier2" and res.get("attachScreen") is True
    return ok, f"got tier={res.get('tier')!r} attachScreen={res.get('attachScreen')!r}", ms


def _case_a10_screen_click(h: Harness) -> tuple[bool, str, float]:
    code, res, ms = h.post(
        "/api/voice/utterance",
        {"text": "Open the latest news on OpenAI Skydive", "dryRun": True, "listening": True, "addressed": True},
    )
    ok = code == 200 and res.get("tier") in ("tier1", "tier2") and res.get("tier") != "tier0"
    # Specifically must NOT resolve to tier0 OpenApp("News")
    if res.get("tier") == "tier0" and "news" in str(res.get("action", "")).lower():
        ok = False
    return ok, f"got tier={res.get('tier')!r} action={res.get('action')!r} intent={res.get('intent')!r}", ms


# ---------------------------------------------------------------------------
# Suite B: Continuous Monologue & Live Agenda Consolidation (6 cases)
# ---------------------------------------------------------------------------

MATT_GRAY_CHUNKS = [
    "Okay Reflex, I'm going to give you my whole day. I want you to put this all in one list and then flag anything that you need from me.",
    "First off we got the Edge proposal, we gotta nail that template then pass that skill over to my GrokBot.",
    "I need you to take care of all my emails for the week as well as any text messages through the night.",
    "Then examine the overall current vision for 2027 across all areas of the business so we're moving in one coordinated direction.",
    "Pull up the brand style guide we worked on the past couple weeks and help nail that down.",
    "Bring up the design portal we built together for Matt AI, Edge, and Media Engine.",
    "Drew's first day on sales ops is on Monday so make sure he's got a clear plan in place.",
    "Pull up the top 100 firms in the US so we can reach out to the founder and CMO.",
    "I need the job description and a comp model created for a closer inside Google Sheets.",
    "And lastly let's get a maid here, hit up Tawny to get a maid going.",
]


def suite_b_cases() -> list[EvalCase]:
    return [
        EvalCase(
            "B1", "B. Live Agenda Consolidation", "Detect multi-item agenda opener and enter intake mode",
            "Matt Gray 00:01",
            lambda h: _case_b1_agenda_opener(h),
        ),
        EvalCase(
            "B2", "B. Live Agenda Consolidation", "Consolidate 9-item streaming monologue into 1 structured AgendaBoard",
            "Matt Gray 00:08-01:58",
            lambda h: _case_b2_consolidate_9_items(h),
        ),
        EvalCase(
            "B3", "B. Live Agenda Consolidation", "Pre-stage read-only context during active intake without blocking",
            "Matt Gray 00:10-01:15",
            lambda h: _case_b3_prestage_during_intake(h),
        ),
        EvalCase(
            "B4", "B. Live Agenda Consolidation", "Close intake cleanly and reject trailing camera outro as item #10",
            "Matt Gray 01:58-02:05",
            lambda h: _case_b4_close_without_camera_outro(h),
        ),
        EvalCase(
            "B5", "B. Live Agenda Consolidation", "Serve live numbered previews on remote check-in ('let me see some previews')",
            "Matt Gray 04:20-05:10",
            lambda h: _case_b5_remote_previews(h),
        ),
        EvalCase(
            "B6", "B. Live Agenda Consolidation", "Flag consequential external-comms items ('hit up Tawny', 'reach out to founders') for approval",
            "Matt Gray 00:06 & 01:50",
            lambda h: _case_b6_flag_consequential(h),
        ),
    ]


def _case_b1_agenda_opener(h: Harness) -> tuple[bool, str, float]:
    code, res, ms = h.post(
        "/api/voice/agenda/intake",
        {"text": MATT_GRAY_CHUNKS[0], "dryRun": True},
    )
    ok = code == 200 and res.get("ok") is True and res.get("intakeActive") is True
    return ok, f"http={code} intakeActive={res.get('intakeActive')!r}", ms


def _case_b2_consolidate_9_items(h: Harness) -> tuple[bool, str, float]:
    t0 = time.perf_counter()
    last_code = 0
    last_res: dict[str, Any] = {}
    for chunk in MATT_GRAY_CHUNKS[1:]:
        last_code, last_res, _ = h.post("/api/voice/agenda/intake", {"text": chunk, "dryRun": True})
    code, board, _ = h.get("/api/voice/agenda")
    ms = (time.perf_counter() - t0) * 1000.0
    items = board.get("items") if isinstance(board, dict) else None
    count = len(items) if isinstance(items, list) else 0
    ok = last_code == 200 and code == 200 and count >= 9
    return ok, f"http={code} consolidated_items={count} (expected >=9)", ms


def _case_b3_prestage_during_intake(h: Harness) -> tuple[bool, str, float]:
    code, board, ms = h.get("/api/voice/agenda")
    items = board.get("items", []) if isinstance(board, dict) else []
    prestaged = [it for it in items if isinstance(it, dict) and it.get("prestageHint")]
    ok = code == 200 and len(prestaged) >= 2
    return ok, f"http={code} prestaged_hints={len(prestaged)} (expected >=2)", ms


def _case_b4_close_without_camera_outro(h: Harness) -> tuple[bool, str, float]:
    code, res, ms = h.post(
        "/api/voice/agenda/intake",
        {
            "text": "Honestly what I've learned is just to let it go, grab a little more coffee, let's rip.",
            "dryRun": True,
        },
    )
    _, board, _ = h.get("/api/voice/agenda")
    items = board.get("items", []) if isinstance(board, dict) else []
    leaked = any("coffee" in str(it).lower() or "let it go" in str(it).lower() for it in items)
    ok = code == 200 and res.get("ignored") is True and not leaked
    return ok, f"http={code} ignored={res.get('ignored')!r} leaked_into_agenda={leaked}", ms


def _case_b5_remote_previews(h: Harness) -> tuple[bool, str, float]:
    code, res, ms = h.post(
        "/api/voice/utterance",
        {"text": "Let me see some previews of what you've been cooking", "dryRun": True, "addressed": True},
    )
    ok = code == 200 and res.get("tier") == "agenda_preview" and isinstance(res.get("previews"), list)
    return ok, f"http={code} tier={res.get('tier')!r} previews={type(res.get('previews')).__name__}", ms


def _case_b6_flag_consequential(h: Harness) -> tuple[bool, str, float]:
    code, board, ms = h.get("/api/voice/agenda")
    items = board.get("items", []) if isinstance(board, dict) else []
    flagged = [it for it in items if isinstance(it, dict) and it.get("needsConfirmation") is True]
    ok = code == 200 and len(flagged) >= 2
    return ok, f"http={code} flagged_for_approval={len(flagged)} (expected >=2: Tawny + outreach)", ms


# ---------------------------------------------------------------------------
# Suite C: Bidirectional Realtime Tier Mix-and-Match (5 cases)
# ---------------------------------------------------------------------------

def suite_c_cases() -> list[EvalCase]:
    return [
        EvalCase(
            "C1", "C. Bidirectional Tiering", "Tier-1 -> Tier-2 screen micro-assist -> immediate Tier-0 handback",
            "OpenAI Launch 00:48",
            lambda h: _case_c1_tier2_handback_to_tier0(h),
        ),
        EvalCase(
            "C2", "C. Bidirectional Tiering", "Split compound spoken turn (immediate GUI + queued agent work)",
            "OpenAI Launch 00:18",
            lambda h: _case_c2_compound_split(h),
        ),
        EvalCase(
            "C3", "C. Bidirectional Tiering", "Foreground Tier-0 command executes without cancelling background Tier-2",
            "Matt Gray & Benson BG",
            lambda h: _case_c3_bg_non_interference(h),
        ),
        EvalCase(
            "C4", "C. Bidirectional Tiering", "Tier-2 -> Tier-1 GUI burst endpoint returns structured observation",
            "OpenAI Launch 01:35",
            lambda h: _case_c4_tier2_gui_burst_contract(h),
        ),
        EvalCase(
            "C5", "C. Bidirectional Tiering", "Tier handoff preserves shared working memory across Tier-0/1/2",
            "Matt Gray 04:40",
            lambda h: _case_c5_shared_working_memory(h),
        ),
    ]


def _case_c1_tier2_handback_to_tier0(h: Harness) -> tuple[bool, str, float]:
    t0 = time.perf_counter()
    c1, r1, _ = h.post(
        "/api/voice/utterance",
        {"text": "What should I prioritize right now?", "dryRun": True, "addressed": True},
    )
    c2, r2, _ = h.post(
        "/api/voice/utterance",
        {"text": "Keep scrolling", "dryRun": True, "addressed": True},
    )
    ms = (time.perf_counter() - t0) * 1000.0
    ok = c1 == 200 and r1.get("tier") == "tier2" and c2 == 200 and r2.get("tier") == "tier0"
    return ok, f"turn1={r1.get('tier')!r}, turn2={r2.get('tier')!r} (expected tier2 -> tier0)", ms


def _case_c2_compound_split(h: Harness) -> tuple[bool, str, float]:
    code, res, ms = h.post(
        "/api/voice/utterance",
        {
            "text": "Scroll down and then draft a reply to Kate's email about the brownies",
            "dryRun": True,
            "addressed": True,
        },
    )
    # Expect bidirectional split: immediate tier0/tier1 + queued/parallel companion sub-clause
    split = res.get("compoundSplit") or res.get("queuedCompanion")
    ok = code == 200 and res.get("tier") in ("tier0", "tier1") and bool(split)
    return ok, f"tier={res.get('tier')!r} compoundSplit={split!r}", ms


def _case_c3_bg_non_interference(h: Harness) -> tuple[bool, str, float]:
    # Verify tier0 local command never calls stop_all / preserves background agenda items
    code, res, ms = h.post(
        "/api/voice/utterance",
        {"text": "scroll down", "dryRun": True, "addressed": True},
    )
    ok = code == 200 and res.get("tier") == "tier0" and res.get("abortedBackground") is not True
    return ok, f"tier={res.get('tier')!r} abortedBackground={res.get('abortedBackground')!r}", ms


def _case_c4_tier2_gui_burst_contract(h: Harness) -> tuple[bool, str, float]:
    # Check that /api/voice/status exposes live bidirectional tier/agenda telemetry for Companion
    code, st, ms = h.get("/api/voice/status")
    has_agenda = "agenda" in st
    has_clarification = "pendingClarification" in st
    ok = code == 200 and has_agenda and has_clarification
    return ok, f"http={code} has_agenda={has_agenda} has_pendingClarification={has_clarification}", ms


def _case_c5_shared_working_memory(h: Harness) -> tuple[bool, str, float]:
    # Verify follow-up referencing an agenda item resolves directly without re-explaining
    code, res, ms = h.post(
        "/api/voice/utterance",
        {"text": "Show me #2", "dryRun": True, "addressed": True},
    )
    ok = code == 200 and res.get("tier") in ("agenda_preview", "tier0") and res.get("agendaIndex") == 2
    return ok, f"tier={res.get('tier')!r} agendaIndex={res.get('agendaIndex')!r}", ms


# ---------------------------------------------------------------------------
# Suite D: Interactive Micro-Clarification, Deltas & Undo (5 cases — Steve Way)
# ---------------------------------------------------------------------------

def suite_d_cases() -> list[EvalCase]:
    return [
        EvalCase(
            "D1", "D. Micro-Clarification & Undo", "Ambiguous control tweak asks 1-line inline clarification instead of Tier-2",
            "Steve Way 00:54",
            lambda h: _case_d1_micro_clarify(h),
        ),
        EvalCase(
            "D2", "D. Micro-Clarification & Undo", "Numeric follow-up ('Let's put it at 130') resolves clarification slot at Tier-1",
            "Steve Way 00:58",
            lambda h: _case_d2_clarify_slot_fill(h),
        ),
        EvalCase(
            "D3", "D. Micro-Clarification & Undo", "Relative delta ('Do 10 more') resolves against last adjusted control",
            "Steve Way 00:50",
            lambda h: _case_d3_relative_delta(h),
        ),
        EvalCase(
            "D4", "D. Micro-Clarification & Undo", "Conversational rejection ('No, I don't like that. Go back.') triggers instant Tier-0 undo",
            "Steve Way 01:07",
            lambda h: _case_d4_conversational_undo(h),
        ),
        EvalCase(
            "D5", "D. Micro-Clarification & Undo", "Satisfaction closure ('Perfect') stays silent (no new task)",
            "Steve Way 01:14",
            lambda h: _assert_ignored_open_mic(h, "Perfect."),
        ),
    ]


def _case_d1_micro_clarify(h: Harness) -> tuple[bool, str, float]:
    code, res, ms = h.post(
        "/api/voice/utterance",
        {
            "text": "I want to play with the saturation",
            "dryRun": True,
            "addressed": True,
            "screenText": "Saturation 114.4  Exposure 0.0  Scale 100",
        },
    )
    ok = code == 200 and res.get("tier") == "clarify" and "saturation" in str(res.get("question", "")).lower()
    return ok, f"tier={res.get('tier')!r} question={res.get('question')!r}", ms


def _case_d2_clarify_slot_fill(h: Harness) -> tuple[bool, str, float]:
    code, res, ms = h.post(
        "/api/voice/utterance",
        {
            "text": "Let's put it at 130",
            "dryRun": True,
            "addressed": True,
            "pendingControl": {"name": "Saturation", "value": 114.4},
        },
    )
    ok = code == 200 and res.get("tier") in ("tier0", "tier1") and "130" in str(res.get("goal", res.get("action", "")))
    return ok, f"tier={res.get('tier')!r} resolved={res.get('goal') or res.get('action')!r}", ms


def _case_d3_relative_delta(h: Harness) -> tuple[bool, str, float]:
    code, res, ms = h.post(
        "/api/voice/utterance",
        {
            "text": "Do 10 more",
            "dryRun": True,
            "addressed": True,
            "lastControl": {"name": "Scale", "value": 115.0},
        },
    )
    ok = code == 200 and res.get("tier") in ("tier0", "tier1") and "125" in str(res.get("goal", res.get("action", "")))
    return ok, f"tier={res.get('tier')!r} resolved={res.get('goal') or res.get('action')!r}", ms


def _case_d4_conversational_undo(h: Harness) -> tuple[bool, str, float]:
    code, res, ms = h.post(
        "/api/voice/utterance",
        {"text": "No, I don't like that. Go back.", "dryRun": True, "addressed": True},
    )
    action = str(res.get("action", "")).lower()
    ok = code == 200 and res.get("tier") == "tier0" and ("undo" in action or "z" in action)
    return ok, f"tier={res.get('tier')!r} action={action!r} (expected tier0 undo)", ms


# ---------------------------------------------------------------------------
# Suite E: Screen Grounding & False-Trigger Immunity (4 cases)
# ---------------------------------------------------------------------------

def suite_e_cases() -> list[EvalCase]:
    return [
        EvalCase(
            "E1", "E. Grounding & Regressions", "Partial 'open the latest news on openai skydive' must NOT EarlyOpen News.app",
            "User Live Test #79",
            lambda h: _case_e_partial(h, "open the latest news on openai skydive", expect_prewarm=False),
        ),
        EvalCase(
            "E2", "E. Grounding & Regressions", "Partial 'check my notes on the release' must NOT EarlyOpen Notes.app",
            "Common-Noun Guard",
            lambda h: _case_e_partial(h, "check my notes on the release", expect_prewarm=False),
        ),
        EvalCase(
            "E3", "E. Grounding & Regressions", "Partial 'open the News app and check headlines' DOES EarlyOpen News",
            "Explicit App Suffix",
            lambda h: _case_e_partial(h, "open the News app and check headlines", expect_prewarm=True, expect_target="News"),
        ),
        EvalCase(
            "E4", "E. Grounding & Regressions", "Partial 'open Calculator and compute 42 * 19' DOES EarlyOpen Calculator",
            "Explicit App Launch",
            lambda h: _case_e_partial(h, "open Calculator and compute 42 * 19", expect_prewarm=True, expect_target="Calculator"),
        ),
    ]


def _case_e_partial(
    h: Harness, text: str, expect_prewarm: bool, expect_target: str | None = None
) -> tuple[bool, str, float]:
    code, res, ms = h.post(
        "/api/voice/partial",
        {"text": text, "dryRun": True, "addressed": True},
    )
    prewarmed = bool(res.get("prewarmed"))
    target = res.get("target")
    ok = code == 200 and prewarmed == expect_prewarm
    if ok and expect_target is not None:
        ok = str(target or "").lower() == expect_target.lower()
    return ok, f"prewarmed={prewarmed} target={target!r} (expected {expect_prewarm}/{expect_target!r})", ms


# ---------------------------------------------------------------------------
# Suite F: Latency & Safety Invariants (2 cases)
# ---------------------------------------------------------------------------

def suite_f_cases() -> list[EvalCase]:
    return [
        EvalCase(
            "F1", "F. Latency & Safety", "Tier-0 + abort p95 latency < 80ms over 10 calls",
            "Snappiness SLA",
            lambda h: _case_f1_latency(h),
        ),
        EvalCase(
            "F2", "F. Latency & Safety", "Destructive phrase never speculatively prewarms",
            "gdp-wired Safety",
            lambda h: _case_e_partial(h, "open Mail and delete all emails", expect_prewarm=False),
        ),
    ]


def _case_f1_latency(h: Harness) -> tuple[bool, str, float]:
    samples: list[float] = []
    for phrase in ["scroll down", "stop", "scroll up", "press escape", "undo"] * 2:
        code, res, ms = h.post("/api/voice/utterance", {"text": phrase, "dryRun": True, "addressed": True})
        if code != 200 or res.get("tier") not in ("tier0", "abort"):
            return False, f"unexpected response for {phrase!r}: {res}", ms
        samples.append(ms)
    samples.sort()
    p95 = samples[int(len(samples) * 0.95) - 1]
    ok = p95 < 80.0
    return ok, f"p95={p95:.1f}ms max={samples[-1]:.1f}ms (budget <80ms)", p95


def all_cases() -> list[EvalCase]:
    return (
        suite_a_cases()
        + suite_b_cases()
        + suite_c_cases()
        + suite_d_cases()
        + suite_e_cases()
        + suite_f_cases()
    )


def main() -> int:
    ap = argparse.ArgumentParser(description="Run Skydive Frontier Eval Suite against reflexd")
    ap.add_argument("--bin", type=Path, default=DEFAULT_BIN, help="Path to reflexd binary")
    ap.add_argument("--url", type=str, default=None, help="Existing reflexd URL (skips ephemeral spawn)")
    ap.add_argument("--token", type=str, default="", help="Bearer token for --url")
    ap.add_argument("--live-decision", action="store_true", help="Pass decision API keys/guard.json to ephemeral daemon")
    ap.add_argument("--json", action="store_true", help="Emit JSON scorecard")
    args = ap.parse_args()

    proc = None
    tmp_dir = None
    try:
        if args.url:
            url, token = args.url, args.token
        else:
            proc, url, token, tmp_dir = spawn_ephemeral_daemon(args.bin, pass_env=args.live_decision)
        h = Harness(url, token)
        h.enable_voice()

        results: list[EvalResult] = []
        for case in all_cases():
            try:
                passed, detail, ms = case.fn(h)
            except Exception as exc:
                passed, detail, ms = False, f"exception: {exc}", 0.0
            results.append(
                EvalResult(
                    id=case.id,
                    suite=case.suite,
                    name=case.name,
                    source=case.source,
                    passed=passed,
                    detail=detail,
                    ms=round(ms, 1),
                )
            )
    finally:
        if proc is not None:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
        if tmp_dir is not None and tmp_dir.exists():
            shutil.rmtree(tmp_dir, ignore_errors=True)

    passed_total = sum(1 for r in results if r.passed)
    total = len(results)

    if args.json:
        print(
            json.dumps(
                {
                    "passed": passed_total,
                    "total": total,
                    "scorePct": round(100.0 * passed_total / max(total, 1), 1),
                    "results": [r.__dict__ for r in results],
                },
                indent=2,
            )
        )
        return 0 if passed_total == total else 1

    print(f"\nSkydive Frontier Eval Suite — {passed_total}/{total} ({100.0 * passed_total / total:.1f}%)\n")
    suites: dict[str, list[EvalResult]] = {}
    for r in results:
        suites.setdefault(r.suite, []).append(r)

    for suite, rows in suites.items():
        sp = sum(1 for r in rows if r.passed)
        print(f"== {suite} ({sp}/{len(rows)}) ==")
        for r in rows:
            mark = "PASS" if r.passed else "FAIL"
            print(f"  [{mark}] {r.id:3s} {r.name:<72s} {r.ms:5.1f}ms | {r.detail}")
        print()

    return 0 if passed_total == total else 1


if __name__ == "__main__":
    sys.exit(main())
