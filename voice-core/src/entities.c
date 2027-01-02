/*
 * entities.c — Tiny Rolling Entity & Working-Context Ring (zero index, zero DB).
 *
 * Tracks the last concrete handles touched across L0/L1/Tier-1/Tier-2:
 *   - last_app, last_url, last_pr, last_machine, last_skill, last_utterance
 *   - last 5 redacted working-context entries (tier, summary, output snippet)
 *
 * Feeds BOTH directions:
 *   - Downward (L0/L1): resolves "that tab", "that PR", "run that again" in <1 ms.
 *   - Upward (Tier-2 Companion): supplies a ~100-token [Recent voice actions]
 *     context line so cross-tier follow-ups ("why is anh-1 offline?") work naturally.
 */
#include "voice_core.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

static void entities_path(const vc_config_t *cfg, char out[VC_MAX_PATH]) {
    /* Store alongside skills/ under ~/.reflex/voice-memory/entities.json */
    char dir[VC_MAX_PATH];
    snprintf(dir, sizeof(dir), "%s", cfg->skills_dir);
    char *slash = strrchr(dir, '/');
    if (slash && strcmp(slash, "/skills") == 0) {
        *slash = '\0';
        snprintf(out, VC_MAX_PATH, "%s/entities.json", dir);
    } else {
        snprintf(out, VC_MAX_PATH, "%s/entities.json", cfg->skills_dir);
    }
}

static const char *skip_ws(const char *p) {
    while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') ++p;
    return p;
}

static const char *parse_str(const char *p, char *dst, size_t cap) {
    p = skip_ws(p);
    if (*p != '"') return nullptr;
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
        if (n + 1u < cap) dst[n++] = ch;
    }
    if (*p != '"') return nullptr;
    if (cap > 0) dst[n] = '\0';
    return p + 1;
}

static const char *skip_val(const char *p) {
    p = skip_ws(p);
    if (*p == '"') { char t[4]; return parse_str(p, t, sizeof(t)); }
    if (*p == '{' || *p == '[') {
        char o = *p, c = (o == '{') ? '}' : ']';
        int d = 1; ++p;
        while (*p && d > 0) {
            if (*p == '"') { char t[4]; p = parse_str(p, t, sizeof(t)); if (!p) return nullptr; continue; }
            if (*p == o) ++d; else if (*p == c) --d;
            ++p;
        }
        return d == 0 ? p : nullptr;
    }
    while (*p && *p != ',' && *p != '}' && *p != ']' && *p != ' ' && *p != '\t' && *p != '\r' && *p != '\n') ++p;
    return p;
}

static const char *parse_u64(const char *p, uint64_t *out) {
    p = skip_ws(p);
    if (*p < '0' || *p > '9') return nullptr;
    uint64_t v = 0;
    while (*p >= '0' && *p <= '9') { v = v * 10ULL + (uint64_t)(*p - '0'); ++p; }
    *out = v;
    return p;
}

bool vc_load_entities(const vc_config_t *cfg, vc_entities_t *out) {
    memset(out, 0, sizeof(*out));
    char path[VC_MAX_PATH];
    entities_path(cfg, path);
    size_t len = 0;
    char *json = vc_read_entire_file(path, &len);
    if (!json) return false;

    const char *p = skip_ws(json);
    if (*p != '{') { free(json); return false; }
    ++p;
    while (true) {
        p = skip_ws(p);
        if (*p == '}') break;
        char k[64];
        p = parse_str(p, k, sizeof(k));
        if (!p) break;
        p = skip_ws(p);
        if (*p != ':') break;
        ++p;
        if (strcmp(k, "lastApp") == 0) p = parse_str(p, out->last_app, sizeof(out->last_app));
        else if (strcmp(k, "lastUrl") == 0) p = parse_str(p, out->last_url, sizeof(out->last_url));
        else if (strcmp(k, "lastPr") == 0) p = parse_str(p, out->last_pr, sizeof(out->last_pr));
        else if (strcmp(k, "lastMachine") == 0) p = parse_str(p, out->last_machine, sizeof(out->last_machine));
        else if (strcmp(k, "lastSkill") == 0) p = parse_str(p, out->last_skill, sizeof(out->last_skill));
        else if (strcmp(k, "lastUtterance") == 0) p = parse_str(p, out->last_utterance, sizeof(out->last_utterance));
        else if (strcmp(k, "updatedMs") == 0) p = parse_u64(p, &out->updated_ms);
        else if (strcmp(k, "recent") == 0) {
            p = skip_ws(p);
            if (*p == '[') {
                ++p;
                while (true) {
                    p = skip_ws(p);
                    if (*p == ']') { ++p; break; }
                    if (*p != '{') { p = nullptr; break; }
                    ++p;
                    vc_recent_action_t item;
                    memset(&item, 0, sizeof(item));
                    while (true) {
                        p = skip_ws(p);
                        if (*p == '}') { ++p; break; }
                        char rk[32];
                        p = parse_str(p, rk, sizeof(rk));
                        if (!p) break;
                        p = skip_ws(p);
                        if (*p != ':') { p = nullptr; break; }
                        ++p;
                        if (strcmp(rk, "tier") == 0) p = parse_str(p, item.tier, sizeof(item.tier));
                        else if (strcmp(rk, "summary") == 0) p = parse_str(p, item.summary, sizeof(item.summary));
                        else if (strcmp(rk, "output") == 0) p = parse_str(p, item.output, sizeof(item.output));
                        else if (strcmp(rk, "atMs") == 0) p = parse_u64(p, &item.at_ms);
                        else p = skip_val(p);
                        if (!p) break;
                        p = skip_ws(p);
                        if (*p == ',') { ++p; continue; }
                        if (*p == '}') { ++p; break; }
                        p = nullptr; break;
                    }
                    if (!p) break;
                    if (out->recent_count < VC_MAX_RECENT_ACTIONS) {
                        out->recent[out->recent_count++] = item;
                    }
                    p = skip_ws(p);
                    if (*p == ',') { ++p; continue; }
                    if (*p == ']') { ++p; break; }
                    p = nullptr; break;
                }
            } else {
                p = skip_val(p);
            }
        } else {
            p = skip_val(p);
        }
        if (!p) break;
        p = skip_ws(p);
        if (*p == ',') { ++p; continue; }
        if (*p == '}') break;
        break;
    }
    free(json);
    return true;
}

bool vc_save_entities(const vc_config_t *cfg, const vc_entities_t *e) {
    char path[VC_MAX_PATH];
    char tmp[VC_MAX_PATH + 8];
    entities_path(cfg, path);
    /* Ensure parent directory exists. */
    char parent[VC_MAX_PATH];
    snprintf(parent, sizeof(parent), "%s", path);
    char *slash = strrchr(parent, '/');
    if (slash) {
        *slash = '\0';
        for (char *p = parent + 1; *p; ++p) {
            if (*p == '/') { *p = '\0'; mkdir(parent, 0700); *p = '/'; }
        }
        mkdir(parent, 0700);
    }
    snprintf(tmp, sizeof(tmp), "%s.tmp", path);
    FILE *f = fopen(tmp, "wb");
    if (!f) return false;

    fputs("{\n", f);
    fputs("  \"lastApp\": ", f); vc_json_escape_to_file(f, e->last_app); fputs(",\n", f);
    fputs("  \"lastUrl\": ", f); vc_json_escape_to_file(f, e->last_url); fputs(",\n", f);
    fputs("  \"lastPr\": ", f); vc_json_escape_to_file(f, e->last_pr); fputs(",\n", f);
    fputs("  \"lastMachine\": ", f); vc_json_escape_to_file(f, e->last_machine); fputs(",\n", f);
    fputs("  \"lastSkill\": ", f); vc_json_escape_to_file(f, e->last_skill); fputs(",\n", f);
    fputs("  \"lastUtterance\": ", f); vc_json_escape_to_file(f, e->last_utterance); fputs(",\n", f);
    fprintf(f, "  \"updatedMs\": %llu,\n", (unsigned long long)e->updated_ms);
    fputs("  \"recent\": [", f);
    for (uint32_t i = 0; i < e->recent_count; ++i) {
        if (i > 0) fputs(", ", f);
        fputs("{\"tier\": ", f); vc_json_escape_to_file(f, e->recent[i].tier);
        fputs(", \"summary\": ", f); vc_json_escape_to_file(f, e->recent[i].summary);
        fputs(", \"output\": ", f); vc_json_escape_to_file(f, e->recent[i].output);
        fprintf(f, ", \"atMs\": %llu}", (unsigned long long)e->recent[i].at_ms);
    }
    fputs("]\n}\n", f);
    fclose(f);
    return rename(tmp, path) == 0;
}

void vc_record_working_context(const vc_config_t *cfg, const char *tier,
                               const char *summary, const char *output,
                               const char *app, const char *url, const char *pr,
                               const char *machine, const char *skill_id,
                               const char *utterance) {
    vc_entities_t e;
    vc_load_entities(cfg, &e);
    if (app && app[0]) vc_privacy_redact(app, e.last_app, sizeof(e.last_app));
    if (url && url[0]) vc_privacy_redact(url, e.last_url, sizeof(e.last_url));
    if (pr && pr[0]) snprintf(e.last_pr, sizeof(e.last_pr), "%s", pr);
    if (machine && machine[0]) snprintf(e.last_machine, sizeof(e.last_machine), "%s", machine);
    if (skill_id && skill_id[0]) snprintf(e.last_skill, sizeof(e.last_skill), "%s", skill_id);
    if (utterance && utterance[0]) vc_privacy_redact(utterance, e.last_utterance, sizeof(e.last_utterance));

    if (summary && summary[0]) {
        if (e.recent_count >= VC_MAX_RECENT_ACTIONS) {
            memmove(&e.recent[0], &e.recent[1],
                    (VC_MAX_RECENT_ACTIONS - 1u) * sizeof(vc_recent_action_t));
            e.recent_count = VC_MAX_RECENT_ACTIONS - 1u;
        }
        vc_recent_action_t *slot = &e.recent[e.recent_count++];
        memset(slot, 0, sizeof(*slot));
        snprintf(slot->tier, sizeof(slot->tier), "%s", tier ? tier : "local");
        vc_privacy_redact(summary, slot->summary, sizeof(slot->summary));
        if (output && output[0]) {
            vc_privacy_redact(output, slot->output, sizeof(slot->output));
        }
        slot->at_ms = vc_now_ms();
    }
    e.updated_ms = vc_now_ms();
    vc_save_entities(cfg, &e);
}
