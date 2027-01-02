/*
 * main.c — `reflex-voice-core` Native ISO C23 CLI & Skill Engine.
 *
 * Subcommands (JSON on stdout):
 *   verify-policies                 Verify core gdp-wired policies + negative control
 *   list                            List all compiled skills in skills_dir
 *   match <utterance>               Match utterance against L0/L1 compiled skills
 *   compile <skill_dir>             Prove + ftlc --facts audit + compile -O3 skill.bin
 *   run <skill_id> [flags]          Execute skill.bin inside Seatbelt sandbox
 *   distill-turn                    Read JSON from stdin, distill & compile C23 skill
 *   promote <skill_id>              Manually promote a verified safe skill to L0
 *   demote <skill_id>               Demote a skill back to L1 candidate
 *   delete <skill_id>               Remove a compiled skill directory
 *   source <skill_id>               Print skill.c source + proof metadata
 *
 * Environment overrides:
 *   REFLEX_VOICE_SKILLS_DIR   (default: ~/.reflex/voice-memory/skills)
 *   REFLEX_VOICE_RUNTIME_DIR  (default: auto-discovered relative to exe or ./voice-core)
 *   REFLEX_FTLC_BIN           (default: ~/.ftlc/bin/ftlc or PATH)
 *   REFLEX_GDP_FFI_LIB        (default: relative libgdp_wired_ffi.dylib or build/libgdp_wired_ffi.dylib)
 *   REFLEX_CUA_SOCK           (default: ~/.reflex/cua.sock)
 */
#include "voice_core.h"

#include <dirent.h>
#include <libgen.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#if defined(__APPLE__)
#include <mach-o/dyld.h>
#endif

static void get_exe_dir(char out[VC_MAX_PATH]) {
    out[0] = '\0';
#if defined(__APPLE__)
    uint32_t sz = (uint32_t)VC_MAX_PATH;
    char buf[VC_MAX_PATH];
    if (_NSGetExecutablePath(buf, &sz) == 0) {
        char real[VC_MAX_PATH];
        if (realpath(buf, real) != nullptr) {
            snprintf(out, VC_MAX_PATH, "%s", dirname(real));
            return;
        }
    }
#endif
    snprintf(out, VC_MAX_PATH, ".");
}

static void init_config(vc_config_t *cfg) {
    memset(cfg, 0, sizeof(*cfg));
    const char *home = getenv("HOME");
    if (!home) home = "/tmp";
    char exe_dir[VC_MAX_PATH];
    get_exe_dir(exe_dir);

    const char *env_skills = getenv("REFLEX_VOICE_SKILLS_DIR");
    if (env_skills && env_skills[0]) {
        snprintf(cfg->skills_dir, sizeof(cfg->skills_dir), "%s", env_skills);
    } else {
        snprintf(cfg->skills_dir, sizeof(cfg->skills_dir), "%s/.reflex/voice-memory/skills", home);
    }

    const char *env_rt = getenv("REFLEX_VOICE_RUNTIME_DIR");
    if (env_rt && env_rt[0]) {
        snprintf(cfg->runtime_dir, sizeof(cfg->runtime_dir), "%s", env_rt);
    } else {
        char cand[VC_MAX_PATH];
        snprintf(cand, sizeof(cand), "%s/voice-core", exe_dir);
        if (access(cand, R_OK) == 0) {
            snprintf(cfg->runtime_dir, sizeof(cfg->runtime_dir), "%s", cand);
        } else {
            snprintf(cand, sizeof(cand), "%s/../voice-core", exe_dir);
            if (access(cand, R_OK) == 0) {
                snprintf(cfg->runtime_dir, sizeof(cfg->runtime_dir), "%s", cand);
            } else {
                snprintf(cfg->runtime_dir, sizeof(cfg->runtime_dir), "voice-core");
            }
        }
    }

    const char *env_ftlc = getenv("REFLEX_FTLC_BIN");
    if (env_ftlc && env_ftlc[0] && access(env_ftlc, X_OK) == 0) {
        snprintf(cfg->ftlc_path, sizeof(cfg->ftlc_path), "%s", env_ftlc);
    } else {
        char cand[VC_MAX_PATH];
        snprintf(cand, sizeof(cand), "%s/.ftlc/bin/ftlc", home);
        if (access(cand, X_OK) == 0) {
            snprintf(cfg->ftlc_path, sizeof(cfg->ftlc_path), "%s", cand);
        } else if (access("/opt/homebrew/bin/ftlc", X_OK) == 0) {
            snprintf(cfg->ftlc_path, sizeof(cfg->ftlc_path), "/opt/homebrew/bin/ftlc");
        }
    }

    const char *env_ffi = getenv("REFLEX_GDP_FFI_LIB");
    if (env_ffi && env_ffi[0] && access(env_ffi, R_OK) == 0) {
        snprintf(cfg->ffi_lib_path, sizeof(cfg->ffi_lib_path), "%s", env_ffi);
    } else {
        char cand[VC_MAX_PATH];
        snprintf(cand, sizeof(cand), "%s/libgdp_wired_ffi.dylib", exe_dir);
        if (access(cand, R_OK) == 0) {
            snprintf(cfg->ffi_lib_path, sizeof(cfg->ffi_lib_path), "%s", cand);
        } else if (access("build/libgdp_wired_ffi.dylib", R_OK) == 0) {
            snprintf(cfg->ffi_lib_path, sizeof(cfg->ffi_lib_path), "build/libgdp_wired_ffi.dylib");
        }
    }

    const char *env_cua = getenv("REFLEX_CUA_SOCK");
    if (env_cua && env_cua[0]) {
        snprintf(cfg->cua_sock_path, sizeof(cfg->cua_sock_path), "%s", env_cua);
    } else {
        char mac_sock[VC_MAX_PATH];
        snprintf(mac_sock, sizeof(mac_sock), "%s/Library/Application Support/Reflex/cua.sock", home);
        if (access(mac_sock, R_OK) == 0) {
            snprintf(cfg->cua_sock_path, sizeof(cfg->cua_sock_path), "%s", mac_sock);
        } else {
            snprintf(cfg->cua_sock_path, sizeof(cfg->cua_sock_path), "%s/.reflex/cua.sock", home);
        }
    }
}

static void print_meta_json(FILE *out, const vc_skill_meta_t *m) {
    fputs("{\"id\":", out); vc_json_escape_to_file(out, m->id);
    fputs(",\"title\":", out); vc_json_escape_to_file(out, m->title);
    fputs(",\"description\":", out); vc_json_escape_to_file(out, m->description);
    fputs(",\"compiler\":", out); vc_json_escape_to_file(out, m->compiler);
    fputs(",\"tier\":", out);
    vc_json_escape_to_file(out, m->quarantined ? "quarantined" : (m->promoted ? "l0" : "l1"));
    fprintf(out, ",\"promoted\":%s,\"quarantined\":%s,\"proofValid\":%s,\"cleanRuns\":%u,"
                 "\"failures\":%u,\"totalRuns\":%u,\"maxSteps\":%u,\"updatedMs\":%llu",
            m->promoted ? "true" : "false",
            m->quarantined ? "true" : "false",
            m->proof_valid ? "true" : "false",
            m->clean_runs, m->failures, m->total_runs, m->max_steps,
            (unsigned long long)m->updated_ms);
    fputs(",\"bundleSha256\":", out); vc_json_escape_to_file(out, m->bundle_sha256);
    fputs(",\"proofSha256\":", out); vc_json_escape_to_file(out, m->proof_sha256);
    fputs(",\"triggers\":[", out);
    for (uint32_t i = 0; i < m->trigger_count; ++i) {
        if (i > 0) fputc(',', out);
        vc_json_escape_to_file(out, m->triggers[i]);
    }
    fputs("],\"allowedBins\":[", out);
    for (uint32_t i = 0; i < m->allowed_bin_count; ++i) {
        if (i > 0) fputc(',', out);
        vc_json_escape_to_file(out, m->allowed_bins[i]);
    }
    fputs("],\"allowedTools\":[", out);
    for (uint32_t i = 0; i < m->allowed_tool_count; ++i) {
        if (i > 0) fputc(',', out);
        vc_json_escape_to_file(out, m->allowed_tools[i]);
    }
    fputs("]}", out);
}

static bool remove_dir_shallow(const char *dir_path) {
    DIR *d = opendir(dir_path);
    if (!d) return false;
    struct dirent *ent;
    char child[VC_MAX_PATH];
    while ((ent = readdir(d)) != nullptr) {
        if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) continue;
        snprintf(child, sizeof(child), "%s/%s", dir_path, ent->d_name);
        unlink(child);
    }
    closedir(d);
    return rmdir(dir_path) == 0;
}

static bool valid_skill_id(const char *id) {
    if (!id || !id[0] || strlen(id) >= VC_MAX_ID) return false;
    for (const unsigned char *p = (const unsigned char *)id; *p; ++p) {
        if (!((*p >= 'a' && *p <= 'z') || (*p >= '0' && *p <= '9') || *p == '-' || *p == '_')) {
            return false;
        }
    }
    return true;
}

static char *read_all_stdin(void) {
    size_t cap = 4096;
    size_t len = 0;
    char *buf = malloc(cap);
    if (!buf) return nullptr;
    size_t n;
    while ((n = fread(buf + len, 1, cap - len - 1u, stdin)) > 0) {
        len += n;
        if (cap - len < 1024u) {
            if (cap > 1024u * 1024u) break;
            cap *= 2u;
            char *nb = realloc(buf, cap);
            if (!nb) {
                free(buf);
                return nullptr;
            }
            buf = nb;
        }
    }
    buf[len] = '\0';
    return buf;
}

int main(int argc, char **argv) {
    if (argc < 2) {
        fputs("{\"ok\":false,\"error\":\"usage: reflex-voice-core <verify-policies|list|match|compile|run|distill-turn|promote|demote|delete|source>\"}\n", stdout);
        return 2;
    }

    vc_config_t cfg;
    init_config(&cfg);
    const char *cmd = argv[1];
    char err[VC_MAX_ERR] = {0};

    if (strcmp(cmd, "verify-policies") == 0) {
        gdp_bridge_t *br = gdp_bridge_open_dlopen(cfg.ffi_lib_path, err, sizeof(err));
        if (!br) {
            fputs("{\"ok\":false,\"error\":", stdout); vc_json_escape_to_file(stdout, err); fputs("}\n", stdout);
            return 1;
        }
        bool ok = vc_verify_core_policies(br, err, sizeof(err));
        gdp_bridge_close(br);
        if (ok) {
            fputs("{\"ok\":true,\"sdk\":\"" GDP_SDK_VERSION "\",\"kernelVerified\":true}\n", stdout);
            return 0;
        }
        fputs("{\"ok\":false,\"error\":", stdout); vc_json_escape_to_file(stdout, err); fputs("}\n", stdout);
        return 1;
    }

    if (strcmp(cmd, "list") == 0) {
        fputs("{\"ok\":true,\"ftlcAvailable\":", stdout);
        fputs(cfg.ftlc_path[0] ? "true" : "false", stdout);
        fputs(",\"skills\":[", stdout);
        DIR *d = opendir(cfg.skills_dir);
        bool first = true;
        if (d) {
            struct dirent *ent;
            while ((ent = readdir(d)) != nullptr) {
                if (ent->d_name[0] == '.') continue;
                char path[VC_MAX_PATH];
                snprintf(path, sizeof(path), "%s/%s", cfg.skills_dir, ent->d_name);
                vc_skill_meta_t meta;
                if (!vc_load_skill_meta(path, &meta, err, sizeof(err))) continue;
                if (!first) fputc(',', stdout);
                first = false;
                print_meta_json(stdout, &meta);
            }
            closedir(d);
        }
        fputs("]}\n", stdout);
        return 0;
    }

    if (strcmp(cmd, "match") == 0 && argc >= 3) {
        vc_match_result_t m;
        if (!vc_match_utterance(&cfg, argv[2], &m)) {
            fputs("{\"ok\":true,\"matched\":false}\n", stdout);
            return 0;
        }
        fprintf(stdout, "{\"ok\":true,\"matched\":true,\"exact\":%s,\"slotsValid\":%s,\"score\":%.3f,\"skill\":",
                m.exact ? "true" : "false",
                m.slots_valid ? "true" : "false",
                m.score);
        print_meta_json(stdout, &m.meta);
        fputs(",\"slots\":{", stdout);
        for (uint32_t i = 0; i < m.slot_count; ++i) {
            if (i > 0) fputc(',', stdout);
            vc_json_escape_to_file(stdout, m.slots[i].name);
            fputc(':', stdout);
            vc_json_escape_to_file(stdout, m.slots[i].value);
        }
        fputs("}}\n", stdout);
        return 0;
    }

    if (strcmp(cmd, "compile") == 0 && argc >= 3) {
        gdp_bridge_t *br = gdp_bridge_open_dlopen(cfg.ffi_lib_path, err, sizeof(err));
        if (!br) {
            fputs("{\"ok\":false,\"error\":", stdout); vc_json_escape_to_file(stdout, err); fputs("}\n", stdout);
            return 1;
        }
        vc_skill_meta_t meta;
        bool ok = vc_compile_skill_dir(&cfg, br, argv[2], &meta, err, sizeof(err));
        gdp_bridge_close(br);
        if (!ok) {
            fputs("{\"ok\":false,\"error\":", stdout); vc_json_escape_to_file(stdout, err); fputs("}\n", stdout);
            return 1;
        }
        fputs("{\"ok\":true,\"skill\":", stdout);
        print_meta_json(stdout, &meta);
        fputs("}\n", stdout);
        return 0;
    }

    if (strcmp(cmd, "distill-turn") == 0) {
        char *body = read_all_stdin();
        if (!body || !body[0]) {
            free(body);
            fputs("{\"ok\":false,\"error\":\"empty stdin\"}\n", stdout);
            return 1;
        }
        gdp_bridge_t *br = gdp_bridge_open_dlopen(cfg.ffi_lib_path, err, sizeof(err));
        if (!br) {
            free(body);
            fputs("{\"ok\":false,\"error\":", stdout); vc_json_escape_to_file(stdout, err); fputs("}\n", stdout);
            return 1;
        }
        char skill_id[VC_MAX_ID] = {0};
        vc_skill_meta_t meta;
        bool ok = vc_distill_turn_json(&cfg, br, body, skill_id, sizeof(skill_id), &meta, err, sizeof(err));
        gdp_bridge_close(br);
        free(body);
        if (!ok) {
            fputs("{\"ok\":false,\"error\":", stdout); vc_json_escape_to_file(stdout, err); fputs("}\n", stdout);
            return 1;
        }
        fputs("{\"ok\":true,\"skill\":", stdout);
        print_meta_json(stdout, &meta);
        fputs("}\n", stdout);
        return 0;
    }

    if (strcmp(cmd, "run") == 0 && argc >= 3) {
        const char *skill_id = argv[2];
        if (!valid_skill_id(skill_id)) {
            fputs("{\"ok\":false,\"error\":\"invalid skill id\"}\n", stdout);
            return 1;
        }
        vc_slot_kv_t slots[VC_MAX_SLOTS];
        uint32_t slot_count = 0;
        bool privacy_blocked = false;
        bool decision_confirmed = false;
        bool exact_trigger = false;
        bool dry_run = false;
        const char *paraphrase_utt = nullptr;

        for (int i = 3; i < argc; ++i) {
            if (strcmp(argv[i], "--privacy-blocked") == 0) privacy_blocked = true;
            else if (strcmp(argv[i], "--decision-confirmed") == 0) decision_confirmed = true;
            else if (strcmp(argv[i], "--exact") == 0) exact_trigger = true;
            else if (strcmp(argv[i], "--dry-run") == 0) dry_run = true;
            else if (strcmp(argv[i], "--utterance") == 0 && i + 1 < argc) paraphrase_utt = argv[++i];
            else if (strcmp(argv[i], "--slot") == 0 && i + 1 < argc) {
                const char *kv = argv[++i];
                const char *eq = strchr(kv, '=');
                if (eq && slot_count < VC_MAX_SLOTS) {
                    size_t kl = (size_t)(eq - kv);
                    if (kl >= sizeof(slots[0].name)) kl = sizeof(slots[0].name) - 1u;
                    memcpy(slots[slot_count].name, kv, kl);
                    slots[slot_count].name[kl] = '\0';
                    snprintf(slots[slot_count].value, sizeof(slots[0].value), "%s", eq + 1);
                    ++slot_count;
                }
            }
        }

        vc_run_result_t r;
        bool ok = vc_run_skill(&cfg, skill_id, slots, slot_count,
                               privacy_blocked, decision_confirmed,
                               exact_trigger, dry_run, paraphrase_utt, &r);
        fprintf(stdout, "{\"ok\":%s,\"rc\":%d,\"stepsExecuted\":%u,\"elapsedMs\":%.2f,\"blockedByPolicy\":%s,\"hudText\":",
                ok ? "true" : "false", r.rc, r.steps_executed, r.elapsed_ms,
                r.blocked_by_policy ? "true" : "false");
        vc_json_escape_to_file(stdout, r.hud_text);
        fputs(",\"error\":", stdout);
        vc_json_escape_to_file(stdout, r.error);
        fputs("}\n", stdout);
        return ok ? 0 : 1;
    }

    if ((strcmp(cmd, "promote") == 0 || strcmp(cmd, "demote") == 0) && argc >= 3) {
        const char *skill_id = argv[2];
        if (!valid_skill_id(skill_id)) {
            fputs("{\"ok\":false,\"error\":\"invalid skill id\"}\n", stdout);
            return 1;
        }
        char dir[VC_MAX_PATH];
        snprintf(dir, sizeof(dir), "%s/%s", cfg.skills_dir, skill_id);
        vc_skill_meta_t meta;
        if (!vc_load_skill_meta(dir, &meta, err, sizeof(err))) {
            fputs("{\"ok\":false,\"error\":", stdout); vc_json_escape_to_file(stdout, err); fputs("}\n", stdout);
            return 1;
        }
        if (strcmp(cmd, "promote") == 0) {
            if (!meta.proof_valid || meta.allow_external || meta.allow_destructive) {
                fputs("{\"ok\":false,\"error\":\"cannot promote unverified, external, or destructive skill to L0\"}\n", stdout);
                return 1;
            }
            meta.quarantined = false;
            meta.failures = 0;
            meta.clean_runs = VC_PROMOTE_THRESHOLD;
            meta.promoted = true;
        } else {
            meta.promoted = false;
            meta.clean_runs = 0;
        }
        meta.updated_ms = vc_now_ms();
        if (!vc_save_skill_meta(dir, &meta, err, sizeof(err))) {
            fputs("{\"ok\":false,\"error\":", stdout); vc_json_escape_to_file(stdout, err); fputs("}\n", stdout);
            return 1;
        }
        fputs("{\"ok\":true,\"skill\":", stdout);
        print_meta_json(stdout, &meta);
        fputs("}\n", stdout);
        return 0;
    }

    if (strcmp(cmd, "delete") == 0 && argc >= 3) {
        const char *skill_id = argv[2];
        if (!valid_skill_id(skill_id)) {
            fputs("{\"ok\":false,\"error\":\"invalid skill id\"}\n", stdout);
            return 1;
        }
        char dir[VC_MAX_PATH];
        snprintf(dir, sizeof(dir), "%s/%s", cfg.skills_dir, skill_id);
        bool ok = remove_dir_shallow(dir);
        fprintf(stdout, "{\"ok\":%s,\"id\":", ok ? "true" : "false");
        vc_json_escape_to_file(stdout, skill_id);
        fputs("}\n", stdout);
        return ok ? 0 : 1;
    }

    if (strcmp(cmd, "entities") == 0) {
        vc_entities_t e;
        vc_load_entities(&cfg, &e);
        fputs("{\"ok\":true,\"lastApp\":", stdout); vc_json_escape_to_file(stdout, e.last_app);
        fputs(",\"lastUrl\":", stdout); vc_json_escape_to_file(stdout, e.last_url);
        fputs(",\"lastPr\":", stdout); vc_json_escape_to_file(stdout, e.last_pr);
        fputs(",\"lastMachine\":", stdout); vc_json_escape_to_file(stdout, e.last_machine);
        fputs(",\"lastSkill\":", stdout); vc_json_escape_to_file(stdout, e.last_skill);
        fputs(",\"lastUtterance\":", stdout); vc_json_escape_to_file(stdout, e.last_utterance);
        fputs(",\"recent\":[", stdout);
        for (uint32_t i = 0; i < e.recent_count; ++i) {
            if (i > 0) fputc(',', stdout);
            fputs("{\"tier\":", stdout); vc_json_escape_to_file(stdout, e.recent[i].tier);
            fputs(",\"summary\":", stdout); vc_json_escape_to_file(stdout, e.recent[i].summary);
            fputs(",\"output\":", stdout); vc_json_escape_to_file(stdout, e.recent[i].output);
            fprintf(stdout, ",\"atMs\":%llu}", (unsigned long long)e.recent[i].at_ms);
        }
        fputs("]}\n", stdout);
        return 0;
    }

    if (strcmp(cmd, "remember") == 0 && argc >= 4) {
        const char *tier = argv[2];
        const char *summary = argv[3];
        const char *app = nullptr, *url = nullptr, *pr = nullptr, *mach = nullptr, *out_s = nullptr;
        for (int i = 4; i + 1 < argc; i += 2) {
            if (strcmp(argv[i], "--app") == 0) app = argv[i + 1];
            else if (strcmp(argv[i], "--url") == 0) url = argv[i + 1];
            else if (strcmp(argv[i], "--pr") == 0) pr = argv[i + 1];
            else if (strcmp(argv[i], "--machine") == 0) mach = argv[i + 1];
            else if (strcmp(argv[i], "--output") == 0) out_s = argv[i + 1];
        }
        vc_record_working_context(&cfg, tier, summary, out_s, app, url, pr, mach, nullptr, nullptr);
        fputs("{\"ok\":true}\n", stdout);
        return 0;
    }

    if (strcmp(cmd, "record-replay") == 0 && argc >= 5) {
        const char *outcome = argv[2];
        const char *tier = argv[3];
        const char *utt = argv[4];
        const char *skill = nullptr, *app = nullptr, *reason = nullptr, *expected = nullptr;
        for (int i = 5; i + 1 < argc; i += 2) {
            if (strcmp(argv[i], "--skill") == 0) skill = argv[i + 1];
            else if (strcmp(argv[i], "--app") == 0) app = argv[i + 1];
            else if (strcmp(argv[i], "--reason") == 0) reason = argv[i + 1];
            else if (strcmp(argv[i], "--expected") == 0) expected = argv[i + 1];
        }
        bool ok = vc_record_replay(&cfg, outcome, tier, utt, skill, app, reason, expected);
        fprintf(stdout, "{\"ok\":%s}\n", ok ? "true" : "false");
        return ok ? 0 : 1;
    }

    if (strcmp(cmd, "replays") == 0) {
        uint32_t limit = 50;
        for (int i = 2; i + 1 < argc; i += 2) {
            if (strcmp(argv[i], "--limit") == 0) limit = (uint32_t)atoi(argv[i + 1]);
        }
        vc_print_replays_json(&cfg, limit, stdout);
        return 0;
    }

    if (strcmp(cmd, "replay-eval") == 0) {
        vc_eval_replays_json(&cfg, stdout);
        return 0;
    }

    if (strcmp(cmd, "repair-context") == 0 && argc >= 3) {
        const char *skill_id = argv[2];
        if (!valid_skill_id(skill_id)) {
            fputs("{\"ok\":false,\"error\":\"invalid skill id\"}\n", stdout);
            return 1;
        }
        char dir[VC_MAX_PATH], cpath[VC_MAX_PATH], fpath[VC_MAX_PATH], hpath[VC_MAX_PATH];
        snprintf(dir, sizeof(dir), "%s/%s", cfg.skills_dir, skill_id);
        snprintf(cpath, sizeof(cpath), "%s/skill.c", dir);
        snprintf(fpath, sizeof(fpath), "%s/failure.json", dir);
        snprintf(hpath, sizeof(hpath), "%s/include/reflex_skill.h", cfg.runtime_dir);
        vc_skill_meta_t meta;
        if (!vc_load_skill_meta(dir, &meta, err, sizeof(err))) {
            fputs("{\"ok\":false,\"error\":", stdout); vc_json_escape_to_file(stdout, err); fputs("}\n", stdout);
            return 1;
        }
        size_t slen = 0, flen = 0, hlen = 0;
        char *src = vc_read_entire_file(cpath, &slen);
        char *fail = vc_read_entire_file(fpath, &flen);
        char *hdr = vc_read_entire_file(hpath, &hlen);
        fputs("{\"ok\":true,\"skill\":", stdout);
        print_meta_json(stdout, &meta);
        fputs(",\"skillDir\":", stdout); vc_json_escape_to_file(stdout, dir);
        fputs(",\"source\":", stdout); vc_json_escape_to_file(stdout, src ? src : "");
        fputs(",\"failure\":", stdout);
        if (fail && fail[0] == '{') fputs(fail, stdout);
        else fputs("null", stdout);
        fputs(",\"abiHeader\":", stdout); vc_json_escape_to_file(stdout, hdr ? hdr : "");
        fputs("}\n", stdout);
        free(src);
        free(fail);
        free(hdr);
        return 0;
    }

    if (strcmp(cmd, "apply-repair") == 0 && argc >= 3) {
        const char *skill_id = argv[2];
        if (!valid_skill_id(skill_id)) {
            fputs("{\"ok\":false,\"error\":\"invalid skill id\"}\n", stdout);
            return 1;
        }
        char *body = read_all_stdin();
        if (!body || !body[0]) {
            free(body);
            fputs("{\"ok\":false,\"error\":\"empty stdin (expected candidate skill.c)\"}\n", stdout);
            return 1;
        }
        gdp_bridge_t *br = gdp_bridge_open_dlopen(cfg.ffi_lib_path, err, sizeof(err));
        if (!br) {
            free(body);
            fputs("{\"ok\":false,\"error\":", stdout); vc_json_escape_to_file(stdout, err); fputs("}\n", stdout);
            return 1;
        }
        vc_skill_meta_t meta;
        bool ok = vc_apply_skill_repair(&cfg, br, skill_id, body, &meta, err, sizeof(err));
        gdp_bridge_close(br);
        free(body);
        if (!ok) {
            fputs("{\"ok\":false,\"error\":", stdout); vc_json_escape_to_file(stdout, err); fputs("}\n", stdout);
            return 1;
        }
        fputs("{\"ok\":true,\"skill\":", stdout);
        print_meta_json(stdout, &meta);
        fputs("}\n", stdout);
        return 0;
    }

    if (strcmp(cmd, "source") == 0 && argc >= 3) {
        const char *skill_id = argv[2];
        if (!valid_skill_id(skill_id)) {
            fputs("{\"ok\":false,\"error\":\"invalid skill id\"}\n", stdout);
            return 1;
        }
        char dir[VC_MAX_PATH], cpath[VC_MAX_PATH];
        snprintf(dir, sizeof(dir), "%s/%s", cfg.skills_dir, skill_id);
        snprintf(cpath, sizeof(cpath), "%s/skill.c", dir);
        vc_skill_meta_t meta;
        if (!vc_load_skill_meta(dir, &meta, err, sizeof(err))) {
            fputs("{\"ok\":false,\"error\":", stdout); vc_json_escape_to_file(stdout, err); fputs("}\n", stdout);
            return 1;
        }
        size_t slen = 0;
        char *src = vc_read_entire_file(cpath, &slen);
        fputs("{\"ok\":true,\"skill\":", stdout);
        print_meta_json(stdout, &meta);
        fputs(",\"source\":", stdout);
        vc_json_escape_to_file(stdout, src ? src : "");
        fputs("}\n", stdout);
        free(src);
        return 0;
    }

    fputs("{\"ok\":false,\"error\":\"unknown command\"}\n", stdout);
    return 2;
}
