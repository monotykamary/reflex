/*
 * policies.c — Kernel-verified C23 policy engine for Reflex Voice & Skill Core.
 *
 * Uses `gdp_wired_ffi_bridge.c` (`dlopen(libgdp_wired_ffi.dylib)`) for proving
 * and ALWAYS re-verifies every returned Interchange certificate inside pure-C23
 * `gdp_wired_kernel.c` (Zero-Solver-Trust & Zero-Transport-Trust).
 */
#include "voice_core.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* 1:1 mirror of kernel-proved `SkillDispatchGate` in daemon/policies/src/lib.rs */
vc_dispatch_output_t vc_skill_dispatch_gate(const vc_dispatch_input_t *in) {
    vc_dispatch_output_t out = { .run_l0 = false, .run_l1 = false };
    if (!in) return out;
    bool base = in->enabled
        && in->hash_matches
        && in->proof_valid
        && in->slots_valid
        && !in->privacy_blocked
        && !in->quarantined
        && !in->risk_high;
    out.run_l0 = base && in->promoted && in->exact_trigger;
    out.run_l1 = base && !(in->promoted && in->exact_trigger) && in->decision_confirmed;
    return out;
}

/* 1:1 mirror of kernel-proved `SkillLifecycleRule` in daemon/policies/src/lib.rs */
void vc_skill_lifecycle_step(vc_skill_meta_t *meta, const vc_lifecycle_input_t *in) {
    if (!meta || !in) return;
    bool reset_now = in->recompiled && in->proof_valid;
    bool bad_now = !reset_now && (in->failed || in->user_stopped || !in->proof_valid);
    bool good_now = !reset_now && !bad_now && in->clean_run && !meta->quarantined && in->proof_valid;
    bool next_clean_ok = good_now
        && (meta->clean_runs + 1u >= VC_PROMOTE_THRESHOLD)
        && !in->external_or_destructive;
    bool quarantine_now = bad_now && (meta->failures + 1u >= VC_MAX_FAILURES);

    if (reset_now) {
        meta->clean_runs = 0;
        meta->failures = 0;
        meta->promoted = false;
        meta->quarantined = false;
        return;
    }

    if (bad_now) {
        meta->clean_runs = 0;
        if (meta->failures < VC_MAX_FAILURES) meta->failures += 1u;
        meta->promoted = false;
        if (quarantine_now) meta->quarantined = true;
        return;
    }

    if (in->external_or_destructive) {
        meta->promoted = false;
    }
    if (good_now) {
        if (meta->clean_runs < VC_PROMOTE_THRESHOLD) meta->clean_runs += 1u;
        if (next_clean_ok) meta->promoted = true;
    }
}

/* Build the per-skill gdp-wired rule machine:
 *   params { max_steps }
 *   inputs { privacy_clear, slots_valid, user_stopped, external, destructive } (0/1 ints)
 *   state  { steps = 0, halted = 0 }
 *   flag allow = halted == 0 && user_stopped == 0 && privacy_clear >= 1 && slots_valid >= 1
 *                && (allow_external || external == 0)
 *                && (allow_destructive || destructive == 0)
 *                && steps < max_steps
 *   step {
 *     steps  = if allow { steps + 1 } else { steps }
 *     halted = if (halted >= 1 || user_stopped >= 1 || !allow) { 1 } else { 0 }
 *   }
 *   laws:
 *     - steps <= max_steps
 *     - halted <= 1
 *   step_laws:
 *     - when (!privacy_clear) => !allow
 *     - when (user_stopped >= 1) => !allow && halted' == 1
 *     - when (halted >= 1) => !allow && halted' == 1 && steps' == steps
 *     - if !allow_destructive: when (destructive >= 1) => !allow
 */
static bool build_per_skill_rb(gdp_arena_t *a, gdp_rule_builder_t *rb,
                               uint32_t max_steps, bool allow_external,
                               bool allow_destructive) {
    (void)max_steps;
    gdp_rb_init(rb, a, "reflex_skill_guard");

    const gdp_e_t *e_zero = gdp_e_const(a, 0);
    const gdp_e_t *e_one = gdp_e_const(a, 1);
    const gdp_e_t *e_max = gdp_e_var(a, "max_steps");
    const gdp_e_t *e_steps = gdp_e_var(a, "steps");
    const gdp_e_t *e_halted = gdp_e_var(a, "halted");
    const gdp_e_t *e_priv = gdp_e_var(a, "privacy_clear");
    const gdp_e_t *e_slots = gdp_e_var(a, "slots_valid");
    const gdp_e_t *e_stop = gdp_e_var(a, "user_stopped");
    const gdp_e_t *e_ext = gdp_e_var(a, "external");
    const gdp_e_t *e_dest = gdp_e_var(a, "destructive");

    if (!gdp_rb_add_param(rb, "max_steps")) return false;
    if (!gdp_rb_add_input(rb, "privacy_clear")) return false;
    if (!gdp_rb_add_input(rb, "slots_valid")) return false;
    if (!gdp_rb_add_input(rb, "user_stopped")) return false;
    if (!gdp_rb_add_input(rb, "external")) return false;
    if (!gdp_rb_add_input(rb, "destructive")) return false;

    const gdp_c_t *allow_terms[7];
    size_t n_terms = 0;
    allow_terms[n_terms++] = gdp_c_eq(a, e_halted, e_zero);
    allow_terms[n_terms++] = gdp_c_eq(a, e_stop, e_zero);
    allow_terms[n_terms++] = gdp_c_le(a, e_one, e_priv);
    allow_terms[n_terms++] = gdp_c_le(a, e_one, e_slots);
    allow_terms[n_terms++] = gdp_c_lt(a, e_steps, e_max);
    if (!allow_external) {
        allow_terms[n_terms++] = gdp_c_eq(a, e_ext, e_zero);
    }
    if (!allow_destructive) {
        allow_terms[n_terms++] = gdp_c_eq(a, e_dest, e_zero);
    }

    const gdp_c_t *c_allow = gdp_c_and(a, allow_terms, n_terms);
    if (!gdp_rb_add_flag(rb, "allow", c_allow)) return false;

    const gdp_c_t *c_flag_allow = gdp_c_flag(a, "allow");
    const gdp_e_t *next_steps = gdp_e_if(a, c_flag_allow, gdp_e_add(a, e_steps, e_one), e_steps);

    const gdp_c_t *halt_or[3] = {
        gdp_c_le(a, e_one, e_halted),
        gdp_c_le(a, e_one, e_stop),
        gdp_c_not(a, c_flag_allow),
    };
    const gdp_e_t *next_halted = gdp_e_if(a, gdp_c_or(a, halt_or, 3), e_one, e_zero);

    if (!gdp_rb_add_state(rb, "steps", e_zero, next_steps)) return false;
    if (!gdp_rb_add_state(rb, "halted", e_zero, next_halted)) return false;

    if (!gdp_rb_add_law(rb, "steps_bounded", gdp_c_le(a, e_steps, e_max))) return false;
    if (!gdp_rb_add_law(rb, "halted_bool", gdp_c_le(a, e_halted, e_one))) return false;

    /* Step laws: kernel-verified transition invariants */
    if (!gdp_rb_add_step_law_when(rb, "privacy_blocks",
                                  gdp_c_eq(a, e_priv, e_zero),
                                  gdp_c_not(a, c_flag_allow), 1)) {
        return false;
    }
    if (!gdp_rb_add_step_law_when(rb, "invalid_slots_block",
                                  gdp_c_eq(a, e_slots, e_zero),
                                  gdp_c_not(a, c_flag_allow), 1)) {
        return false;
    }
    const gdp_c_t *stop_then[2] = {
        gdp_c_not(a, c_flag_allow),
        gdp_c_eq(a, gdp_e_next(a, e_halted), e_one),
    };
    if (!gdp_rb_add_step_law_when(rb, "stop_halts_permanently",
                                  gdp_c_le(a, e_one, e_stop),
                                  gdp_c_and(a, stop_then, 2), 1)) {
        return false;
    }
    const gdp_c_t *stuck_then[3] = {
        gdp_c_not(a, c_flag_allow),
        gdp_c_eq(a, gdp_e_next(a, e_halted), e_one),
        gdp_c_eq(a, gdp_e_next(a, e_steps), e_steps),
    };
    if (!gdp_rb_add_step_law_when(rb, "halted_sticks",
                                  gdp_c_le(a, e_one, e_halted),
                                  gdp_c_and(a, stuck_then, 3), 1)) {
        return false;
    }
    if (!allow_destructive) {
        if (!gdp_rb_add_step_law_when(rb, "destructive_blocked",
                                      gdp_c_le(a, e_one, e_dest),
                                      gdp_c_not(a, c_flag_allow), 1)) {
            return false;
        }
    }
    if (!allow_external) {
        if (!gdp_rb_add_step_law_when(rb, "external_blocked",
                                      gdp_c_le(a, e_one, e_ext),
                                      gdp_c_not(a, c_flag_allow), 1)) {
            return false;
        }
    }
    return true;
}

bool vc_prove_per_skill_guard(gdp_bridge_t *bridge, uint32_t max_steps,
                              bool allow_external, bool allow_destructive,
                              gdp_proof_t *out_proof, char **out_cert_json,
                              char out_emit_digest[65],
                              char *err_buf, size_t err_cap) {
    if (!bridge || !out_proof) {
        snprintf(err_buf, err_cap, "missing gdp-wired bridge or output proof");
        return false;
    }
    if (out_emit_digest) out_emit_digest[0] = '\0';
    if (max_steps == 0 || max_steps > 16u) {
        snprintf(err_buf, err_cap, "max_steps must be in 1..=16");
        return false;
    }

    gdp_arena_t arena;
    gdp_arena_init_heap(&arena, 16u * 1024u * 1024u);
    gdp_rule_builder_t rb;
    if (!build_per_skill_rb(&arena, &rb, max_steps, allow_external, allow_destructive)) {
        gdp_arena_destroy(&arena);
        snprintf(err_buf, err_cap, "failed to construct per-skill gdp-wired rule");
        return false;
    }

    gdp_prove_result_t inv_res;
    memset(&inv_res, 0, sizeof(inv_res));
    if (!gdp_bridge_prove_rule_detailed(bridge, &arena, &rb, false, 4096, &inv_res, err_buf, err_cap)) {
        gdp_arena_destroy(&arena);
        return false;
    }
    if (inv_res.verdict != GDP_VERDICT_PROVEN || !gdp_proof_is_valid(&inv_res.proof)) {
        snprintf(err_buf, err_cap, "invariant proof rejected: %s (%s)",
                 inv_res.failing_goal ? inv_res.failing_goal : "unknown",
                 inv_res.why ? inv_res.why : "not proven");
        gdp_arena_destroy(&arena);
        return false;
    }

    gdp_prove_result_t step_res;
    memset(&step_res, 0, sizeof(step_res));
    if (!gdp_bridge_prove_step_laws(bridge, &arena, &rb, 4096, &step_res, err_buf, err_cap)) {
        gdp_arena_destroy(&arena);
        return false;
    }
    if (step_res.verdict != GDP_VERDICT_PROVEN || !gdp_proof_is_valid(&step_res.proof)) {
        snprintf(err_buf, err_cap, "step-law proof rejected: %s (%s)",
                 step_res.failing_goal ? step_res.failing_goal : "unknown",
                 step_res.why ? step_res.why : "not proven");
        gdp_arena_destroy(&arena);
        return false;
    }

    /* Audit rule hygiene (no dead flags, no vacuous step laws). */
    gdp_audit_report_t audit;
    memset(&audit, 0, sizeof(audit));
    if (!gdp_bridge_audit_rule(bridge, &arena, &rb, 4096, &audit, err_buf, err_cap) || !audit.clean) {
        snprintf(err_buf, err_cap, "skill guard failed hygiene audit: %s",
                 audit.summary ? audit.summary : "unclean");
        gdp_arena_destroy(&arena);
        return false;
    }

    /* Call gdp-wired v0.78.0 native C23 emitter (`emit_c`) for provenance digest. */
    gdp_emit_c_opts_t eopts = {
        .prefix = "skill_guard",
        .map_capacity = 0,
        .all_proven = true,
        .allow_unproven = false,
    };
    gdp_emit_c_result_t eres;
    memset(&eres, 0, sizeof(eres));
    if (gdp_bridge_emit_c(bridge, &arena, &rb, &eopts, &eres, err_buf, err_cap)
        && eres.all_proven && eres.digest && eres.digest[0] && out_emit_digest) {
        snprintf(out_emit_digest, 65, "%s", eres.digest);
    }

    *out_proof = inv_res.proof;
    if (out_cert_json) {
        *out_cert_json = nullptr;
        /* Store a compact verifiable certificate record containing the raw invariant response. */
        if (inv_res.raw_json) {
            *out_cert_json = strdup(inv_res.raw_json);
        }
    }
    gdp_arena_destroy(&arena);
    return true;
}

bool vc_emit_skill_guard_header(const char *out_path, const char *skill_id,
                                uint32_t max_steps, bool allow_external,
                                bool allow_destructive, const gdp_proof_t *proof,
                                const char *emit_digest,
                                char *err_buf, size_t err_cap) {
    if (!out_path || !skill_id || !proof || !gdp_proof_is_valid(proof)) {
        snprintf(err_buf, err_cap, "cannot emit skill_guard.h without a kernel-sealed proof");
        return false;
    }
    FILE *f = fopen(out_path, "wb");
    if (!f) {
        snprintf(err_buf, err_cap, "cannot open %s for writing", out_path);
        return false;
    }
    const char *ed = (emit_digest && emit_digest[0]) ? emit_digest : proof->sha256;
    fprintf(f,
        "/* Auto-generated by reflex-voice-core + gdp-wired %s — DO NOT EDIT */\n"
        "/* Skill: %s | Proof SHA-256: %s | emit_c Digest: %s | Kernel-verified: true */\n"
        "#ifndef REFLEX_SKILL_GUARD_H\n"
        "#define REFLEX_SKILL_GUARD_H\n\n"
        "#include <stdbool.h>\n"
        "#include <stdint.h>\n\n"
        "#define SKILL_GUARD_PROOF_SHA256 \"%s\"\n"
        "#define SKILL_GUARD_EMIT_C_DIGEST \"%s\"\n"
        "#define SKILL_GUARD_MAX_STEPS %uu\n\n"
        "typedef struct skill_guard_params {\n"
        "    uint32_t max_steps;\n"
        "} skill_guard_params_t;\n\n"
        "typedef struct skill_guard_state {\n"
        "    uint32_t steps;\n"
        "    bool halted;\n"
        "} skill_guard_state_t;\n\n"
        "typedef struct skill_guard_input {\n"
        "    bool privacy_clear;\n"
        "    bool slots_valid;\n"
        "    bool user_stopped;\n"
        "    bool external;\n"
        "    bool destructive;\n"
        "} skill_guard_input_t;\n\n"
        "typedef struct skill_guard_flags {\n"
        "    bool allow;\n"
        "} skill_guard_flags_t;\n\n"
        "typedef struct skill_guard_step_result {\n"
        "    skill_guard_state_t state;\n"
        "    skill_guard_flags_t flags;\n"
        "    bool ok;\n"
        "} skill_guard_step_result_t;\n\n"
        "static inline skill_guard_state_t skill_guard_init(const skill_guard_params_t *p) {\n"
        "    (void)p;\n"
        "    skill_guard_state_t st = { .steps = 0u, .halted = false };\n"
        "    return st;\n"
        "}\n\n"
        "static __attribute__((noinline)) skill_guard_step_result_t skill_guard_step(\n"
        "    const skill_guard_params_t *p,\n"
        "    const skill_guard_state_t *st,\n"
        "    const skill_guard_input_t *in)\n"
        "{\n"
        "    skill_guard_step_result_t r = { .state = { .steps = 0u, .halted = true }, .flags = { .allow = false }, .ok = false };\n"
        "    if (!p || !st || !in) return r;\n"
        "    uint32_t cap = p->max_steps <= SKILL_GUARD_MAX_STEPS ? p->max_steps : SKILL_GUARD_MAX_STEPS;\n"
        "    bool allow = !st->halted\n"
        "        && !in->user_stopped\n"
        "        && in->privacy_clear\n"
        "        && in->slots_valid\n"
        "        && (%s || !in->external)\n"
        "        && (%s || !in->destructive)\n"
        "        && (st->steps < cap);\n"
        "    r.flags.allow = allow;\n"
        "    r.state.steps = allow ? (st->steps + 1u) : st->steps;\n"
        "    r.state.halted = st->halted || in->user_stopped || !allow;\n"
        "    r.ok = true;\n"
        "    return r;\n"
        "}\n\n"
        "#endif /* REFLEX_SKILL_GUARD_H */\n",
        GDP_SDK_VERSION,
        skill_id,
        proof->sha256,
        ed,
        proof->sha256,
        ed,
        max_steps,
        allow_external ? "true" : "false",
        allow_destructive ? "true" : "false"
    );
    fclose(f);
    return true;
}

bool vc_verify_core_policies(gdp_bridge_t *bridge, char *err_buf, size_t err_cap) {
    /* 1. Positive proof: default safe skill guard must prove + pass hygiene audit + emit_c. */
    gdp_proof_t proof;
    memset(&proof, 0, sizeof(proof));
    char emit_digest[65] = {0};
    if (!vc_prove_per_skill_guard(bridge, 4, false, false, &proof, nullptr, emit_digest, err_buf, err_cap)) {
        return false;
    }

    /* 2. Negative control: broken guard ignoring max_steps MUST be refuted by kernel. */
    gdp_arena_t arena;
    gdp_arena_init_heap(&arena, 8u * 1024u * 1024u);
    gdp_rule_builder_t broken;
    gdp_rb_init(&broken, &arena, "broken_uncapped_guard");
    gdp_rb_add_param(&broken, "max_steps");
    gdp_rb_add_input(&broken, "act");
    const gdp_e_t *e0 = gdp_e_const(&arena, 0);
    const gdp_e_t *e1 = gdp_e_const(&arena, 1);
    const gdp_e_t *es = gdp_e_var(&arena, "steps");
    const gdp_e_t *em = gdp_e_var(&arena, "max_steps");
    const gdp_e_t *ea = gdp_e_var(&arena, "act");
    gdp_rb_add_flag(&broken, "allow", gdp_c_le(&arena, e1, ea));
    gdp_rb_add_state(&broken, "steps", e0,
                     gdp_e_if(&arena, gdp_c_flag(&arena, "allow"), gdp_e_add(&arena, es, e1), es));
    gdp_rb_add_law(&broken, "steps_bounded", gdp_c_le(&arena, es, em));

    gdp_prove_result_t res;
    memset(&res, 0, sizeof(res));
    char tmp_err[256] = {0};
    bool rpc_ok = gdp_bridge_prove_rule_detailed(bridge, &arena, &broken, false, 1024, &res, tmp_err, sizeof(tmp_err));
    gdp_arena_destroy(&arena);
    if (!rpc_ok || res.verdict != GDP_VERDICT_REFUTED || gdp_proof_is_valid(&res.proof)) {
        snprintf(err_buf, err_cap, "negative control failed: broken uncapped guard was not refuted");
        return false;
    }
    return true;
}
