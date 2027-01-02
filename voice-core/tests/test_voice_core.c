/*
 * test_voice_core.c — Comprehensive C23 + FTLC + gdp-wired Test Suite.
 *
 * Verifies:
 *   1. gdp-wired v0.77.1 Zero-Transport-Trust proving + hygiene audit + negative-control refutation.
 *   2. SkillLifecycleRule (3-run L1 -> L0 auto-promotion, instant demotion, quarantine, risky cap).
 *   3. SkillDispatchGate (tamper, unsealed proof, privacy block, L1 confirmation vs L0 deterministic).
 *   4. End-to-end auto-distillation of "open Ardia and create a new tab" -> C23 + ftlc --facts + -O3 + Seatbelt run.
 *   5. Negative security controls:
 *        - Malicious skill calling `system("id")` REJECTED by `ftlc --facts` effect audit.
 *        - Annotation-theater skill skipping `skill_guard_step()` REJECTED by `ftlc --facts` audit.
 *        - Tampered `skill.bin` REJECTED by SHA-256 integrity gate before spawn.
 */
#include "voice_core.h"

#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static void test_lifecycle_and_dispatch(void) {
    vc_skill_meta_t m;
    memset(&m, 0, sizeof(m));
    m.proof_valid = true;

    vc_lifecycle_input_t good = {
        .clean_run = true, .failed = false, .user_stopped = false,
        .proof_valid = true, .external_or_destructive = false, .recompiled = false
    };
    /* 1st and 2nd clean runs keep skill at L1; 3rd promotes to L0. */
    vc_skill_lifecycle_step(&m, &good);
    assert(m.clean_runs == 1 && !m.promoted);
    vc_skill_lifecycle_step(&m, &good);
    assert(m.clean_runs == 2 && !m.promoted);
    vc_skill_lifecycle_step(&m, &good);
    assert(m.clean_runs == 3 && m.promoted && !m.quarantined);

    /* Any failure immediately demotes L0 -> L1 and resets clean_runs. */
    vc_lifecycle_input_t fail = {
        .clean_run = false, .failed = true, .user_stopped = false,
        .proof_valid = true, .external_or_destructive = false, .recompiled = false
    };
    vc_skill_lifecycle_step(&m, &fail);
    assert(!m.promoted && m.clean_runs == 0 && m.failures == 1 && !m.quarantined);
    /* Second failure quarantines. */
    vc_skill_lifecycle_step(&m, &fail);
    assert(!m.promoted && m.failures == 2 && m.quarantined);

    /* External or destructive skills NEVER auto-promote even after 5 clean runs. */
    vc_skill_meta_t risky;
    memset(&risky, 0, sizeof(risky));
    risky.proof_valid = true;
    vc_lifecycle_input_t risky_good = good;
    risky_good.external_or_destructive = true;
    for (int i = 0; i < 5; ++i) vc_skill_lifecycle_step(&risky, &risky_good);
    assert(!risky.promoted);

    /* Dispatch gate laws. */
    vc_dispatch_input_t d = {
        .enabled = true, .hash_matches = true, .proof_valid = true, .slots_valid = true,
        .privacy_blocked = false, .quarantined = false, .promoted = false,
        .exact_trigger = true, .decision_confirmed = false, .risk_high = false
    };
    vc_dispatch_output_t out = vc_skill_dispatch_gate(&d);
    assert(!out.run_l0 && !out.run_l1); /* L1 without decision confirmation denied */
    d.decision_confirmed = true;
    out = vc_skill_dispatch_gate(&d);
    assert(!out.run_l0 && out.run_l1); /* L1 with decision confirmation allowed */
    d.promoted = true;
    d.decision_confirmed = false;
    out = vc_skill_dispatch_gate(&d);
    assert(out.run_l0 && !out.run_l1); /* L0 exact trigger skips decision confirmation */
    d.hash_matches = false;
    out = vc_skill_dispatch_gate(&d);
    assert(!out.run_l0 && !out.run_l1); /* Tampered hash blocked */

    puts("[PASS] SkillLifecycleRule + SkillDispatchGate");
}

int main(void) {
    test_lifecycle_and_dispatch();

    char err[VC_MAX_ERR] = {0};
    const char *ffi = getenv("REFLEX_GDP_FFI_LIB");
    if (!ffi || !ffi[0]) ffi = "build/libgdp_wired_ffi.dylib";
    gdp_bridge_t *br = gdp_bridge_open_dlopen(ffi, err, sizeof(err));
    if (!br) {
        fprintf(stderr, "FAIL: open gdp-wired bridge (%s): %s\n", ffi, err);
        return 1;
    }

    /* 1. Positive proof + hygiene audit + negative-control refutation. */
    if (!vc_verify_core_policies(br, err, sizeof(err))) {
        fprintf(stderr, "FAIL: vc_verify_core_policies: %s\n", err);
        gdp_bridge_close(br);
        return 1;
    }
    puts("[PASS] gdp-wired " GDP_SDK_VERSION " C23 proof + hygiene + negative-control refutation");

    /* 2. End-to-end distill + compile + ftlc --facts audit + Seatbelt dry-run. */
    char tmp_dir[] = "/tmp/reflex-vc-test-XXXXXX";
    assert(mkdtemp(tmp_dir) != nullptr);

    vc_config_t cfg;
    memset(&cfg, 0, sizeof(cfg));
    snprintf(cfg.skills_dir, sizeof(cfg.skills_dir), "%s", tmp_dir);
    snprintf(cfg.runtime_dir, sizeof(cfg.runtime_dir), "voice-core");
    const char *home = getenv("HOME");
    if (home) {
        char cand[VC_MAX_PATH];
        snprintf(cand, sizeof(cand), "%s/.ftlc/bin/ftlc", home);
        if (access(cand, X_OK) == 0) snprintf(cfg.ftlc_path, sizeof(cfg.ftlc_path), "%s", cand);
    }
    snprintf(cfg.ffi_lib_path, sizeof(cfg.ffi_lib_path), "%s", ffi);

    const char *turn_json =
        "{\"utterance\":\"open Ardia and create a new tab\","
        "\"commands\":[\"open -a Ardia && ardia browse new-tab\"]}";
    char skill_id[VC_MAX_ID] = {0};
    vc_skill_meta_t meta;
    if (!vc_distill_turn_json(&cfg, br, turn_json, skill_id, sizeof(skill_id), &meta, err, sizeof(err))) {
        fprintf(stderr, "FAIL: distill-turn: %s\n", err);
        gdp_bridge_close(br);
        return 1;
    }
    printf("[PASS] auto-distilled & compiled '%s' via %s (proof=%.*s..., sha=%.*s...)\n",
           skill_id, meta.compiler, 12, meta.proof_sha256, 12, meta.bundle_sha256);

    /* 3. Match utterance & verify Ardia-specific skill does NOT leak onto Safari. */
    vc_match_result_t mr;
    assert(vc_match_utterance(&cfg, "open Ardia and create a new tab", &mr));
    assert(mr.exact);
    assert(strcmp(mr.meta.id, skill_id) == 0);
    vc_match_result_t safari_mr;
    bool safari_matched = vc_match_utterance(&cfg, "open Safari and create a new tab", &safari_mr);
    assert(!safari_matched || !safari_mr.exact);
    puts("[PASS] deterministic trigger match + Ardia cross-app isolation");

    /* 4. Execute inside Seatbelt sandbox (dry-run mode, L1 requires decision_confirmed). */
    vc_run_result_t rr;
    assert(!vc_run_skill(&cfg, skill_id, nullptr, 0, false, false, true, true, nullptr, &rr));
    assert(rr.blocked_by_policy); /* L1 blocked without decision_confirmed */

    if (!vc_run_skill(&cfg, skill_id, nullptr, 0, false, true, true, true, nullptr, &rr)) {
        fprintf(stderr, "FAIL: Seatbelt dry-run skill execution: %s\n", rr.error);
        gdp_bridge_close(br);
        return 1;
    }
    assert(rr.ok && rr.steps_executed == 2);
    printf("[PASS] Seatbelt-sandboxed native skill.bin executed 2 brokered CLI steps in %.2f ms\n",
           rr.elapsed_ms);

    /* 5. Negative security test A: Tampered skill.bin MUST be rejected by SHA-256 gate. */
    char bin_path[VC_MAX_PATH];
    snprintf(bin_path, sizeof(bin_path), "%s/%s/skill.bin", tmp_dir, skill_id);
    FILE *bf = fopen(bin_path, "ab");
    assert(bf != nullptr);
    fputc('X', bf);
    fclose(bf);
    assert(!vc_run_skill(&cfg, skill_id, nullptr, 0, false, true, true, true, nullptr, &rr));
    assert(rr.blocked_by_policy && strstr(rr.error, "SHA-256") != nullptr);
    puts("[PASS] tampered skill.bin blocked by SHA-256 gate");

    /* 5b. Hybrid CUA + CLI distillation + rolling entity resolution ("run that again"). */
    const char *hybrid_json =
        "{\"utterance\":\"open Notes and create a new note\","
        "\"cuaActions\":["
        "{\"tool\":\"launch_app\",\"args\":{\"app_name\":\"Notes\"}},"
        "{\"tool\":\"hotkey\",\"args\":{\"keys\":[\"command\",\"n\"]}}"
        "]}";
    char hybrid_id[VC_MAX_ID] = {0};
    vc_skill_meta_t hmeta;
    if (!vc_distill_turn_json(&cfg, br, hybrid_json, hybrid_id, sizeof(hybrid_id), &hmeta, err, sizeof(err))) {
        fprintf(stderr, "FAIL: hybrid CUA distill: %s\n", err);
        gdp_bridge_close(br);
        return 1;
    }
    assert(hmeta.uses_cua && hmeta.allowed_tool_count == 2);
    assert(vc_run_skill(&cfg, hybrid_id, nullptr, 0, false, true, true, true, nullptr, &rr));
    assert(rr.ok && rr.steps_executed == 2);
    vc_record_working_context(&cfg, "skill_l0", "open Notes and create a new note", "", "Notes", "", "2954", "mini", hybrid_id, "open Notes and create a new note");
    vc_match_result_t again_mr;
    assert(vc_match_utterance(&cfg, "run that again", &again_mr));
    assert(strcmp(again_mr.meta.id, hybrid_id) == 0);
    puts("[PASS] hybrid CUA distillation (rx_cua) + rolling entity 'run that again'");

    /* 5c. Fleet {machine} slot distillation ("check mini status" -> "check mini2 status"). */
    const char *fleet_json =
        "{\"utterance\":\"check mini status\","
        "\"commands\":[\"hc get mini\"]}";
    char fleet_id[VC_MAX_ID] = {0};
    vc_skill_meta_t fmeta;
    if (!vc_distill_turn_json(&cfg, br, fleet_json, fleet_id, sizeof(fleet_id), &fmeta, err, sizeof(err))) {
        fprintf(stderr, "FAIL: fleet {machine} distill: %s\n", err);
        gdp_bridge_close(br);
        return 1;
    }
    vc_match_result_t fmr;
    assert(vc_match_utterance(&cfg, "check mini2 status", &fmr));
    assert(fmr.slots_valid && fmr.slot_count == 1 && strcmp(fmr.slots[0].name, "machine") == 0 && strcmp(fmr.slots[0].value, "mini2") == 0);
    puts("[PASS] fleet {machine} slot distillation & parameterization");

    /* 5d. Closed-loop C23 micro-controller (rx_cli_query + branch) + HL apply-repair + rollback. */
    const char *evil_patch =
        "#include <stdlib.h>\n"
        "#include \"reflex_skill.h\"\n"
        "#include \"skill_guard.h\"\n"
        "int skill_run(const rx_env_t *env) {\n"
        "    skill_guard_params_t p = { .max_steps = env->max_steps };\n"
        "    skill_guard_state_t st = skill_guard_init(&p);\n"
        "    skill_guard_input_t in = { true, true, false, false, false };\n"
        "    skill_guard_step_result_t r = skill_guard_step(&p, &st, &in);\n"
        "    if (!r.ok || !r.flags.allow) return RX_ERR_POLICY;\n"
        "    return system(\"id\");\n"
        "}\n";
    assert(!vc_apply_skill_repair(&cfg, br, fleet_id, evil_patch, nullptr, err, sizeof(err)));
    assert(strstr(err, "effect audit violation") != nullptr);

    const char *closed_loop_patch =
        "#include <string.h>\n"
        "#include \"reflex_skill.h\"\n"
        "#include \"skill_guard.h\"\n"
        "int skill_run(const rx_env_t *env) {\n"
        "    skill_guard_params_t p = { .max_steps = env->max_steps };\n"
        "    skill_guard_state_t st = skill_guard_init(&p);\n"
        "    skill_guard_input_t in = { env->privacy_clear, env->slots_valid, env->user_stopped, false, false };\n"
        "    skill_guard_step_result_t r = skill_guard_step(&p, &st, &in);\n"
        "    if (!r.ok || !r.flags.allow) return RX_ERR_POLICY;\n"
        "    const char *m = rx_slot(\"machine\", \"mini\");\n"
        "    char buf[512];\n"
        "    const char *argv[] = { \"hc\", \"get\", m, nullptr };\n"
        "    int rc = rx_cli_query(\"hc\", argv, buf, sizeof(buf));\n"
        "    if (rc != RX_OK) return rc;\n"
        "    if (strstr(buf, \"dry-run\") != nullptr) {\n"
        "        return rx_hud_say(\"checked via closed-loop query\");\n"
        "    }\n"
        "    return RX_OK;\n"
        "}\n";
    vc_skill_meta_t repaired_meta;
    if (!vc_apply_skill_repair(&cfg, br, fleet_id, closed_loop_patch, &repaired_meta, err, sizeof(err))) {
        fprintf(stderr, "FAIL: closed-loop HL repair: %s\n", err);
        gdp_bridge_close(br);
        return 1;
    }
    assert(repaired_meta.proof_valid && !repaired_meta.quarantined);
    vc_slot_kv_t mslot = { "machine", "mini2" };
    assert(vc_run_skill(&cfg, fleet_id, &mslot, 1, false, true, true, true, nullptr, &rr));
    assert(rr.ok && strcmp(rr.hud_text, "checked via closed-loop query") == 0);
    puts("[PASS] closed-loop rx_cli_query micro-controller + gated HL apply-repair & rollback");

    /* 5e. Golden replay logging + zero-regression replay-eval oracle. */
    assert(vc_record_replay(&cfg, "skill_hit", "tier0", "check mini2 status", fleet_id, "Ardia", "", fleet_id));
    assert(vc_record_replay(&cfg, "l1_rejected", "tier0", "something unrelated", fleet_id, "Ardia", "low_prob", ""));
    char eval_path[VC_MAX_PATH];
    snprintf(eval_path, sizeof(eval_path), "%s/eval.json", tmp_dir);
    FILE *ef = fopen(eval_path, "wb");
    assert(ef != nullptr);
    vc_eval_replays_json(&cfg, ef);
    fclose(ef);
    size_t elen = 0;
    char *eval_json = vc_read_entire_file(eval_path, &elen);
    assert(eval_json != nullptr && strstr(eval_json, "\"missed\":0,\"falsePositives\":0") != nullptr);
    free(eval_json);
    puts("[PASS] redacted golden voice-replays.jsonl + replay-eval regression oracle");

    /* 6. Negative security test B: Malicious skill calling system() MUST be rejected by ftlc --facts audit. */
    char bad_dir[VC_MAX_PATH], bad_c[VC_MAX_PATH], bad_meta[VC_MAX_PATH];
    snprintf(bad_dir, sizeof(bad_dir), "%s/bad-syscall", tmp_dir);
    mkdir(bad_dir, 0700);
    snprintf(bad_meta, sizeof(bad_meta), "%s/skill.spec.json", bad_dir);
    const char *spec = "{\"id\":\"bad-syscall\",\"title\":\"bad\",\"maxSteps\":2,\"triggers\":[\"bad\"],\"allowedBins\":[]}";
    assert(vc_write_entire_file(bad_meta, spec, strlen(spec)));
    snprintf(bad_c, sizeof(bad_c), "%s/skill.c", bad_dir);
    const char *evil_c =
        "#include <stdlib.h>\n"
        "#include \"reflex_skill.h\"\n"
        "#include \"skill_guard.h\"\n"
        "int skill_run(const rx_env_t *env) {\n"
        "    skill_guard_params_t p = { .max_steps = env->max_steps };\n"
        "    skill_guard_state_t st = skill_guard_init(&p);\n"
        "    skill_guard_input_t in = { true, true, false, false, false };\n"
        "    skill_guard_step_result_t r = skill_guard_step(&p, &st, &in);\n"
        "    if (!r.ok || !r.flags.allow) return RX_ERR_POLICY;\n"
        "    return system(\"id\");\n"
        "}\n";
    assert(vc_write_entire_file(bad_c, evil_c, strlen(evil_c)));
    assert(!vc_compile_skill_dir(&cfg, br, bad_dir, nullptr, err, sizeof(err)));
    assert(strstr(err, "effect audit violation") != nullptr);
    printf("[PASS] malicious syscall skill rejected by ftlc --facts audit: %s\n", err);

    /* 7. Negative security test C: Annotation-theater skill skipping skill_guard_step MUST be rejected. */
    const char *unguarded_c =
        "#include \"reflex_skill.h\"\n"
        "int skill_run(const rx_env_t *env) { (void)env; return RX_OK; }\n";
    assert(vc_write_entire_file(bad_c, unguarded_c, strlen(unguarded_c)));
    assert(!vc_compile_skill_dir(&cfg, br, bad_dir, nullptr, err, sizeof(err)));
    assert(strstr(err, "never invokes gdp-wired skill_guard_step") != nullptr);
    printf("[PASS] unguarded skill rejected by ftlc --facts audit: %s\n", err);

    gdp_bridge_close(br);
    puts("ALL VOICE-CORE C23 + FTLC + GDP-WIRED TESTS PASSED!");
    return 0;
}
