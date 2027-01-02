/*
 * matcher.c — Deterministic trigger matcher and typed slot validator for L0/L1 skills.
 *
 * Trigger patterns use lowercase normalized tokens with optional `{slot}` placeholders,
 * e.g. "open {app} and create a new tab" or "open {app} and go to {url}".
 *
 * Every extracted slot is strictly validated by kind before `SkillDispatchGate`
 * ever sees `slots_valid = true` (blocking leading `-` flag injection, control chars,
 * non-http(s) URLs, and unknown apps).
 */
#include "voice_core.h"

#include <ctype.h>
#include <dirent.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

static void normalize_phrase_case(const char *src, char *dst, size_t cap, bool lower) {
    size_t w = 0;
    bool prev_space = true;
    for (const unsigned char *p = (const unsigned char *)src; p && *p && w + 1u < cap; ++p) {
        unsigned char c = *p;
        if (c == '?' || c == '!' || c == ',' || c == ';' || c == '"' || c == '\'') {
            continue;
        }
        if (isspace(c)) {
            if (!prev_space) {
                dst[w++] = ' ';
                prev_space = true;
            }
            continue;
        }
        dst[w++] = lower ? (char)tolower(c) : (char)c;
        prev_space = false;
    }
    while (w > 0 && (dst[w - 1u] == ' ' || dst[w - 1u] == '.')) --w;
    dst[w] = '\0';
}

static void normalize_phrase(const char *src, char *dst, size_t cap) {
    normalize_phrase_case(src, dst, cap, true);
}

static bool is_all_digits(const char *s) {
    if (!s || !s[0]) return false;
    for (const unsigned char *p = (const unsigned char *)s; *p; ++p) {
        if (!isdigit(*p)) return false;
    }
    return true;
}

static bool app_exists_on_macos(const char *name) {
    if (!name || !name[0]) return false;
    static const char *const k_dirs[] = {
        "/Applications",
        "/System/Applications",
        "/System/Applications/Utilities",
        nullptr,
    };
    char candidate[VC_MAX_PATH];
    for (size_t i = 0; k_dirs[i] != nullptr; ++i) {
        DIR *d = opendir(k_dirs[i]);
        if (!d) continue;
        struct dirent *ent;
        while ((ent = readdir(d)) != nullptr) {
            size_t n = strlen(ent->d_name);
            if (n > 4u && strcmp(ent->d_name + n - 4u, ".app") == 0) {
                size_t base = n - 4u;
                if (base == strlen(name) && strncasecmp(ent->d_name, name, base) == 0) {
                    closedir(d);
                    return true;
                }
            }
        }
        closedir(d);
    }
    const char *home = getenv("HOME");
    if (home && home[0]) {
        snprintf(candidate, sizeof(candidate), "%s/Applications", home);
        DIR *d = opendir(candidate);
        if (d) {
            struct dirent *ent;
            while ((ent = readdir(d)) != nullptr) {
                size_t n = strlen(ent->d_name);
                if (n > 4u && strcmp(ent->d_name + n - 4u, ".app") == 0) {
                    size_t base = n - 4u;
                    if (base == strlen(name) && strncasecmp(ent->d_name, name, base) == 0) {
                        closedir(d);
                        return true;
                    }
                }
            }
            closedir(d);
        }
    }
    return false;
}

bool vc_validate_slot_value(vc_slot_kind_t kind, const char *value) {
    if (!value || !value[0]) return false;
    size_t len = strlen(value);
    if (len > 384u) return false;
    /* Block leading `-` flag injection and control chars for ALL slot kinds. */
    if (value[0] == '-') return false;
    for (size_t i = 0; i < len; ++i) {
        unsigned char c = (unsigned char)value[i];
        if (c < 0x20u || c == 0x7fu) return false;
    }

    switch (kind) {
    case VC_SLOT_INSTALLED_APP:
        if (len > 80u) return false;
        for (size_t i = 0; i < len; ++i) {
            unsigned char c = (unsigned char)value[i];
            if (!(isalnum(c) || c == ' ' || c == '.' || c == '-' || c == '_')) return false;
        }
        return app_exists_on_macos(value);

    case VC_SLOT_HTTPS_URL:
        if (strncmp(value, "https://", 8) != 0 && strncmp(value, "http://", 7) != 0) {
            return false;
        }
        for (size_t i = 0; i < len; ++i) {
            if (isspace((unsigned char)value[i])) return false;
        }
        return true;

    case VC_SLOT_NUMBER:
        for (size_t i = 0; i < len; ++i) {
            if (!isdigit((unsigned char)value[i])) return false;
        }
        return len <= 12u;

    case VC_SLOT_MACHINE:
        if (len > 48u) return false;
        for (size_t i = 0; i < len; ++i) {
            unsigned char c = (unsigned char)value[i];
            if (!(isalnum(c) || c == '-' || c == '_' || c == '.')) return false;
        }
        return true;

    case VC_SLOT_SHORT_TEXT:
    default:
        if (len > 160u) return false;
        for (size_t i = 0; i < len; ++i) {
            char c = value[i];
            if (c == '`' || c == '$' || c == ';' || c == '|' || c == '&' || c == '<' || c == '>') {
                return false;
            }
        }
        return true;
    }
}

static size_t split_words(const char *s, char words[32][64]) {
    size_t n = 0;
    const char *p = s;
    while (*p && n < 32u) {
        while (*p == ' ') ++p;
        if (!*p) break;
        size_t w = 0;
        while (*p && *p != ' ') {
            if (w + 1u < 64u) words[n][w++] = *p;
            ++p;
        }
        words[n][w] = '\0';
        ++n;
    }
    return n;
}

static bool match_single_pattern(const char *pattern_raw, const char *utt_raw,
                                 const vc_skill_meta_t *meta,
                                 vc_slot_kv_t *out_slots, uint32_t *out_count) {
    char pat_norm[VC_MAX_TEXT];
    char utt_norm[VC_MAX_TEXT];
    char utt_orig[VC_MAX_TEXT];
    normalize_phrase(pattern_raw, pat_norm, sizeof(pat_norm));
    normalize_phrase(utt_raw, utt_norm, sizeof(utt_norm));
    normalize_phrase_case(utt_raw, utt_orig, sizeof(utt_orig), false);

    char pwords[32][64];
    char uwords[32][64];
    char uwords_orig[32][64];
    size_t pn = split_words(pat_norm, pwords);
    size_t un = split_words(utt_norm, uwords);
    size_t uon = split_words(utt_orig, uwords_orig);
    if (pn == 0 || un == 0 || un != uon) return false;

    *out_count = 0;
    size_t pi = 0;
    size_t ui = 0;
    while (pi < pn && ui < un) {
        size_t plen = strlen(pwords[pi]);
        if (plen >= 3u && pwords[pi][0] == '{' && pwords[pi][plen - 1u] == '}') {
            char slot_name[64];
            size_t sn = plen - 2u;
            if (sn >= sizeof(slot_name)) sn = sizeof(slot_name) - 1u;
            memcpy(slot_name, pwords[pi] + 1u, sn);
            slot_name[sn] = '\0';

            /* Capture 1+ words up to next literal anchor (or end of utterance). */
            size_t start_ui = ui;
            if (pi + 1u == pn) {
                ui = un;
            } else {
                const char *next_lit = pwords[pi + 1u];
                ++ui;
                while (ui < un && strcmp(uwords[ui], next_lit) != 0) {
                    ++ui;
                }
                if (ui >= un) return false;
            }

            /* Preserve original casing for extracted slot values (critical for URLs/IDs). */
            char val[512] = {0};
            for (size_t k = start_ui; k < ui; ++k) {
                if (k > start_ui) strncat(val, " ", sizeof(val) - strlen(val) - 1u);
                strncat(val, uwords_orig[k], sizeof(val) - strlen(val) - 1u);
            }
            /* Preserve canonical casing for installed apps (e.g. "ardia" -> "Ardia"). */
            for (uint32_t s = 0; s < meta->slot_count; ++s) {
                if (strcmp(meta->slots[s].name, slot_name) == 0 &&
                    meta->slots[s].kind == VC_SLOT_INSTALLED_APP &&
                    strcasecmp(val, meta->slots[s].default_val) == 0 &&
                    meta->slots[s].default_val[0]) {
                    snprintf(val, sizeof(val), "%s", meta->slots[s].default_val);
                }
            }
            if (*out_count < VC_MAX_SLOTS) {
                snprintf(out_slots[*out_count].name, sizeof(out_slots[*out_count].name), "%s", slot_name);
                snprintf(out_slots[*out_count].value, sizeof(out_slots[*out_count].value), "%s", val);
                ++(*out_count);
            }
            ++pi;
        } else {
            if (strcmp(pwords[pi], uwords[ui]) != 0) return false;
            ++pi;
            ++ui;
        }
    }
    return pi == pn && ui == un;
}

static double token_overlap_score(const char *pattern_raw, const char *utt_raw) {
    char pat_norm[VC_MAX_TEXT];
    char utt_norm[VC_MAX_TEXT];
    normalize_phrase(pattern_raw, pat_norm, sizeof(pat_norm));
    normalize_phrase(utt_raw, utt_norm, sizeof(utt_norm));
    char pwords[32][64], uwords[32][64];
    size_t pn = split_words(pat_norm, pwords);
    size_t un = split_words(utt_norm, uwords);
    if (pn == 0 || un == 0) return 0.0;

    /* Never fuzzy-match across conflicting numeric literals (e.g. PR 5373 vs PR 2954). */
    for (size_t i = 0; i < pn; ++i) {
        if (is_all_digits(pwords[i])) {
            bool found = false;
            for (size_t j = 0; j < un; ++j) {
                if (strcmp(pwords[i], uwords[j]) == 0) {
                    found = true;
                    break;
                }
            }
            if (!found) return 0.0;
        }
    }
    for (size_t j = 0; j < un; ++j) {
        if (is_all_digits(uwords[j])) {
            bool in_pat = false;
            for (size_t i = 0; i < pn; ++i) {
                if (strcmp(uwords[j], pwords[i]) == 0) {
                    in_pat = true;
                    break;
                }
            }
            if (!in_pat) return 0.0;
        }
    }

    size_t lit_total = 0, hits = 0;
    for (size_t i = 0; i < pn; ++i) {
        size_t l = strlen(pwords[i]);
        if (l >= 3u && pwords[i][0] == '{' && pwords[i][l - 1u] == '}') continue;
        ++lit_total;
        for (size_t j = 0; j < un; ++j) {
            if (strcmp(pwords[i], uwords[j]) == 0) {
                ++hits;
                break;
            }
        }
    }
    if (lit_total == 0) return 0.0;
    double recall = (double)hits / (double)lit_total;
    double prec = (double)hits / (double)un;
    return (recall + prec) > 0.0 ? (2.0 * recall * prec / (recall + prec)) : 0.0;
}

bool vc_match_skill_meta(const vc_skill_meta_t *meta, const char *utterance,
                         vc_match_result_t *out) {
    memset(out, 0, sizeof(*out));
    if (!meta || !utterance || !utterance[0]) return false;

    /* 1. Try exact normalized pattern match with slot extraction. */
    for (uint32_t i = 0; i < meta->trigger_count; ++i) {
        vc_slot_kv_t slots[VC_MAX_SLOTS];
        uint32_t sc = 0;
        if (match_single_pattern(meta->triggers[i], utterance, meta, slots, &sc)) {
            out->matched = true;
            out->exact = true;
            out->score = 1.0;
            out->meta = *meta;
            out->slot_count = sc;
            memcpy(out->slots, slots, sc * sizeof(vc_slot_kv_t));

            /* Apply defaults for any non-captured optional slots and validate all slots. */
            bool all_ok = true;
            for (uint32_t s = 0; s < meta->slot_count; ++s) {
                const char *val = nullptr;
                for (uint32_t k = 0; k < out->slot_count; ++k) {
                    if (strcmp(out->slots[k].name, meta->slots[s].name) == 0) {
                        val = out->slots[k].value;
                        break;
                    }
                }
                if (!val && meta->slots[s].default_val[0]) {
                    if (out->slot_count < VC_MAX_SLOTS) {
                        snprintf(out->slots[out->slot_count].name, sizeof(out->slots[0].name),
                                 "%s", meta->slots[s].name);
                        snprintf(out->slots[out->slot_count].value, sizeof(out->slots[0].value),
                                 "%s", meta->slots[s].default_val);
                        val = out->slots[out->slot_count].value;
                        ++out->slot_count;
                    }
                }
                if (!val) {
                    if (meta->slots[s].required) all_ok = false;
                } else if (!vc_validate_slot_value(meta->slots[s].kind, val)) {
                    all_ok = false;
                }
            }
            out->slots_valid = all_ok;
            return true;
        }
    }

    /* 2. Fuzzy lexical candidate match (for L1 jev-fabric confirmation only). */
    /* If skill is bound to Ardia (`ardia` in allowed_bins), never fuzzy-match
     * utterances that don't mention Ardia (e.g. "open Safari and create a new tab"). */
    bool bound_to_ardia = false;
    for (uint32_t i = 0; i < meta->allowed_bin_count; ++i) {
        if (strcmp(meta->allowed_bins[i], "ardia") == 0) {
            bound_to_ardia = true;
            break;
        }
    }
    if (bound_to_ardia) {
        char ulow[VC_MAX_TEXT];
        normalize_phrase(utterance, ulow, sizeof(ulow));
        if (strstr(ulow, "ardia") == nullptr) return false;
    }

    double best = 0.0;
    for (uint32_t i = 0; i < meta->trigger_count; ++i) {
        double s = token_overlap_score(meta->triggers[i], utterance);
        if (s > best) best = s;
    }
    if (best >= 0.55) {
        out->matched = true;
        out->exact = false;
        out->score = best;
        out->meta = *meta;
        out->slot_count = 0;
        bool all_ok = true;
        for (uint32_t s = 0; s < meta->slot_count; ++s) {
            if (meta->slots[s].default_val[0] && out->slot_count < VC_MAX_SLOTS) {
                snprintf(out->slots[out->slot_count].name, sizeof(out->slots[0].name),
                         "%s", meta->slots[s].name);
                snprintf(out->slots[out->slot_count].value, sizeof(out->slots[0].value),
                         "%s", meta->slots[s].default_val);
                if (!vc_validate_slot_value(meta->slots[s].kind, meta->slots[s].default_val)) {
                    all_ok = false;
                }
                ++out->slot_count;
            } else if (meta->slots[s].required) {
                all_ok = false;
            }
        }
        out->slots_valid = all_ok;
        return true;
    }
    return false;
}

bool vc_match_utterance(const vc_config_t *cfg, const char *utterance,
                        vc_match_result_t *out_best) {
    memset(out_best, 0, sizeof(*out_best));
    if (!cfg || !utterance || !utterance[0]) return false;

    /* Downward rolling-entity resolution: "run that again" / "do that again" /
     * "check that PR again" resolves directly from entities.json in <1 ms! */
    char resolved_utt[VC_MAX_TEXT];
    snprintf(resolved_utt, sizeof(resolved_utt), "%s", utterance);
    char ulow[VC_MAX_TEXT];
    normalize_phrase(utterance, ulow, sizeof(ulow));
    if (strcmp(ulow, "run that again") == 0 || strcmp(ulow, "do that again") == 0 ||
        strcmp(ulow, "repeat that") == 0 || strcmp(ulow, "again") == 0) {
        vc_entities_t ent;
        if (vc_load_entities(cfg, &ent) && ent.last_skill[0]) {
            char dir_path[VC_MAX_PATH];
            snprintf(dir_path, sizeof(dir_path), "%s/%s", cfg->skills_dir, ent.last_skill);
            vc_skill_meta_t meta;
            char err[128];
            if (vc_load_skill_meta(dir_path, &meta, err, sizeof(err))
                && !meta.quarantined && meta.proof_valid && meta.trigger_count > 0) {
                const char *replay_utt = ent.last_utterance[0] ? ent.last_utterance : meta.triggers[0];
                if (vc_match_skill_meta(&meta, replay_utt, out_best)) {
                    return true;
                }
            }
        }
    } else if (strstr(ulow, "that pr") != nullptr || strstr(ulow, "last pr") != nullptr) {
        vc_entities_t ent;
        if (vc_load_entities(cfg, &ent) && ent.last_pr[0]) {
            const char *p = strstr(ulow, "that pr");
            if (!p) p = strstr(ulow, "last pr");
            if (p) {
                size_t prefix_len = (size_t)(p - ulow);
                snprintf(resolved_utt, sizeof(resolved_utt), "%.*spr %s%s",
                         (int)prefix_len, ulow, ent.last_pr, p + 7);
            }
        }
    } else if (strstr(ulow, "that tab") != nullptr || strstr(ulow, "that url") != nullptr) {
        vc_entities_t ent;
        if (vc_load_entities(cfg, &ent) && ent.last_url[0]) {
            const char *p = strstr(ulow, "that tab");
            if (!p) p = strstr(ulow, "that url");
            if (p) {
                size_t prefix_len = (size_t)(p - ulow);
                snprintf(resolved_utt, sizeof(resolved_utt), "%.*s%s%s",
                         (int)prefix_len, ulow, ent.last_url, p + 8);
            }
        }
    }

    DIR *d = opendir(cfg->skills_dir);
    if (!d) return false;

    struct dirent *ent;
    while ((ent = readdir(d)) != nullptr) {
        if (ent->d_name[0] == '.') continue;
        char dir_path[VC_MAX_PATH];
        snprintf(dir_path, sizeof(dir_path), "%s/%s", cfg->skills_dir, ent->d_name);
        struct stat st;
        if (stat(dir_path, &st) != 0 || !S_ISDIR(st.st_mode)) continue;

        vc_skill_meta_t meta;
        char err[128];
        if (!vc_load_skill_meta(dir_path, &meta, err, sizeof(err))) continue;
        if (meta.quarantined || !meta.proof_valid) continue;

        vc_match_result_t cand;
        if (!vc_match_skill_meta(&meta, resolved_utt, &cand)) continue;
        if (!out_best->matched
            || (cand.exact && !out_best->exact)
            || (cand.exact == out_best->exact && cand.meta.promoted && !out_best->meta.promoted)
            || (cand.exact == out_best->exact && cand.score > out_best->score)) {
            *out_best = cand;
        }
    }
    closedir(d);
    return out_best->matched;
}
