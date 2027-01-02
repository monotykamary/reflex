/*
 * compiler.c — Zero-Bun ISO C23 + FTLC + gdp-wired Skill Compiler & Metadata Store.
 *
 * Pipeline for compiling `<skill_dir>/skill.spec.json` + `<skill_dir>/skill.c`:
 *   1. Parse `skill.spec.json` (id, triggers, slots, risk flags, allowed_bins/tools, max_steps).
 *   2. Prove per-skill `gdp-wired` rule + step laws + audit hygiene via `libgdp_wired_ffi.dylib`
 *      and ALWAYS re-verify the Interchange certificate in `gdp_wired_kernel.c` (Zero-Transport-Trust).
 *   3. Emit `skill_guard.h` + `proof.json` bound to the kernel-sealed `gdp_proof_t`.
 *   4. Compile with `ftlc -O0 --facts=facts.json -Wall -Wextra -Werror` and run `vc_audit_ftlc_facts_file()`
 *      to prove `skill_run()` has ZERO syscalls, ZERO allocs, ZERO throws, ZERO unknown calls,
 *      and MUST call `skill_guard_step()` (or strict source audit + `clang -std=c23` fallback).
 *   5. Compile optimized native Mach-O `skill.bin` (`ftlc -O3`), pin SHA-256 via `gdp_sha256`,
 *      run 1-time `--probe` to warm macOS AMFI signature cache asynchronously, and save `meta.json`.
 */
#include "voice_core.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <unistd.h>

uint64_t vc_now_ms(void) {
    struct timeval tv;
    gettimeofday(&tv, nullptr);
    return (uint64_t)tv.tv_sec * 1000ULL + (uint64_t)(tv.tv_usec / 1000);
}

char *vc_read_entire_file(const char *path, size_t *out_len) {
    if (out_len) *out_len = 0;
    FILE *f = fopen(path, "rb");
    if (!f) return nullptr;
    if (fseek(f, 0, SEEK_END) != 0) {
        fclose(f);
        return nullptr;
    }
    long sz = ftell(f);
    if (sz < 0 || sz > 32 * 1024 * 1024) {
        fclose(f);
        return nullptr;
    }
    rewind(f);
    char *buf = malloc((size_t)sz + 1u);
    if (!buf) {
        fclose(f);
        return nullptr;
    }
    size_t n = fread(buf, 1, (size_t)sz, f);
    fclose(f);
    buf[n] = '\0';
    if (out_len) *out_len = n;
    return buf;
}

bool vc_write_entire_file(const char *path, const char *data, size_t len) {
    FILE *f = fopen(path, "wb");
    if (!f) return false;
    bool ok = (len == 0) || (fwrite(data, 1, len, f) == len);
    fclose(f);
    return ok;
}

void vc_json_escape_to_file(void *file_ptr, const char *s) {
    FILE *out = (FILE *)file_ptr;
    fputc('"', out);
    if (s) {
        for (const unsigned char *p = (const unsigned char *)s; *p; ++p) {
            unsigned char c = *p;
            if (c == '"') fputs("\\\"", out);
            else if (c == '\\') fputs("\\\\", out);
            else if (c == '\n') fputs("\\n", out);
            else if (c == '\r') fputs("\\r", out);
            else if (c == '\t') fputs("\\t", out);
            else if (c < 0x20u) fprintf(out, "\\u%04x", (unsigned)c);
            else fputc((int)c, out);
        }
    }
    fputc('"', out);
}

bool vc_sha256_file(const char *path, char out_hex[65]) {
    size_t len = 0;
    char *data = vc_read_entire_file(path, &len);
    if (!data) return false;
    gdp_sha256_hex((const uint8_t *)data, len, out_hex);
    free(data);
    return true;
}

/* --- Minimal JSON parser for meta.json & skill.spec.json --- */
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
    if (*p == '"') {
        char tmp[4];
        return parse_str(p, tmp, sizeof(tmp));
    }
    if (*p == '{' || *p == '[') {
        char open = *p;
        char close = (open == '{') ? '}' : ']';
        int depth = 1;
        ++p;
        while (*p && depth > 0) {
            if (*p == '"') {
                char tmp[4];
                p = parse_str(p, tmp, sizeof(tmp));
                if (!p) return nullptr;
                continue;
            }
            if (*p == open) ++depth;
            else if (*p == close) --depth;
            ++p;
        }
        return (depth == 0) ? p : nullptr;
    }
    while (*p && *p != ',' && *p != '}' && *p != ']' && *p != ' ' && *p != '\t' && *p != '\r' && *p != '\n') {
        ++p;
    }
    return p;
}

static const char *parse_u64(const char *p, uint64_t *out) {
    p = skip_ws(p);
    if (*p < '0' || *p > '9') return nullptr;
    uint64_t v = 0;
    while (*p >= '0' && *p <= '9') {
        v = v * 10ULL + (uint64_t)(*p - '0');
        ++p;
    }
    *out = v;
    return p;
}

static const char *parse_bool(const char *p, bool *out) {
    p = skip_ws(p);
    if (strncmp(p, "true", 4) == 0) {
        *out = true;
        return p + 4;
    }
    if (strncmp(p, "false", 5) == 0) {
        *out = false;
        return p + 5;
    }
    return nullptr;
}

static vc_slot_kind_t parse_slot_kind(const char *s) {
    if (strcmp(s, "installed_app") == 0) return VC_SLOT_INSTALLED_APP;
    if (strcmp(s, "https_url") == 0) return VC_SLOT_HTTPS_URL;
    if (strcmp(s, "number") == 0) return VC_SLOT_NUMBER;
    if (strcmp(s, "machine") == 0) return VC_SLOT_MACHINE;
    return VC_SLOT_SHORT_TEXT;
}

static const char *slot_kind_str(vc_slot_kind_t k) {
    switch (k) {
    case VC_SLOT_INSTALLED_APP: return "installed_app";
    case VC_SLOT_HTTPS_URL: return "https_url";
    case VC_SLOT_NUMBER: return "number";
    case VC_SLOT_MACHINE: return "machine";
    case VC_SLOT_SHORT_TEXT:
    default: return "short_text";
    }
}

static const char *parse_str_array(const char *p, char *arr_base, size_t stride,
                                   uint32_t max_items, uint32_t *out_count) {
    p = skip_ws(p);
    if (*p != '[') return nullptr;
    ++p;
    *out_count = 0;
    while (true) {
        p = skip_ws(p);
        if (*p == ']') return p + 1;
        char item[VC_MAX_TEXT];
        p = parse_str(p, item, sizeof(item));
        if (!p) return nullptr;
        if (*out_count < max_items) {
            snprintf(arr_base + (*out_count * stride), stride, "%s", item);
            ++(*out_count);
        }
        p = skip_ws(p);
        if (*p == ',') {
            ++p;
            continue;
        }
        if (*p == ']') return p + 1;
        return nullptr;
    }
}

static const char *parse_slots_array(const char *p, vc_slot_def_t *slots, uint32_t *out_count) {
    p = skip_ws(p);
    if (*p != '[') return nullptr;
    ++p;
    *out_count = 0;
    while (true) {
        p = skip_ws(p);
        if (*p == ']') return p + 1;
        if (*p != '{') return nullptr;
        ++p;
        vc_slot_def_t def;
        memset(&def, 0, sizeof(def));
        while (true) {
            p = skip_ws(p);
            if (*p == '}') {
                ++p;
                break;
            }
            char k[64];
            p = parse_str(p, k, sizeof(k));
            if (!p) return nullptr;
            p = skip_ws(p);
            if (*p != ':') return nullptr;
            ++p;
            if (strcmp(k, "name") == 0) {
                p = parse_str(p, def.name, sizeof(def.name));
            } else if (strcmp(k, "default") == 0) {
                p = parse_str(p, def.default_val, sizeof(def.default_val));
            } else if (strcmp(k, "kind") == 0) {
                char ks[64];
                p = parse_str(p, ks, sizeof(ks));
                if (p) def.kind = parse_slot_kind(ks);
            } else if (strcmp(k, "required") == 0) {
                p = parse_bool(p, &def.required);
            } else {
                p = skip_val(p);
            }
            if (!p) return nullptr;
            p = skip_ws(p);
            if (*p == ',') {
                ++p;
                continue;
            }
            if (*p == '}') {
                ++p;
                break;
            }
            return nullptr;
        }
        if (def.name[0] && *out_count < VC_MAX_SLOTS) {
            slots[(*out_count)++] = def;
        }
        p = skip_ws(p);
        if (*p == ',') {
            ++p;
            continue;
        }
        if (*p == ']') return p + 1;
        return nullptr;
    }
}

static bool parse_meta_json(const char *json, vc_skill_meta_t *meta) {
    memset(meta, 0, sizeof(*meta));
    meta->max_steps = 4;
    const char *p = skip_ws(json);
    if (*p != '{') return false;
    ++p;
    while (true) {
        p = skip_ws(p);
        if (*p == '}') return true;
        char k[64];
        p = parse_str(p, k, sizeof(k));
        if (!p) return false;
        p = skip_ws(p);
        if (*p != ':') return false;
        ++p;
        uint64_t u64 = 0;
        if (strcmp(k, "id") == 0) p = parse_str(p, meta->id, sizeof(meta->id));
        else if (strcmp(k, "title") == 0) p = parse_str(p, meta->title, sizeof(meta->title));
        else if (strcmp(k, "description") == 0) p = parse_str(p, meta->description, sizeof(meta->description));
        else if (strcmp(k, "compiler") == 0) p = parse_str(p, meta->compiler, sizeof(meta->compiler));
        else if (strcmp(k, "bundleSha256") == 0) p = parse_str(p, meta->bundle_sha256, sizeof(meta->bundle_sha256));
        else if (strcmp(k, "proofSha256") == 0) p = parse_str(p, meta->proof_sha256, sizeof(meta->proof_sha256));
        else if (strcmp(k, "maxSteps") == 0) { p = parse_u64(p, &u64); meta->max_steps = (uint32_t)u64; }
        else if (strcmp(k, "cleanRuns") == 0) { p = parse_u64(p, &u64); meta->clean_runs = (uint32_t)u64; }
        else if (strcmp(k, "failures") == 0) { p = parse_u64(p, &u64); meta->failures = (uint32_t)u64; }
        else if (strcmp(k, "totalRuns") == 0) { p = parse_u64(p, &u64); meta->total_runs = (uint32_t)u64; }
        else if (strcmp(k, "createdMs") == 0) { p = parse_u64(p, &meta->created_ms); }
        else if (strcmp(k, "updatedMs") == 0) { p = parse_u64(p, &meta->updated_ms); }
        else if (strcmp(k, "promoted") == 0) p = parse_bool(p, &meta->promoted);
        else if (strcmp(k, "quarantined") == 0) p = parse_bool(p, &meta->quarantined);
        else if (strcmp(k, "allowExternal") == 0) p = parse_bool(p, &meta->allow_external);
        else if (strcmp(k, "allowDestructive") == 0) p = parse_bool(p, &meta->allow_destructive);
        else if (strcmp(k, "proofValid") == 0) p = parse_bool(p, &meta->proof_valid);
        else if (strcmp(k, "usesCua") == 0) p = parse_bool(p, &meta->uses_cua);
        else if (strcmp(k, "usesCli") == 0) p = parse_bool(p, &meta->uses_cli);
        else if (strcmp(k, "triggers") == 0) {
            p = parse_str_array(p, &meta->triggers[0][0], VC_MAX_TEXT, VC_MAX_TRIGGERS, &meta->trigger_count);
        } else if (strcmp(k, "allowedBins") == 0) {
            p = parse_str_array(p, &meta->allowed_bins[0][0], 64, VC_MAX_ALLOWED, &meta->allowed_bin_count);
        } else if (strcmp(k, "allowedTools") == 0) {
            p = parse_str_array(p, &meta->allowed_tools[0][0], 64, VC_MAX_ALLOWED, &meta->allowed_tool_count);
        } else if (strcmp(k, "slots") == 0) {
            p = parse_slots_array(p, meta->slots, &meta->slot_count);
        } else {
            p = skip_val(p);
        }
        if (!p) return false;
        p = skip_ws(p);
        if (*p == ',') {
            ++p;
            continue;
        }
        if (*p == '}') return true;
        return false;
    }
}

bool vc_load_skill_meta(const char *skill_dir, vc_skill_meta_t *out, char *err, size_t err_cap) {
    char path[VC_MAX_PATH];
    snprintf(path, sizeof(path), "%s/meta.json", skill_dir);
    size_t len = 0;
    char *json = vc_read_entire_file(path, &len);
    if (!json) {
        snprintf(path, sizeof(path), "%s/skill.spec.json", skill_dir);
        json = vc_read_entire_file(path, &len);
    }
    if (!json) {
        snprintf(err, err_cap, "missing meta.json / skill.spec.json in %s", skill_dir);
        return false;
    }
    bool ok = parse_meta_json(json, out);
    free(json);
    if (!ok || !out->id[0]) {
        snprintf(err, err_cap, "invalid skill metadata JSON in %s", skill_dir);
        return false;
    }
    return true;
}

bool vc_save_skill_meta(const char *skill_dir, const vc_skill_meta_t *m, char *err, size_t err_cap) {
    char tmp_path[VC_MAX_PATH];
    char final_path[VC_MAX_PATH];
    snprintf(tmp_path, sizeof(tmp_path), "%s/meta.json.tmp", skill_dir);
    snprintf(final_path, sizeof(final_path), "%s/meta.json", skill_dir);

    FILE *f = fopen(tmp_path, "wb");
    if (!f) {
        snprintf(err, err_cap, "cannot write %s", tmp_path);
        return false;
    }
    fputs("{\n", f);
    fputs("  \"id\": ", f); vc_json_escape_to_file(f, m->id); fputs(",\n", f);
    fputs("  \"title\": ", f); vc_json_escape_to_file(f, m->title); fputs(",\n", f);
    fputs("  \"description\": ", f); vc_json_escape_to_file(f, m->description); fputs(",\n", f);
    fputs("  \"compiler\": ", f); vc_json_escape_to_file(f, m->compiler); fputs(",\n", f);
    fputs("  \"bundleSha256\": ", f); vc_json_escape_to_file(f, m->bundle_sha256); fputs(",\n", f);
    fputs("  \"proofSha256\": ", f); vc_json_escape_to_file(f, m->proof_sha256); fputs(",\n", f);
    fprintf(f, "  \"maxSteps\": %u,\n", m->max_steps);
    fprintf(f, "  \"cleanRuns\": %u,\n", m->clean_runs);
    fprintf(f, "  \"failures\": %u,\n", m->failures);
    fprintf(f, "  \"totalRuns\": %u,\n", m->total_runs);
    fprintf(f, "  \"createdMs\": %llu,\n", (unsigned long long)m->created_ms);
    fprintf(f, "  \"updatedMs\": %llu,\n", (unsigned long long)m->updated_ms);
    fprintf(f, "  \"promoted\": %s,\n", m->promoted ? "true" : "false");
    fprintf(f, "  \"quarantined\": %s,\n", m->quarantined ? "true" : "false");
    fprintf(f, "  \"allowExternal\": %s,\n", m->allow_external ? "true" : "false");
    fprintf(f, "  \"allowDestructive\": %s,\n", m->allow_destructive ? "true" : "false");
    fprintf(f, "  \"proofValid\": %s,\n", m->proof_valid ? "true" : "false");
    fprintf(f, "  \"usesCua\": %s,\n", m->uses_cua ? "true" : "false");
    fprintf(f, "  \"usesCli\": %s,\n", m->uses_cli ? "true" : "false");

    fputs("  \"triggers\": [", f);
    for (uint32_t i = 0; i < m->trigger_count; ++i) {
        if (i > 0) fputs(", ", f);
        vc_json_escape_to_file(f, m->triggers[i]);
    }
    fputs("],\n", f);

    fputs("  \"allowedBins\": [", f);
    for (uint32_t i = 0; i < m->allowed_bin_count; ++i) {
        if (i > 0) fputs(", ", f);
        vc_json_escape_to_file(f, m->allowed_bins[i]);
    }
    fputs("],\n", f);

    fputs("  \"allowedTools\": [", f);
    for (uint32_t i = 0; i < m->allowed_tool_count; ++i) {
        if (i > 0) fputs(", ", f);
        vc_json_escape_to_file(f, m->allowed_tools[i]);
    }
    fputs("],\n", f);

    fputs("  \"slots\": [", f);
    for (uint32_t i = 0; i < m->slot_count; ++i) {
        if (i > 0) fputs(", ", f);
        fputs("{\"name\": ", f); vc_json_escape_to_file(f, m->slots[i].name);
        fputs(", \"kind\": ", f); vc_json_escape_to_file(f, slot_kind_str(m->slots[i].kind));
        fputs(", \"default\": ", f); vc_json_escape_to_file(f, m->slots[i].default_val);
        fprintf(f, ", \"required\": %s}", m->slots[i].required ? "true" : "false");
    }
    fputs("]\n}\n", f);
    fclose(f);

    if (rename(tmp_path, final_path) != 0) {
        snprintf(err, err_cap, "failed renaming %s -> %s", tmp_path, final_path);
        return false;
    }
    return true;
}

static int run_exec_capture(const char *const *argv, char *err_buf, size_t err_cap) {
    int pipefd[2];
    if (pipe(pipefd) != 0) {
        snprintf(err_buf, err_cap, "pipe failed");
        return -1;
    }
    pid_t pid = fork();
    if (pid < 0) {
        close(pipefd[0]);
        close(pipefd[1]);
        snprintf(err_buf, err_cap, "fork failed");
        return -1;
    }
    if (pid == 0) {
        close(pipefd[0]);
        dup2(pipefd[1], STDOUT_FILENO);
        dup2(pipefd[1], STDERR_FILENO);
        close(pipefd[1]);
        execvp(argv[0], (char *const *)argv);
        _exit(127);
    }
    close(pipefd[1]);
    size_t pos = 0;
    if (err_buf && err_cap > 0) {
        while (pos + 1u < err_cap) {
            ssize_t r = read(pipefd[0], err_buf + pos, err_cap - 1u - pos);
            if (r <= 0) break;
            pos += (size_t)r;
        }
        err_buf[pos] = '\0';
    }
    close(pipefd[0]);
    int status = 0;
    waitpid(pid, &status, 0);
    if (WIFEXITED(status)) return WEXITSTATUS(status);
    return -1;
}

bool vc_compile_skill_dir(const vc_config_t *cfg, gdp_bridge_t *bridge,
                          const char *skill_dir, vc_skill_meta_t *out_meta,
                          char *err_buf, size_t err_cap) {
    vc_skill_meta_t meta;
    if (!vc_load_skill_meta(skill_dir, &meta, err_buf, err_cap)) return false;
    if (meta.max_steps == 0 || meta.max_steps > 16u) meta.max_steps = 6;

    char skill_c[VC_MAX_PATH];
    char guard_h[VC_MAX_PATH];
    char proof_json_path[VC_MAX_PATH];
    char facts_path[VC_MAX_PATH];
    char bin_path[VC_MAX_PATH];
    char rt_c[VC_MAX_PATH];
    char inc_dir[VC_MAX_PATH];

    snprintf(skill_c, sizeof(skill_c), "%s/skill.c", skill_dir);
    snprintf(guard_h, sizeof(guard_h), "%s/skill_guard.h", skill_dir);
    snprintf(proof_json_path, sizeof(proof_json_path), "%s/proof.json", skill_dir);
    snprintf(facts_path, sizeof(facts_path), "%s/facts.json", skill_dir);
    snprintf(bin_path, sizeof(bin_path), "%s/skill.bin", skill_dir);
    snprintf(rt_c, sizeof(rt_c), "%s/src/reflex_skill_rt.c", cfg->runtime_dir);
    snprintf(inc_dir, sizeof(inc_dir), "%s/include", cfg->runtime_dir);

    if (access(skill_c, R_OK) != 0) {
        snprintf(err_buf, err_cap, "missing %s", skill_c);
        return false;
    }
    if (access(rt_c, R_OK) != 0) {
        snprintf(err_buf, err_cap, "missing skill runtime %s", rt_c);
        return false;
    }

    /* 1. Prove per-skill guard via gdp-wired v0.78.0 + emit_c + re-verify in pure-C23 kernel. */
    gdp_proof_t proof;
    memset(&proof, 0, sizeof(proof));
    char *cert_json = nullptr;
    char emit_digest[65] = {0};
    if (!vc_prove_per_skill_guard(bridge, meta.max_steps, meta.allow_external,
                                  meta.allow_destructive, &proof, &cert_json,
                                  emit_digest, err_buf, err_cap)) {
        return false;
    }
    if (cert_json) {
        vc_write_entire_file(proof_json_path, cert_json, strlen(cert_json));
        free(cert_json);
    }

    /* 2. Emit kernel-sealed skill_guard.h bound to emit_c provenance digest. */
    if (!vc_emit_skill_guard_header(guard_h, meta.id, meta.max_steps,
                                    meta.allow_external, meta.allow_destructive,
                                    &proof, emit_digest, err_buf, err_cap)) {
        return false;
    }

    /* 3. Compile + whole-program effect audit (prefer FTLC + --facts, fallback clang -std=c23). */
    bool have_ftlc = cfg->ftlc_path[0] && (access(cfg->ftlc_path, X_OK) == 0);
    char inc_skill_flag[VC_MAX_PATH + 4];
    char inc_rt_flag[VC_MAX_PATH + 4];
    snprintf(inc_skill_flag, sizeof(inc_skill_flag), "-I%s", skill_dir);
    snprintf(inc_rt_flag, sizeof(inc_rt_flag), "-I%s", inc_dir);

    if (have_ftlc) {
        char facts_flag[VC_MAX_PATH + 12];
        snprintf(facts_flag, sizeof(facts_flag), "--facts=%s", facts_path);
        const char *audit_argv[] = {
            cfg->ftlc_path, "-O0", "-Wall", "-Wextra", "-Werror",
            facts_flag, inc_skill_flag, inc_rt_flag,
            skill_c, rt_c, "-o", bin_path, nullptr
        };
        char comp_err[512] = {0};
        int rc = run_exec_capture(audit_argv, comp_err, sizeof(comp_err));
        if (rc != 0) {
            snprintf(err_buf, err_cap, "ftlc -O0 compile failed (rc=%d): %s", rc, comp_err);
            return false;
        }
        vc_audit_result_t audit;
        if (!vc_audit_ftlc_facts_file(facts_path, "skill_run", &audit)) {
            unlink(bin_path);
            snprintf(err_buf, err_cap, "%s", audit.error);
            return false;
        }
        /* Recompile optimized -O3 Mach-O binary. */
        const char *opt_argv[] = {
            cfg->ftlc_path, "-O3", "-Wall", "-Wextra", "-Werror",
            inc_skill_flag, inc_rt_flag,
            skill_c, rt_c, "-o", bin_path, nullptr
        };
        rc = run_exec_capture(opt_argv, comp_err, sizeof(comp_err));
        if (rc != 0) {
            unlink(bin_path);
            snprintf(err_buf, err_cap, "ftlc -O3 compile failed (rc=%d): %s", rc, comp_err);
            return false;
        }
        snprintf(meta.compiler, sizeof(meta.compiler), "ftlc-c23");
    } else {
        size_t slen = 0;
        char *src = vc_read_entire_file(skill_c, &slen);
        vc_audit_result_t audit;
        bool aok = src && vc_audit_c_source_fallback(src, &audit);
        free(src);
        if (!aok) {
            snprintf(err_buf, err_cap, "%s", audit.error[0] ? audit.error : "source audit failed");
            return false;
        }
        const char *clang_argv[] = {
            "clang", "-std=c23", "-O3", "-Wall", "-Wextra", "-Werror",
            inc_skill_flag, inc_rt_flag,
            skill_c, rt_c, "-o", bin_path, nullptr
        };
        char comp_err[512] = {0};
        int rc = run_exec_capture(clang_argv, comp_err, sizeof(comp_err));
        if (rc != 0) {
            snprintf(err_buf, err_cap, "clang -std=c23 compile failed (rc=%d): %s", rc, comp_err);
            return false;
        }
        snprintf(meta.compiler, sizeof(meta.compiler), "clang-c23");
    }

    /* 4. Warm macOS AMFI signature cache once via --probe (zero user-facing latency later). */
    const char *probe_argv[] = { bin_path, "--probe", nullptr };
    char probe_out[256] = {0};
    int prc = run_exec_capture(probe_argv, probe_out, sizeof(probe_out));
    if (prc != 0 || strstr(probe_out, "\"ok\":true") == nullptr) {
        unlink(bin_path);
        snprintf(err_buf, err_cap, "compiled skill probe failed (rc=%d): %s", prc, probe_out);
        return false;
    }

    /* 5. Pin SHA-256 of skill.bin and seal metadata via SkillLifecycleRule reset. */
    if (!vc_sha256_file(bin_path, meta.bundle_sha256)) {
        snprintf(err_buf, err_cap, "failed hashing %s", bin_path);
        return false;
    }
    snprintf(meta.proof_sha256, sizeof(meta.proof_sha256), "%s", proof.sha256);
    meta.proof_valid = true;
    uint64_t now = vc_now_ms();
    if (meta.created_ms == 0) meta.created_ms = now;
    meta.updated_ms = now;

    vc_lifecycle_input_t lin = {
        .clean_run = false,
        .failed = false,
        .user_stopped = false,
        .proof_valid = true,
        .external_or_destructive = meta.allow_external || meta.allow_destructive,
        .recompiled = true,
    };
    vc_skill_lifecycle_step(&meta, &lin);

    if (!vc_save_skill_meta(skill_dir, &meta, err_buf, err_cap)) return false;
    if (out_meta) *out_meta = meta;
    return true;
}
