/*
 * replays.c — Redacted Golden Replay Log + HL Regression Oracle & Safe Skill Repair.
 *
 * Implements the two core Heuristic Learning (HL) primitives in pure ISO C23:
 *   1. `~/.reflex/voice-replays.jsonl` (Privacy-Shield-redacted, rolling cap 500):
 *      records real routing/matching outcomes (`skill_hit`, `l1_rejected`,
 *      `tier1_escalated`, `tier2_distilled`) and evaluates every golden case
 *      against `vc_match_utterance()` in milliseconds as a zero-regression oracle.
 *   2. `vc_apply_skill_repair()`: atomically swaps candidate `skill.c`, runs
 *      `gdp-wired` proof + `ftlc --facts` audit + `-O3` compile + `--probe` +
 *      Seatbelt dry-run, and rolls back `skill.c.bak` if ANY gate fails.
 */
#include "voice_core.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define VC_MAX_REPLAY_LINES 500u

static void replays_path(const vc_config_t *cfg, char out[VC_MAX_PATH]) {
    char base[VC_MAX_PATH];
    snprintf(base, sizeof(base), "%s", cfg->skills_dir);
    char *slash = strrchr(base, '/');
    if (slash) *slash = '\0';
    snprintf(out, VC_MAX_PATH, "%s/voice-replays.jsonl", base);
}

static void ensure_parent_dir(const char *path) {
    char parent[VC_MAX_PATH];
    snprintf(parent, sizeof(parent), "%s", path);
    char *slash = strrchr(parent, '/');
    if (!slash) return;
    *slash = '\0';
    for (char *p = parent + 1; *p; ++p) {
        if (*p == '/') {
            *p = '\0';
            mkdir(parent, 0700);
            *p = '/';
        }
    }
    mkdir(parent, 0700);
}

static const char *skip_ws(const char *p) {
    while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') ++p;
    return p;
}

static bool extract_json_str(const char *line, const char *key, char *out, size_t cap) {
    if (cap > 0) out[0] = '\0';
    char needle[96];
    snprintf(needle, sizeof(needle), "\"%s\":", key);
    const char *p = strstr(line, needle);
    if (!p) return false;
    p = skip_ws(p + strlen(needle));
    if (*p != '"') return false;
    ++p;
    size_t n = 0;
    while (*p && *p != '"') {
        char ch = *p++;
        if (ch == '\\' && *p) {
            char e = *p++;
            if (e == 'n') ch = '\n';
            else if (e == 'r') ch = '\r';
            else if (e == 't') ch = '\t';
            else ch = e;
        }
        if (n + 1u < cap) out[n++] = ch;
    }
    if (*p != '"') return false;
    if (cap > 0) out[n] = '\0';
    return true;
}

bool vc_record_replay(const vc_config_t *cfg, const char *outcome, const char *tier,
                      const char *utterance, const char *skill_id, const char *app,
                      const char *reason, const char *expected_skill) {
    if (!utterance || !utterance[0]) return false;
    char path[VC_MAX_PATH];
    replays_path(cfg, path);
    ensure_parent_dir(path);

    char red_utt[VC_MAX_TEXT];
    char red_reason[VC_MAX_TEXT];
    char red_app[128];
    vc_privacy_redact(utterance, red_utt, sizeof(red_utt));
    vc_privacy_redact(reason ? reason : "", red_reason, sizeof(red_reason));
    vc_privacy_redact(app ? app : "", red_app, sizeof(red_app));

    /* Compact file if it grows past rolling cap. */
    size_t existing_len = 0;
    char *existing = vc_read_entire_file(path, &existing_len);
    if (existing && existing_len > 0) {
        uint32_t lines = 0;
        for (size_t i = 0; i < existing_len; ++i) {
            if (existing[i] == '\n') ++lines;
        }
        if (lines >= VC_MAX_REPLAY_LINES) {
            uint32_t skip = lines - (VC_MAX_REPLAY_LINES - 50u);
            const char *cut = existing;
            while (skip > 0 && *cut) {
                if (*cut == '\n') --skip;
                ++cut;
            }
            char tmp[VC_MAX_PATH + 8];
            snprintf(tmp, sizeof(tmp), "%s.tmp", path);
            if (vc_write_entire_file(tmp, cut, strlen(cut))) {
                (void)rename(tmp, path);
            }
        }
    }
    free(existing);

    FILE *f = fopen(path, "ab");
    if (!f) return false;
    fprintf(f, "{\"atMs\":%llu,\"outcome\":", (unsigned long long)vc_now_ms());
    vc_json_escape_to_file(f, outcome ? outcome : "unknown");
    fputs(",\"tier\":", f);
    vc_json_escape_to_file(f, tier ? tier : "");
    fputs(",\"utterance\":", f);
    vc_json_escape_to_file(f, red_utt);
    fputs(",\"skill\":", f);
    vc_json_escape_to_file(f, skill_id ? skill_id : "");
    fputs(",\"expectedSkill\":", f);
    vc_json_escape_to_file(f, expected_skill ? expected_skill : "");
    fputs(",\"app\":", f);
    vc_json_escape_to_file(f, red_app);
    fputs(",\"reason\":", f);
    vc_json_escape_to_file(f, red_reason);
    fputs("}\n", f);
    fclose(f);
    return true;
}

void vc_print_replays_json(const vc_config_t *cfg, uint32_t limit, void *file_ptr) {
    FILE *out = (FILE *)file_ptr;
    char path[VC_MAX_PATH];
    replays_path(cfg, path);
    size_t len = 0;
    char *raw = vc_read_entire_file(path, &len);
    fputs("{\"ok\":true,\"replays\":[", out);
    if (raw && len > 0) {
        /* Count lines so we return only the trailing `limit` entries. */
        uint32_t total = 0;
        for (size_t i = 0; i < len; ++i) {
            if (raw[i] == '\n') ++total;
        }
        uint32_t skip = (limit > 0 && total > limit) ? (total - limit) : 0u;
        uint32_t idx = 0;
        bool first = true;
        char *p = raw;
        while (*p) {
            char *nl = strchr(p, '\n');
            if (nl) *nl = '\0';
            if (p[0] == '{') {
                if (idx >= skip) {
                    if (!first) fputc(',', out);
                    first = false;
                    fputs(p, out);
                }
                ++idx;
            }
            if (!nl) break;
            p = nl + 1;
        }
    }
    fputs("]}\n", out);
    free(raw);
}

void vc_eval_replays_json(const vc_config_t *cfg, void *file_ptr) {
    FILE *out = (FILE *)file_ptr;
    char path[VC_MAX_PATH];
    replays_path(cfg, path);
    size_t len = 0;
    char *raw = vc_read_entire_file(path, &len);

    uint32_t total = 0, golden_hits = 0, passed = 0, missed = 0, false_pos = 0;
    fputs("{\"ok\":true,\"failures\":[", out);
    bool first_fail = true;

    if (raw && len > 0) {
        char *p = raw;
        while (*p) {
            char *nl = strchr(p, '\n');
            if (nl) *nl = '\0';
            if (p[0] == '{') {
                char outcome[64], utt[VC_MAX_TEXT], skill[VC_MAX_ID], expected[VC_MAX_ID];
                extract_json_str(p, "outcome", outcome, sizeof(outcome));
                extract_json_str(p, "utterance", utt, sizeof(utt));
                extract_json_str(p, "skill", skill, sizeof(skill));
                extract_json_str(p, "expectedSkill", expected, sizeof(expected));
                if (utt[0]) {
                    ++total;
                    vc_match_result_t mr;
                    bool did_match = vc_match_utterance(cfg, utt, &mr) && mr.slots_valid;
                    const char *target = expected[0] ? expected : skill;

                    if (strcmp(outcome, "skill_hit") == 0 && target[0]) {
                        /* Skip replays for skills that have since been deleted. */
                        char sdir[VC_MAX_PATH];
                        snprintf(sdir, sizeof(sdir), "%s/%s/meta.json", cfg->skills_dir, target);
                        if (access(sdir, R_OK) != 0) {
                            if (!nl) break;
                            p = nl + 1;
                            continue;
                        }
                        ++golden_hits;
                        if (did_match && strcmp(mr.meta.id, target) == 0) {
                            ++passed;
                        } else {
                            ++missed;
                            if (!first_fail) fputc(',', out);
                            first_fail = false;
                            fputs("{\"kind\":\"missed_golden\",\"utterance\":", out);
                            vc_json_escape_to_file(out, utt);
                            fputs(",\"expected\":", out);
                            vc_json_escape_to_file(out, target);
                            fputs(",\"got\":", out);
                            vc_json_escape_to_file(out, did_match ? mr.meta.id : "");
                            fputc('}', out);
                        }
                    } else if (strcmp(outcome, "l1_rejected") == 0 && skill[0]) {
                        if (did_match && mr.exact && strcmp(mr.meta.id, skill) == 0) {
                            ++false_pos;
                            if (!first_fail) fputc(',', out);
                            first_fail = false;
                            fputs("{\"kind\":\"false_positive_exact\",\"utterance\":", out);
                            vc_json_escape_to_file(out, utt);
                            fputs(",\"skill\":", out);
                            vc_json_escape_to_file(out, skill);
                            fputc('}', out);
                        } else {
                            ++passed;
                        }
                    }
                }
            }
            if (!nl) break;
            p = nl + 1;
        }
    }
    free(raw);

    fprintf(out, "],\"summary\":{\"total\":%u,\"goldenHits\":%u,\"passed\":%u,\"missed\":%u,\"falsePositives\":%u}}\n",
            total, golden_hits, passed, missed, false_pos);
}

bool vc_apply_skill_repair(const vc_config_t *cfg, gdp_bridge_t *bridge,
                           const char *skill_id, const char *candidate_c,
                           vc_skill_meta_t *out_meta, char *err_buf, size_t err_cap) {
    if (!candidate_c || !candidate_c[0]) {
        snprintf(err_buf, err_cap, "empty candidate skill.c");
        return false;
    }
    char skill_dir[VC_MAX_PATH], c_path[VC_MAX_PATH], bak_path[VC_MAX_PATH];
    char bin_path[VC_MAX_PATH], bin_bak_path[VC_MAX_PATH], fail_path[VC_MAX_PATH];
    snprintf(skill_dir, sizeof(skill_dir), "%s/%s", cfg->skills_dir, skill_id);
    snprintf(c_path, sizeof(c_path), "%s/skill.c", skill_dir);
    snprintf(bak_path, sizeof(bak_path), "%s/skill.c.bak", skill_dir);
    snprintf(bin_path, sizeof(bin_path), "%s/skill.bin", skill_dir);
    snprintf(bin_bak_path, sizeof(bin_bak_path), "%s/skill.bin.bak", skill_dir);
    snprintf(fail_path, sizeof(fail_path), "%s/failure.json", skill_dir);

    vc_skill_meta_t prev_meta;
    if (!vc_load_skill_meta(skill_dir, &prev_meta, err_buf, err_cap)) {
        return false;
    }

    size_t orig_len = 0;
    char *orig_c = vc_read_entire_file(c_path, &orig_len);
    if (!orig_c) {
        snprintf(err_buf, err_cap, "cannot read existing skill.c");
        return false;
    }
    if (!vc_write_entire_file(bak_path, orig_c, orig_len)) {
        free(orig_c);
        snprintf(err_buf, err_cap, "failed backing up skill.c");
        return false;
    }
    free(orig_c);

    bool has_bin_bak = false;
    size_t orig_bin_len = 0;
    char *orig_bin = vc_read_entire_file(bin_path, &orig_bin_len);
    if (orig_bin) {
        if (vc_write_entire_file(bin_bak_path, orig_bin, orig_bin_len)) {
            chmod(bin_bak_path, 0755);
            has_bin_bak = true;
        }
        free(orig_bin);
    }

    if (!vc_write_entire_file(c_path, candidate_c, strlen(candidate_c))) {
        (void)rename(bak_path, c_path);
        if (has_bin_bak) unlink(bin_bak_path);
        snprintf(err_buf, err_cap, "failed writing candidate skill.c");
        return false;
    }

    /* Gate 1: Full gdp-wired proof + ftlc --facts audit + compile + --probe + SHA-256 pin. */
    vc_skill_meta_t meta;
    if (!vc_compile_skill_dir(cfg, bridge, skill_dir, &meta, err_buf, err_cap)) {
        char rb_err[128] = {0};
        (void)rename(bak_path, c_path);
        if (has_bin_bak) { (void)rename(bin_bak_path, bin_path); chmod(bin_path, 0755); }
        (void)vc_save_skill_meta(skill_dir, &prev_meta, rb_err, sizeof(rb_err));
        return false;
    }

    /* Gate 2: Reset quarantine into L1 probation & verify Seatbelt dry-run passes. */
    meta.quarantined = false;
    meta.promoted = false;
    meta.clean_runs = 0;
    meta.failures = 0;
    meta.updated_ms = vc_now_ms();
    char save_err[128] = {0};
    if (!vc_save_skill_meta(skill_dir, &meta, save_err, sizeof(save_err))) {
        (void)rename(bak_path, c_path);
        if (has_bin_bak) { (void)rename(bin_bak_path, bin_path); chmod(bin_path, 0755); }
        snprintf(err_buf, err_cap, "%s", save_err);
        return false;
    }

    /* Build default slot values (if any) for Seatbelt dry-run verification. */
    vc_slot_kv_t slots[VC_MAX_SLOTS];
    uint32_t sc = 0;
    for (uint32_t i = 0; i < meta.slot_count && sc < VC_MAX_SLOTS; ++i) {
        snprintf(slots[sc].name, sizeof(slots[sc].name), "%s", meta.slots[i].name);
        if (meta.slots[i].default_val[0]) {
            snprintf(slots[sc].value, sizeof(slots[sc].value), "%s", meta.slots[i].default_val);
        } else if (meta.slots[i].kind == VC_SLOT_HTTPS_URL) {
            snprintf(slots[sc].value, sizeof(slots[sc].value), "https://example.com");
        } else if (meta.slots[i].kind == VC_SLOT_NUMBER) {
            snprintf(slots[sc].value, sizeof(slots[sc].value), "42");
        } else if (meta.slots[i].kind == VC_SLOT_MACHINE) {
            snprintf(slots[sc].value, sizeof(slots[sc].value), "mini");
        } else {
            snprintf(slots[sc].value, sizeof(slots[sc].value), "Ardia");
        }
        ++sc;
    }

    vc_run_result_t rr;
    if (!vc_run_skill(cfg, skill_id, slots, sc, false, true, true, true, nullptr, &rr)) {
        /* Atomically restore BOTH skill.c AND skill.bin (matching prev_meta SHA-256!). */
        (void)rename(bak_path, c_path);
        if (has_bin_bak) { (void)rename(bin_bak_path, bin_path); chmod(bin_path, 0755); }
        (void)vc_save_skill_meta(skill_dir, &prev_meta, save_err, sizeof(save_err));
        snprintf(err_buf, err_cap, "repaired skill failed Seatbelt dry-run: %s", rr.error);
        return false;
    }

    unlink(bak_path);
    if (has_bin_bak) unlink(bin_bak_path);
    unlink(fail_path);
    if (out_meta) *out_meta = meta;
    return true;
}
