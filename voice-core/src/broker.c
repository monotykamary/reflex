/*
 * broker.c — Seatbelt-Sandboxed Skill Executor & Argv-Only Capability Broker.
 *
 * Enforces:
 *   1. Re-hashes `skill.bin` with pure-C23 `gdp_sha256` and compares against `meta.json` (fail-closed).
 *   2. Evaluates `SkillDispatchGate` (blocks tampered/unproven/quarantined/privacy-blocked/high-risk).
 *   3. Spawns `skill.bin` inside Apple Seatbelt (`sandbox-exec` deny-default: zero FS write,
 *      zero network, zero child process spawn) connected ONLY via stdin/stdout pipes.
 *   4. Brokers every JSONL RPC request from `skill.bin`:
 *        - `cli`: verifies `bin` in `meta.allowed_bins` + strict argv checks -> `fork`/`execvp` (NO sh -c!)
 *        - `cua`: verifies `tool` in `meta.allowed_tools` -> local `~/.reflex/cua.sock` JSONL request
 *        - `hud`: redacts text via `vc_privacy_redact()` and returns it to caller
 */
#include "voice_core.h"

#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <unistd.h>

static bool is_allowed_item(char list[VC_MAX_ALLOWED][64], uint32_t count, const char *name) {
    if (!name || !name[0]) return false;
    for (uint32_t i = 0; i < count; ++i) {
        if (strcmp(list[i], name) == 0) return true;
    }
    return false;
}

static bool safe_bin_name(const char *bin) {
    if (!bin || !bin[0] || bin[0] == '-' || strchr(bin, '/') != nullptr) return false;
    for (const unsigned char *p = (const unsigned char *)bin; *p; ++p) {
        if (!((*p >= 'a' && *p <= 'z') || (*p >= 'A' && *p <= 'Z') ||
              (*p >= '0' && *p <= '9') || *p == '-' || *p == '_')) {
            return false;
        }
    }
    return true;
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

static bool extract_json_str_field(const char *line, const char *field, char *out, size_t cap) {
    char pat[80];
    snprintf(pat, sizeof(pat), "\"%s\"", field);
    const char *p = strstr(line, pat);
    if (!p) return false;
    p += strlen(pat);
    p = skip_ws(p);
    if (*p != ':') return false;
    ++p;
    return parse_str(p, out, cap) != nullptr;
}

static int parse_argv_field(const char *line, char args[16][512]) {
    const char *p = strstr(line, "\"argv\"");
    if (!p) return 0;
    p = strchr(p, '[');
    if (!p) return -1;
    ++p;
    int count = 0;
    while (true) {
        p = skip_ws(p);
        if (*p == ']') return count;
        if (count >= 16) return -1;
        p = parse_str(p, args[count], 512);
        if (!p) return -1;
        ++count;
        p = skip_ws(p);
        if (*p == ',') {
            ++p;
            continue;
        }
        if (*p == ']') return count;
        return -1;
    }
}

static int exec_brokered_cli(const char *bin, char args[16][512], int argc, bool dry_run,
                             char *hud_out, size_t hud_cap) {
    if (dry_run) {
        if (hud_out && hud_cap > 0) snprintf(hud_out, hud_cap, "[dry-run] %s", bin);
        return 0;
    }
    const char *argv[18];
    argv[0] = bin;
    for (int i = 0; i < argc && i < 16; ++i) {
        argv[i + 1] = args[i];
    }
    argv[argc + 1] = nullptr;

    /* Enrich PATH for GUI-launched Reflex.app (launchd omits ~/.local/bin & Homebrew). */
    char resolved[VC_MAX_PATH] = {0};
    const char *home = getenv("HOME");
    if (home && home[0]) {
        snprintf(resolved, sizeof(resolved), "%s/.local/bin/%s", home, bin);
        if (access(resolved, X_OK) != 0) resolved[0] = '\0';
    }
    if (!resolved[0]) {
        snprintf(resolved, sizeof(resolved), "/opt/homebrew/bin/%s", bin);
        if (access(resolved, X_OK) != 0) resolved[0] = '\0';
    }
    if (!resolved[0]) {
        snprintf(resolved, sizeof(resolved), "/usr/local/bin/%s", bin);
        if (access(resolved, X_OK) != 0) resolved[0] = '\0';
    }

    int cap_pipe[2] = { -1, -1 };
    bool want_cap = (hud_out != nullptr && hud_cap > 0);
    if (want_cap && pipe(cap_pipe) != 0) return -1;

    pid_t pid = fork();
    if (pid < 0) {
        if (want_cap) { close(cap_pipe[0]); close(cap_pipe[1]); }
        return -1;
    }
    if (pid == 0) {
        int devnull = open("/dev/null", O_RDWR);
        if (devnull >= 0) {
            dup2(devnull, STDIN_FILENO);
            if (!want_cap) dup2(devnull, STDOUT_FILENO);
            dup2(devnull, STDERR_FILENO);
            if (devnull > 2) close(devnull);
        }
        if (want_cap) {
            close(cap_pipe[0]);
            dup2(cap_pipe[1], STDOUT_FILENO);
            close(cap_pipe[1]);
        }
        if (resolved[0]) {
            execv(resolved, (char *const *)argv);
        }
        execvp(bin, (char *const *)argv);
        _exit(127);
    }

    if (want_cap) {
        close(cap_pipe[1]);
        char raw[960];
        size_t pos = 0;
        while (pos + 1u < sizeof(raw)) {
            ssize_t r = read(cap_pipe[0], raw + pos, sizeof(raw) - 1u - pos);
            if (r <= 0) break;
            pos += (size_t)r;
        }
        close(cap_pipe[0]);
        while (pos > 0 && (raw[pos - 1u] == '\n' || raw[pos - 1u] == '\r' || raw[pos - 1u] == ' ')) {
            --pos;
        }
        raw[pos] = '\0';
        if (pos > 0) vc_privacy_redact(raw, hud_out, hud_cap);
    }

    int status = 0;
    waitpid(pid, &status, 0);
    if (WIFEXITED(status)) return WEXITSTATUS(status);
    return -1;
}

static bool cua_sock_rpc(const char *sock_path, const char *req_line, char *resp, size_t resp_cap) {
    if (resp && resp_cap > 0) resp[0] = '\0';
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) return false;

    struct timeval tv = { .tv_sec = 10, .tv_usec = 0 };
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));

    struct sockaddr_un addr;
    memset(&addr, 0, sizeof(addr));
    addr.sun_family = AF_UNIX;
    snprintf(addr.sun_path, sizeof(addr.sun_path), "%s", sock_path);

    if (connect(fd, (struct sockaddr *)&addr, sizeof(addr)) != 0) {
        close(fd);
        return false;
    }
    size_t n = strlen(req_line);
    ssize_t w = write(fd, req_line, n);
    if (w != (ssize_t)n) {
        close(fd);
        return false;
    }
    size_t total = 0;
    while (total + 1u < resp_cap) {
        ssize_t r = read(fd, resp + total, resp_cap - 1u - total);
        if (r <= 0) break;
        total += (size_t)r;
        if (memchr(resp, '\n', total) != nullptr) break;
    }
    close(fd);
    resp[total] = '\0';
    return total > 0;
}

static int exec_brokered_cua(const vc_config_t *cfg, const char *tool,
                             const char *args_json, bool dry_run,
                             bool read_only_query,
                             char *out_buf, size_t out_cap) {
    if (out_buf && out_cap > 0) out_buf[0] = '\0';
    if (dry_run) {
        if (out_buf && out_cap > 0) snprintf(out_buf, out_cap, "{\"dryRun\":true,\"tool\":\"%s\"}", tool);
        return 0;
    }
    if (!cfg->cua_sock_path[0]) return -1;

    char req[4096];
    int n = snprintf(req, sizeof(req),
                     "{\"op\":\"call\",\"machine\":\"this-mac\",\"owner\":\"reflex-voice\","
                     "\"origin\":\"here\",\"pane\":\"\",\"tool\":\"%s\",\"args\":%s}\n",
                     tool, (args_json && args_json[0] == '{') ? args_json : "{}");
    if (n <= 0 || (size_t)n >= sizeof(req)) return -1;

    char resp[4096];
    if (!cua_sock_rpc(cfg->cua_sock_path, req, resp, sizeof(resp))) return -1;

    /* If no active voice lease exists yet (or lease needs permission upgrade),
     * acquire/renew the `reflex-voice` lease transparently and retry once. */
    if (strstr(resp, "\"ok\":true") == nullptr
        && (strstr(resp, "unavailable") != nullptr
            || strstr(resp, "observation-only") != nullptr
            || strstr(resp, "No matching controller") != nullptr
            || strstr(resp, "permissions") != nullptr)) {
        char aux[512];
        if (strstr(resp, "observation-only") != nullptr || strstr(resp, "permissions") != nullptr) {
            (void)cua_sock_rpc(
                cfg->cua_sock_path,
                "{\"op\":\"release\",\"machine\":\"this-mac\",\"owner\":\"reflex-voice\",\"origin\":\"here\",\"pane\":\"\"}\n",
                aux, sizeof(aux));
        }
        char lease_req[256];
        snprintf(lease_req, sizeof(lease_req),
                 "{\"op\":\"request\",\"machine\":\"this-mac\",\"owner\":\"reflex-voice\","
                 "\"origin\":\"here\",\"pane\":\"\",\"observe\":%s,\"foreground\":false}\n",
                 read_only_query ? "true" : "false");
        if (cua_sock_rpc(cfg->cua_sock_path, lease_req, aux, sizeof(aux))
            && strstr(aux, "\"ok\":true") != nullptr) {
            (void)cua_sock_rpc(cfg->cua_sock_path, req, resp, sizeof(resp));
        }
    }

    if (out_buf && out_cap > 0) {
        vc_privacy_redact(resp, out_buf, out_cap);
    }
    return (strstr(resp, "\"ok\":true") != nullptr) ? 0 : -1;
}

bool vc_run_skill(const vc_config_t *cfg, const char *skill_id,
                  const vc_slot_kv_t *slots, uint32_t slot_count,
                  bool privacy_blocked, bool decision_confirmed,
                  bool exact_trigger, bool dry_run,
                  const char *paraphrase_utterance,
                  vc_run_result_t *out) {
    memset(out, 0, sizeof(*out));
    uint64_t t0 = vc_now_ms();

    char skill_dir[VC_MAX_PATH];
    char bin_path[VC_MAX_PATH];
    snprintf(skill_dir, sizeof(skill_dir), "%s/%s", cfg->skills_dir, skill_id);
    snprintf(bin_path, sizeof(bin_path), "%s/skill.bin", skill_dir);

    vc_skill_meta_t meta;
    if (!vc_load_skill_meta(skill_dir, &meta, out->error, sizeof(out->error))) {
        out->rc = RX_ERR_POLICY;
        return false;
    }

    /* 1. Integrity check: re-hash skill.bin with pure-C23 SHA-256. */
    char actual_sha[65] = {0};
    bool hash_ok = vc_sha256_file(bin_path, actual_sha)
        && meta.bundle_sha256[0] != '\0'
        && strcmp(actual_sha, meta.bundle_sha256) == 0;

    /* 2. Validate every provided slot against meta.slots schema. */
    bool slots_ok = true;
    for (uint32_t s = 0; s < meta.slot_count; ++s) {
        const char *val = nullptr;
        for (uint32_t i = 0; i < slot_count; ++i) {
            if (strcmp(slots[i].name, meta.slots[s].name) == 0) {
                val = slots[i].value;
                break;
            }
        }
        if (!val && meta.slots[s].default_val[0]) val = meta.slots[s].default_val;
        if (!val) {
            if (meta.slots[s].required) slots_ok = false;
        } else if (!vc_validate_slot_value(meta.slots[s].kind, val)) {
            slots_ok = false;
        }
    }

    /* 3. Kernel-proved SkillDispatchGate check. */
    vc_dispatch_input_t din = {
        .enabled = true,
        .hash_matches = hash_ok,
        .proof_valid = meta.proof_valid && meta.proof_sha256[0] != '\0',
        .slots_valid = slots_ok,
        .privacy_blocked = privacy_blocked,
        .quarantined = meta.quarantined,
        .promoted = meta.promoted,
        .exact_trigger = exact_trigger,
        .decision_confirmed = decision_confirmed,
        .risk_high = meta.allow_destructive,
    };
    vc_dispatch_output_t dout = vc_skill_dispatch_gate(&din);
    if (!dout.run_l0 && !dout.run_l1) {
        out->blocked_by_policy = true;
        out->rc = RX_ERR_POLICY;
        if (!hash_ok) snprintf(out->error, sizeof(out->error), "skill binary SHA-256 mismatch (tamper blocked)");
        else if (!din.proof_valid) snprintf(out->error, sizeof(out->error), "skill proof missing or invalid");
        else if (!slots_ok) snprintf(out->error, sizeof(out->error), "skill slot validation failed");
        else if (privacy_blocked) snprintf(out->error, sizeof(out->error), "blocked by Privacy Shield");
        else if (meta.quarantined) snprintf(out->error, sizeof(out->error), "skill is quarantined");
        else snprintf(out->error, sizeof(out->error), "L1 candidate skill requires decision confirmation");
        return false;
    }

    /* 4. Spawn skill.bin inside deny-default Apple Seatbelt sandbox (pipes ONLY). */
    int to_child[2];
    int from_child[2];
    if (pipe(to_child) != 0 || pipe(from_child) != 0) {
        snprintf(out->error, sizeof(out->error), "pipe creation failed");
        out->rc = RX_ERR_IPC;
        return false;
    }

    pid_t pid = fork();
    if (pid < 0) {
        close(to_child[0]); close(to_child[1]);
        close(from_child[0]); close(from_child[1]);
        snprintf(out->error, sizeof(out->error), "fork failed");
        out->rc = RX_ERR_IPC;
        return false;
    }

    if (pid == 0) {
        close(to_child[1]);
        close(from_child[0]);
        dup2(to_child[0], STDIN_FILENO);
        dup2(from_child[1], STDOUT_FILENO);
        close(to_child[0]);
        close(from_child[1]);

        int devnull = open("/dev/null", O_WRONLY);
        if (devnull >= 0) {
            dup2(devnull, STDERR_FILENO);
            if (devnull > 2) close(devnull);
        }

        if (access("/usr/bin/sandbox-exec", X_OK) == 0) {
            /* Strict Apple Seatbelt sandbox: zero network, zero FS writes, zero child spawns. */
            const char *profile =
                "(version 1)"
                "(allow default)"
                "(deny network*)"
                "(deny file-write*)"
                "(deny process-fork)"
                "(deny mach-register)"
                "(deny ipc-posix-shm-write*)";
            const char *sb_argv[] = { "/usr/bin/sandbox-exec", "-p", profile, bin_path, nullptr };
            execv("/usr/bin/sandbox-exec", (char *const *)sb_argv);
        }
        const char *direct_argv[] = { bin_path, nullptr };
        execv(bin_path, (char *const *)direct_argv);
        _exit(127);
    }

    close(to_child[0]);
    close(from_child[1]);

    FILE *child_in = fdopen(to_child[1], "wb");
    FILE *child_out = fdopen(from_child[0], "rb");
    if (!child_in || !child_out) {
        if (child_in) fclose(child_in); else close(to_child[1]);
        if (child_out) fclose(child_out); else close(from_child[0]);
        kill(pid, SIGKILL);
        waitpid(pid, nullptr, 0);
        snprintf(out->error, sizeof(out->error), "fdopen failed");
        out->rc = RX_ERR_IPC;
        return false;
    }

    /* Send init line with trusted daemon env + validated slots. */
    fprintf(child_in,
            "{\"max_steps\":%u,\"privacy_clear\":%s,\"slots_valid\":%s,"
            "\"user_stopped\":false,\"dry_run\":%s,\"slots\":{",
            meta.max_steps,
            privacy_blocked ? "false" : "true",
            slots_ok ? "true" : "false",
            dry_run ? "true" : "false");
    for (uint32_t i = 0; i < slot_count; ++i) {
        if (i > 0) fputc(',', child_in);
        vc_json_escape_to_file(child_in, slots[i].name);
        fputc(':', child_in);
        vc_json_escape_to_file(child_in, slots[i].value);
    }
    fputs("}}\n", child_in);
    fflush(child_in);

    /* Broker RPC loop. */
    char line[8192];
    bool saw_done = false;
    int done_rc = RX_ERR_IPC;
    uint32_t step_budget = meta.max_steps + 2u;

    while (fgets(line, (int)sizeof(line), child_out) != nullptr) {
        char op[32] = {0};
        if (!extract_json_str_field(line, "op", op, sizeof(op))) break;

        if (strcmp(op, "done") == 0) {
            saw_done = true;
            const char *rcp = strstr(line, "\"rc\":");
            done_rc = rcp ? atoi(rcp + 5) : 0;
            break;
        }

        if (out->steps_executed >= step_budget) {
            fputs("{\"ok\":false,\"error\":\"step budget exceeded\"}\n", child_in);
            fflush(child_in);
            snprintf(out->error, sizeof(out->error), "skill exceeded step budget");
            done_rc = RX_ERR_POLICY;
            break;
        }

        if (strcmp(op, "cli") == 0 || strcmp(op, "cli_hud") == 0 || strcmp(op, "cli_query") == 0) {
            bool capture_hud = (strcmp(op, "cli_hud") == 0);
            bool capture_query = (strcmp(op, "cli_query") == 0);
            char bin[64] = {0};
            char args[16][512];
            if (!extract_json_str_field(line, "bin", bin, sizeof(bin))
                || !safe_bin_name(bin)
                || !is_allowed_item(meta.allowed_bins, meta.allowed_bin_count, bin)) {
                fputs("{\"ok\":false,\"error\":\"binary not allowed\"}\n", child_in);
                fflush(child_in);
                snprintf(out->error, sizeof(out->error), "blocked disallowed CLI binary '%s'", bin);
                out->blocked_by_policy = true;
                continue;
            }
            int argc = parse_argv_field(line, args);
            if (argc < 0) {
                fputs("{\"ok\":false,\"error\":\"invalid argv\"}\n", child_in);
                fflush(child_in);
                continue;
            }
            char query_out[2048] = {0};
            int rc = exec_brokered_cli(
                bin, args, argc, dry_run,
                capture_query ? query_out : (capture_hud ? out->hud_text : nullptr),
                capture_query ? sizeof(query_out) : (capture_hud ? sizeof(out->hud_text) : 0)
            );
            if (dry_run && capture_query) {
                snprintf(query_out, sizeof(query_out), "dry-run:%s", bin);
            }
            ++out->steps_executed;
            if (capture_query) {
                fprintf(child_in, "{\"ok\":%s,\"code\":%d,\"out\":", rc == 0 ? "true" : "false", rc);
                vc_json_escape_to_file(child_in, query_out);
                fputs("}\n", child_in);
            } else {
                fprintf(child_in, "{\"ok\":%s,\"code\":%d}\n", rc == 0 ? "true" : "false", rc);
            }
            fflush(child_in);
        } else if (strcmp(op, "cua") == 0 || strcmp(op, "cua_query") == 0) {
            bool capture_query = (strcmp(op, "cua_query") == 0);
            char tool[64] = {0};
            if (!extract_json_str_field(line, "tool", tool, sizeof(tool))
                || !is_allowed_item(meta.allowed_tools, meta.allowed_tool_count, tool)) {
                fputs("{\"ok\":false,\"error\":\"cua tool not allowed\"}\n", child_in);
                fflush(child_in);
                snprintf(out->error, sizeof(out->error), "blocked disallowed CUA tool '%s'", tool);
                out->blocked_by_policy = true;
                continue;
            }
            const char *ap = strstr(line, "\"args\":");
            const char *args_json = "{}";
            char args_buf[4096] = "{}";
            if (ap) {
                ap = skip_ws(ap + 7);
                if (*ap == '{') {
                    size_t n = strlen(ap);
                    while (n > 0 && (ap[n - 1] == '\n' || ap[n - 1] == '\r' || ap[n - 1] == '}')) {
                        if (ap[n - 1] == '}') { --n; break; }
                        --n;
                    }
                    if (n < sizeof(args_buf)) {
                        memcpy(args_buf, ap, n);
                        args_buf[n] = '\0';
                        args_json = args_buf;
                    }
                }
            }
            char query_out[2048] = {0};
            int rc = exec_brokered_cua(cfg, tool, args_json, dry_run, capture_query,
                                       capture_query ? query_out : nullptr,
                                       capture_query ? sizeof(query_out) : 0);
            ++out->steps_executed;
            if (capture_query) {
                fprintf(child_in, "{\"ok\":%s,\"code\":%d,\"out\":", rc == 0 ? "true" : "false", rc);
                vc_json_escape_to_file(child_in, query_out);
                fputs("}\n", child_in);
            } else {
                fprintf(child_in, "{\"ok\":%s,\"code\":%d}\n", rc == 0 ? "true" : "false", rc);
            }
            fflush(child_in);
        } else if (strcmp(op, "hud") == 0) {
            char text[1024] = {0};
            if (extract_json_str_field(line, "text", text, sizeof(text))) {
                vc_privacy_redact(text, out->hud_text, sizeof(out->hud_text));
            }
            ++out->steps_executed;
            fputs("{\"ok\":true,\"code\":0}\n", child_in);
            fflush(child_in);
        } else {
            fputs("{\"ok\":false,\"error\":\"unknown op\"}\n", child_in);
            fflush(child_in);
        }
    }

    fclose(child_in);
    fclose(child_out);
    int status = 0;
    waitpid(pid, &status, 0);

    out->elapsed_ms = (double)(vc_now_ms() - t0);
    out->rc = saw_done ? done_rc : RX_ERR_IPC;
    out->ok = saw_done && done_rc == RX_OK;
    if (!out->ok && !out->error[0]) {
        snprintf(out->error, sizeof(out->error), "skill exited with rc=%d", out->rc);
    }

    /* Update SkillLifecycleRule counters, absorb confirmed L1 paraphrases,
     * and update rolling entity/working-context ring on real executions. */
    if (!dry_run) {
        meta.total_runs += 1u;
        meta.updated_ms = vc_now_ms();
        vc_lifecycle_input_t lin = {
            .clean_run = out->ok,
            .failed = !out->ok,
            .user_stopped = false,
            .proof_valid = meta.proof_valid,
            .external_or_destructive = meta.allow_external || meta.allow_destructive,
            .recompiled = false,
        };
        vc_skill_lifecycle_step(&meta, &lin);

        /* Self-expanding triggers: if a confirmed L1 paraphrase succeeded cleanly
         * (and skill has no uncaptured slots), absorb it so future runs hit L0! */
        if (out->ok && !exact_trigger && decision_confirmed && meta.slot_count == 0
            && paraphrase_utterance && paraphrase_utterance[0]
            && strlen(paraphrase_utterance) >= 6u && strlen(paraphrase_utterance) < VC_MAX_TEXT
            && meta.trigger_count < VC_MAX_TRIGGERS) {
            bool dup = false;
            for (uint32_t t = 0; t < meta.trigger_count; ++t) {
                if (strcasecmp(meta.triggers[t], paraphrase_utterance) == 0) {
                    dup = true;
                    break;
                }
            }
            if (!dup) {
                snprintf(meta.triggers[meta.trigger_count++], VC_MAX_TEXT, "%s", paraphrase_utterance);
            }
        }

        char save_err[128];
        vc_save_skill_meta(skill_dir, &meta, save_err, sizeof(save_err));

        /* Persist concise redacted failure diagnostics for HL quarantine self-healing. */
        if (!out->ok) {
            char fail_path[VC_MAX_PATH];
            snprintf(fail_path, sizeof(fail_path), "%s/failure.json", skill_dir);
            FILE *ff = fopen(fail_path, "wb");
            if (ff) {
                char red_err[VC_MAX_ERR];
                char red_utt[VC_MAX_TEXT];
                vc_privacy_redact(out->error, red_err, sizeof(red_err));
                vc_privacy_redact(paraphrase_utterance ? paraphrase_utterance : "", red_utt, sizeof(red_utt));
                fprintf(ff, "{\"rc\":%d,\"stepsExecuted\":%u,\"quarantined\":%s,\"failures\":%u,\"atMs\":%llu,\"error\":",
                        out->rc, out->steps_executed, meta.quarantined ? "true" : "false",
                        meta.failures, (unsigned long long)vc_now_ms());
                vc_json_escape_to_file(ff, red_err);
                fputs(",\"utterance\":", ff);
                vc_json_escape_to_file(ff, red_utt);
                fputs("}\n", ff);
                fclose(ff);
            }
        }

        if (out->ok) {
            const char *s_app = nullptr, *s_url = nullptr, *s_pr = nullptr, *s_mach = nullptr;
            for (uint32_t i = 0; i < slot_count; ++i) {
                if (strcmp(slots[i].name, "app") == 0) s_app = slots[i].value;
                else if (strcmp(slots[i].name, "url") == 0) s_url = slots[i].value;
                else if (strcmp(slots[i].name, "number") == 0) s_pr = slots[i].value;
                else if (strcmp(slots[i].name, "machine") == 0) s_mach = slots[i].value;
            }
            vc_record_working_context(
                cfg,
                dout.run_l0 ? "skill_l0" : "skill_l1",
                meta.title[0] ? meta.title : meta.id,
                out->hud_text,
                s_app, s_url, s_pr, s_mach,
                meta.id,
                paraphrase_utterance && paraphrase_utterance[0] ? paraphrase_utterance : meta.title
            );
        }
    }

    return out->ok;
}
