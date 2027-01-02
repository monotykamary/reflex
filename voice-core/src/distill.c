/*
 * distill.c — Deterministic C23 Tier-2 Trace Lifter (Zero Extra LLM Call!).
 *
 * Inspects a completed Tier-2 turn's utterance + observed shell/CUA commands:
 *   {"utterance":"open Ardia and create a new tab","commands":["open -a Ardia","ardia browse new-tab"]}
 *
 * Eligibility & Safety Gate (fail-closed):
 *   - Splits `&&` chains into individual simple commands; REJECTS pipes (`|`),
 *     redirects (`>`, `<`), subshells (`$()`, backticks), semicolons (`;`),
 *     assignments, and secrets.
 *   - Only lifts known safe local-UI / read-only binaries:
 *       `open` (`-a <App>`), `ardia` (`browse new-tab|open|tabs|focus|back|forward|reload`),
 *       `reflex` (`hud say`), `osascript` (volume/media only — skipped if arbitrary).
 *   - Rejects destructive/mutating/code-editing commands (`rm`, `git push`, `curl -X POST`, etc.).
 *   - Parameterizes `{app}` (when `open -a <App>` matches a token in the utterance) and `{url}`.
 *   - Emits `skill.spec.json` + strict ISO C23 `skill.c` calling `skill_guard_step()`,
 *     then invokes `vc_compile_skill_dir()` (gdp-wired prove + ftlc --facts audit + -O3 + AMFI warm).
 */
#include "voice_core.h"

#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#define DISTILL_MAX_STEPS 8u
#define DISTILL_MAX_ARGS 10u

typedef struct lifted_step {
    char bin[64];
    char argv[DISTILL_MAX_ARGS][256];
    char cua_args_json[512];
    uint32_t argc;
    int32_t app_arg_idx;
    int32_t url_arg_idx;
    int32_t num_arg_idx;
    int32_t mach_arg_idx;
    bool is_cua;
    bool is_external;
    bool capture_hud;
} lifted_step_t;

static bool is_safe_cua_tool(const char *tool) {
    static const char *const k_safe[] = {
        "launch_app", "bring_to_front", "invoke_menu", "hotkey", "press_key", "scroll",
        "select_browser_tab", "browser_navigate", "get_window_state", "active_context", nullptr
    };
    for (size_t i = 0; k_safe[i] != nullptr; ++i) {
        if (strcmp(tool, k_safe[i]) == 0) return true;
    }
    return false;
}

static bool is_machine_name_str(const char *s) {
    if (!s || !s[0] || s[0] == '-' || strlen(s) > 48u) return false;
    for (const unsigned char *p = (const unsigned char *)s; *p; ++p) {
        if (!(isalnum(*p) || *p == '-' || *p == '_' || *p == '.')) return false;
    }
    return true;
}

static const char *skip_ws(const char *p) {
    while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') ++p;
    return p;
}

static const char *parse_json_str(const char *p, char *dst, size_t cap) {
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

static bool has_unsafe_shell_syntax(const char *cmd) {
    for (const char *p = cmd; *p; ++p) {
        char c = *p;
        if (c == '|' || c == ';' || c == '>' || c == '<' || c == '`' || c == '$' || c == '\n') {
            return true;
        }
        if (c == '&' && p[1] != '&' && (p == cmd || p[-1] != '&')) {
            return true;
        }
    }
    return false;
}

static bool tokenize_simple_cmd(const char *seg, char toks[DISTILL_MAX_ARGS + 1][256], uint32_t *out_n) {
    *out_n = 0;
    const char *p = seg;
    while (*p) {
        while (*p == ' ' || *p == '\t') ++p;
        if (!*p) break;
        if (*out_n >= DISTILL_MAX_ARGS + 1u) return false;
        size_t w = 0;
        char quote = 0;
        while (*p) {
            if (!quote && (*p == ' ' || *p == '\t')) break;
            if (!quote && (*p == '"' || *p == '\'')) {
                quote = *p++;
                continue;
            }
            if (quote && *p == quote) {
                quote = 0;
                ++p;
                continue;
            }
            if (w + 1u < 256u) toks[*out_n][w++] = *p;
            ++p;
        }
        if (quote != 0) return false; /* unclosed quote */
        toks[*out_n][w] = '\0';
        ++(*out_n);
    }
    return *out_n > 0;
}

static bool is_all_digits_str(const char *s) {
    if (!s || !s[0] || strlen(s) > 12u) return false;
    for (const unsigned char *p = (const unsigned char *)s; *p; ++p) {
        if (!isdigit(*p)) return false;
    }
    return true;
}

static bool utterance_contains_word_ci(const char *utt, const char *word) {
    size_t wlen = strlen(word);
    if (wlen == 0) return false;
    size_t ulen = strlen(utt);
    for (size_t i = 0; i + wlen <= ulen; ++i) {
        if (strncasecmp(utt + i, word, wlen) == 0 &&
            (i == 0 || !isalnum((unsigned char)utt[i - 1u])) &&
            (i + wlen == ulen || !isalnum((unsigned char)utt[i + wlen]))) {
            return true;
        }
    }
    return false;
}

/* Reject context-dependent conversational replies so "yes please" / "go with the recommended"
 * never gets distilled into a permanent trigger. */
static bool is_non_self_contained_utterance(const char *utt) {
    char low[VC_MAX_TEXT];
    size_t w = 0;
    uint32_t words = 0;
    bool in_word = false;
    for (const unsigned char *p = (const unsigned char *)utt; *p && w + 1u < sizeof(low); ++p) {
        unsigned char c = *p;
        if (c == '.' || c == '!' || c == '?' || c == ',') continue;
        if (isspace(c)) {
            if (in_word) { low[w++] = ' '; in_word = false; }
            continue;
        }
        if (!in_word) { ++words; in_word = true; }
        low[w++] = (char)tolower(c);
    }
    while (w > 0 && low[w - 1u] == ' ') --w;
    low[w] = '\0';

    if (words < 2u || low[0] == '(') return true;
    static const char *const k_blocked[] = {
        "yes please", "yes", "yeah", "yep", "ok", "okay", "sure",
        "go ahead", "do it", "do that", "lets do it", "let's do it",
        "tell it", "please hurry", "try that", "fix it", "feel free",
        "go with the recommended", "go with recommended",
        "did we stop", "where are we", "how close are we",
        "sounds good", "looks good", "ship it", "thank you", "thanks",
        nullptr,
    };
    for (size_t i = 0; k_blocked[i] != nullptr; ++i) {
        if (strcmp(low, k_blocked[i]) == 0) return true;
    }
    if (strncmp(low, "go with ", 8) == 0 || strncmp(low, "feel free ", 10) == 0) {
        return true;
    }
    return false;
}

static bool is_benign_env_prefix(const char *tok) {
    return strncmp(tok, "HOME=", 5) == 0 || strncmp(tok, "XDG_STATE_HOME=", 15) == 0;
}

static bool has_forbidden_flag(char argv[DISTILL_MAX_ARGS][256], uint32_t argc,
                               const char *const *bad) {
    for (uint32_t i = 0; i < argc; ++i) {
        for (size_t j = 0; bad[j] != nullptr; ++j) {
            if (strcmp(argv[i], bad[j]) == 0) return true;
        }
    }
    return false;
}

static bool is_safe_lifted_cmd(const char *bin, char argv[DISTILL_MAX_ARGS][256], uint32_t argc,
                               bool *out_external, bool *out_capture_hud) {
    *out_external = false;
    *out_capture_hud = false;
    if (strcmp(bin, "open") == 0) {
        /* Allow `open -a <App>` or `open https://...` */
        if (argc == 2 && strcmp(argv[0], "-a") == 0 && argv[1][0] != '-') return true;
        if (argc == 1 && (strncmp(argv[0], "https://", 8) == 0 || strncmp(argv[0], "http://", 7) == 0)) {
            return true;
        }
        return false;
    }
    if (strcmp(bin, "ardia") == 0) {
        if (argc >= 2 && strcmp(argv[0], "browse") == 0) {
            static const char *const k_safe_sub[] = {
                "new-tab", "tab", "open", "goto", "tabs", "focus", "reload", "back", "forward",
                "close-tab", "here", "read", "snapshot", nullptr
            };
            for (size_t i = 0; k_safe_sub[i] != nullptr; ++i) {
                if (strcmp(argv[1], k_safe_sub[i]) == 0) {
                    if (strcmp(argv[1], "tabs") == 0 || strcmp(argv[1], "here") == 0 || strcmp(argv[1], "read") == 0) {
                        *out_capture_hud = true;
                    }
                    return true;
                }
            }
        }
        return false;
    }
    if (strcmp(bin, "gh") == 0) {
        static const char *const k_bad[] = { "-X", "--method", "--input", "-F", "-f", nullptr };
        if (has_forbidden_flag(argv, argc, k_bad)) return false;
        if (argc >= 2 && (strcmp(argv[0], "pr") == 0 || strcmp(argv[0], "issue") == 0 || strcmp(argv[0], "run") == 0) &&
            (strcmp(argv[1], "list") == 0 || strcmp(argv[1], "status") == 0 || strcmp(argv[1], "view") == 0)) {
            *out_capture_hud = true;
            return true;
        }
        if (argc >= 2 && strcmp(argv[0], "search") == 0 &&
            (strcmp(argv[1], "prs") == 0 || strcmp(argv[1], "issues") == 0)) {
            *out_capture_hud = true;
            return true;
        }
        return false;
    }
    if (strcmp(bin, "tailscale") == 0 && argc == 1 && strcmp(argv[0], "status") == 0) {
        *out_capture_hud = true;
        return true;
    }
    if (strcmp(bin, "hc") == 0) {
        /* Strictly read-only fleet inspection (never `hc exec`, `hc rm`, `hc send`). */
        if (argc == 1 && (strcmp(argv[0], "ls") == 0 || strcmp(argv[0], "status") == 0)) {
            *out_capture_hud = true;
            return true;
        }
        if (argc == 2 && strcmp(argv[0], "get") == 0 && argv[1][0] != '-') {
            *out_capture_hud = true;
            return true;
        }
        if (argc >= 2 && strcmp(argv[0], "machine") == 0 &&
            (strcmp(argv[1], "ls") == 0 || strcmp(argv[1], "list") == 0 || strcmp(argv[1], "status") == 0)) {
            *out_capture_hud = true;
            return true;
        }
        return false;
    }
    if (strcmp(bin, "reflex") == 0) {
        /* Strictly read-only Reflex CLI (never `reflex post`, `reflex feed reply`, `reflex amp run`). */
        if (argc == 1 && (strcmp(argv[0], "ls") == 0 || strcmp(argv[0], "status") == 0)) {
            *out_capture_hud = true;
            return true;
        }
        if (argc >= 2 && strcmp(argv[0], "machine") == 0 &&
            (strcmp(argv[1], "ls") == 0 || strcmp(argv[1], "list") == 0)) {
            *out_capture_hud = true;
            return true;
        }
        if (argc >= 2 && strcmp(argv[0], "cua") == 0 &&
            (strcmp(argv[1], "ls") == 0 || strcmp(argv[1], "status") == 0)) {
            *out_capture_hud = true;
            return true;
        }
        if (argc >= 2 && strcmp(argv[0], "feed") == 0 &&
            (strcmp(argv[1], "--peek") == 0 || strcmp(argv[1], "--all") == 0)) {
            *out_capture_hud = true;
            return true;
        }
        return false;
    }
    if (strcmp(bin, "instabox") == 0 || strcmp(bin, "boat") == 0 ||
        strcmp(bin, "ovnfs") == 0 || strcmp(bin, "supercomputer") == 0 ||
        strcmp(bin, "railway") == 0) {
        /* Strictly read-only inspection subcommands. */
        if (argc >= 1 && (strcmp(argv[0], "ls") == 0 || strcmp(argv[0], "list") == 0 ||
                          strcmp(argv[0], "status") == 0 || strcmp(argv[0], "info") == 0 ||
                          strcmp(argv[0], "whoami") == 0)) {
            *out_capture_hud = true;
            return true;
        }
        return false;
    }
    if (strcmp(bin, "git") == 0) {
        static const char *const k_bad[] = { "-c", "--exec-path", "--git-dir", nullptr };
        if (has_forbidden_flag(argv, argc, k_bad)) return false;
        if (argc >= 1 && (strcmp(argv[0], "status") == 0 || strcmp(argv[0], "log") == 0 ||
                          (strcmp(argv[0], "branch") == 0 && argc == 1))) {
            *out_capture_hud = true;
            return true;
        }
        return false;
    }
    /* Read-only everyday macOS & dev inspection tools (zero mutations, zero pipes). */
    if (strcmp(bin, "uptime") == 0 || strcmp(bin, "sw_vers") == 0 ||
        strcmp(bin, "whoami") == 0 || strcmp(bin, "hostname") == 0) {
        if (argc <= 2) {
            *out_capture_hud = true;
            return true;
        }
        return false;
    }
    if (strcmp(bin, "date") == 0) {
        static const char *const k_bad[] = { "-s", "--set", nullptr };
        if (!has_forbidden_flag(argv, argc, k_bad) && argc <= 3) {
            *out_capture_hud = true;
            return true;
        }
        return false;
    }
    if (strcmp(bin, "df") == 0 && argc <= 2) {
        *out_capture_hud = true;
        return true;
    }
    if (strcmp(bin, "pmset") == 0 && argc == 2 && strcmp(argv[0], "-g") == 0 &&
        (strcmp(argv[1], "batt") == 0 || strcmp(argv[1], "ps") == 0 || strcmp(argv[1], "therm") == 0)) {
        *out_capture_hud = true;
        return true;
    }
    if (strcmp(bin, "diskutil") == 0 && argc >= 1 &&
        (strcmp(argv[0], "list") == 0 || strcmp(argv[0], "info") == 0)) {
        *out_capture_hud = true;
        return true;
    }
    if (strcmp(bin, "brew") == 0 && argc >= 1 &&
        (strcmp(argv[0], "list") == 0 || strcmp(argv[0], "outdated") == 0)) {
        *out_capture_hud = true;
        return true;
    }
    if (strcmp(bin, "docker") == 0 && argc >= 1 &&
        (strcmp(argv[0], "ps") == 0 || strcmp(argv[0], "images") == 0)) {
        *out_capture_hud = true;
        return true;
    }
    if (strcmp(bin, "kubectl") == 0 && argc >= 2 && strcmp(argv[0], "get") == 0) {
        *out_capture_hud = true;
        return true;
    }
    return false;
}

static void slugify_id(const char *utterance, char *out_id, size_t cap) {
    size_t w = 0;
    bool prev_dash = true;
    for (const unsigned char *p = (const unsigned char *)utterance; *p && w + 1u < cap && w < 48u; ++p) {
        if (isalnum(*p)) {
            out_id[w++] = (char)tolower(*p);
            prev_dash = false;
        } else if (!prev_dash) {
            out_id[w++] = '-';
            prev_dash = true;
        }
    }
    while (w > 0 && out_id[w - 1u] == '-') --w;
    if (w == 0) {
        snprintf(out_id, cap, "voice-skill-%llu", (unsigned long long)(vc_now_ms() % 100000ULL));
    } else {
        out_id[w] = '\0';
    }
}

static void replace_ci_once(const char *src, const char *needle, const char *repl,
                            char *dst, size_t cap) {
    size_t nlen = strlen(needle);
    if (nlen == 0) {
        snprintf(dst, cap, "%s", src);
        return;
    }
    size_t slen = strlen(src);
    for (size_t i = 0; i + nlen <= slen; ++i) {
        if (strncasecmp(src + i, needle, nlen) == 0 &&
            (i == 0 || !isalnum((unsigned char)src[i - 1u])) &&
            (i + nlen == slen || !isalnum((unsigned char)src[i + nlen]))) {
            snprintf(dst, cap, "%.*s%s%s", (int)i, src, repl, src + i + nlen);
            return;
        }
    }
    snprintf(dst, cap, "%s", src);
}

static void write_c_escaped(FILE *f, const char *s) {
    fputc('"', f);
    for (const unsigned char *p = (const unsigned char *)s; p && *p; ++p) {
        if (*p == '"' || *p == '\\') {
            fputc('\\', f);
            fputc((int)*p, f);
        } else if (*p >= 0x20u && *p < 0x7fu) {
            fputc((int)*p, f);
        }
    }
    fputc('"', f);
}

static void ensure_dir_recursive(const char *path) {
    char tmp[VC_MAX_PATH];
    snprintf(tmp, sizeof(tmp), "%s", path);
    for (char *p = tmp + 1; *p; ++p) {
        if (*p == '/') {
            *p = '\0';
            mkdir(tmp, 0700);
            *p = '/';
        }
    }
    mkdir(tmp, 0700);
}

bool vc_distill_turn_json(const vc_config_t *cfg, gdp_bridge_t *bridge,
                          const char *req_json, char *out_skill_id, size_t out_id_cap,
                          vc_skill_meta_t *out_meta, char *err_buf, size_t err_cap) {
    char utterance[VC_MAX_TEXT] = {0};
    const char *up = strstr(req_json, "\"utterance\"");
    if (!up) {
        snprintf(err_buf, err_cap, "missing utterance in distill request");
        return false;
    }
    up = strchr(up, ':');
    if (!up || !parse_json_str(up + 1, utterance, sizeof(utterance)) || !utterance[0]) {
        snprintf(err_buf, err_cap, "invalid utterance in distill request");
        return false;
    }

    /* Reject short conversational replies ("yes please", "go with the recommended", etc.). */
    if (is_non_self_contained_utterance(utterance)) {
        snprintf(err_buf, err_cap, "refused distillation: context-dependent conversational utterance");
        return false;
    }

    /* Check for secrets before ever saving a trigger or command. */
    char redacted[VC_MAX_TEXT];
    vc_privacy_redact(utterance, redacted, sizeof(redacted));
    if (strcmp(redacted, utterance) != 0) {
        snprintf(err_buf, err_cap, "refused distillation: utterance contains sensitive token");
        return false;
    }

    const char *cp = strstr(req_json, "\"commands\"");
    const char *cuap = strstr(req_json, "\"cuaActions\"");
    if (!cp && !cuap) {
        snprintf(err_buf, err_cap, "missing commands or cuaActions in distill request");
        return false;
    }

    lifted_step_t steps[DISTILL_MAX_STEPS];
    uint32_t step_count = 0;
    char app_default[128] = {0};
    char url_default[256] = {0};
    char num_default[32] = {0};
    char mach_default[64] = {0};
    bool any_external = false;
    bool uses_ardia = false;
    bool uses_cua = false;
    bool uses_cli = false;

    if (cp) {
        cp = strchr(cp, '[');
        if (!cp) {
            snprintf(err_buf, err_cap, "commands is not an array");
            return false;
        }
        ++cp;

        while (true) {
            cp = skip_ws(cp);
            if (*cp == ']') break;
            char raw_cmd[1024];
            cp = parse_json_str(cp, raw_cmd, sizeof(raw_cmd));
            if (!cp) {
                snprintf(err_buf, err_cap, "malformed command string in distill request");
                return false;
            }
            char cmd_redacted[1024];
            vc_privacy_redact(raw_cmd, cmd_redacted, sizeof(cmd_redacted));
            if (strcmp(cmd_redacted, raw_cmd) != 0) {
                snprintf(err_buf, err_cap, "refused distillation: command contains sensitive secret");
                return false;
            }
            if (has_unsafe_shell_syntax(raw_cmd)) {
                snprintf(err_buf, err_cap, "skipping non-distillable shell command (pipes/redirects/subshells)");
                return false;
            }

            /* Split on `&&` into sequential argv commands. */
            char *cursor = raw_cmd;
            while (cursor && *cursor) {
                char *amp = strstr(cursor, "&&");
                if (amp) *amp = '\0';

                char toks[DISTILL_MAX_ARGS + 1][256];
                uint32_t ntoks = 0;
                if (!tokenize_simple_cmd(cursor, toks, &ntoks)) {
                    snprintf(err_buf, err_cap, "failed tokenizing command segment");
                    return false;
                }
                /* Skip benign HOME=/XDG_STATE_HOME= prefixes; reject any other KEY=VAL override. */
                uint32_t start_tok = 0;
                while (start_tok < ntoks && strchr(toks[start_tok], '=') != nullptr) {
                    if (!is_benign_env_prefix(toks[start_tok])) {
                        snprintf(err_buf, err_cap, "refused distillation: unsupported env override '%s'", toks[start_tok]);
                        return false;
                    }
                    ++start_tok;
                }
                if (start_tok >= ntoks) {
                    snprintf(err_buf, err_cap, "empty command after env prefix");
                    return false;
                }
                if (step_count >= DISTILL_MAX_STEPS) {
                    snprintf(err_buf, err_cap, "too many steps to auto-distill (max %u)", DISTILL_MAX_STEPS);
                    return false;
                }
                lifted_step_t *st = &steps[step_count];
                memset(st, 0, sizeof(*st));
                st->app_arg_idx = -1;
                st->url_arg_idx = -1;
                st->num_arg_idx = -1;
                st->mach_arg_idx = -1;
                /* Strip trusted absolute binary directory prefixes (e.g. /opt/homebrew/bin/gh,
                 * /usr/bin/open, ~/.local/bin/ardia) down to basename for safe allowlist check. */
                const char *bin_tok = toks[start_tok];
                const char *slash = strrchr(bin_tok, '/');
                if (slash && slash[1] != '\0') {
                    if (strncmp(bin_tok, "/usr/bin/", 9) == 0 ||
                        strncmp(bin_tok, "/bin/", 5) == 0 ||
                        strncmp(bin_tok, "/usr/sbin/", 10) == 0 ||
                        strncmp(bin_tok, "/opt/homebrew/bin/", 18) == 0 ||
                        strncmp(bin_tok, "/usr/local/bin/", 15) == 0 ||
                        strstr(bin_tok, "/.local/bin/") != nullptr) {
                        bin_tok = slash + 1;
                    }
                }
                snprintf(st->bin, sizeof(st->bin), "%s", bin_tok);
                for (uint32_t i = start_tok + 1u; i < ntoks; ++i) {
                    snprintf(st->argv[st->argc++], sizeof(st->argv[0]), "%s", toks[i]);
                }
                bool ext = false;
                bool cap_hud = false;
                if (!is_safe_lifted_cmd(st->bin, st->argv, st->argc, &ext, &cap_hud)) {
                    snprintf(err_buf, err_cap, "command '%s' is outside safe auto-distillation allowlist", st->bin);
                    return false;
                }
                if (ext) any_external = true;
                st->capture_hud = cap_hud;
                uses_cli = true;
                if (strcmp(st->bin, "ardia") == 0) uses_ardia = true;

                /* Parameterize `{app}` if `open -a <App>` matches utterance. */
                if (strcmp(st->bin, "open") == 0 && st->argc == 2 && strcmp(st->argv[0], "-a") == 0) {
                    if (!app_default[0]) {
                        snprintf(app_default, sizeof(app_default), "%s", st->argv[1]);
                    }
                    if (strcasecmp(st->argv[1], app_default) == 0) {
                        st->app_arg_idx = 1;
                    }
                }
                /* Parameterize `{machine}` when `--on <machine>` or `hc get <machine>` matches utterance. */
                for (uint32_t i = 0; i + 1u < st->argc; ++i) {
                    if ((strcmp(st->argv[i], "--on") == 0 ||
                         (strcmp(st->bin, "hc") == 0 && strcmp(st->argv[i], "get") == 0)) &&
                        is_machine_name_str(st->argv[i + 1u]) &&
                        utterance_contains_word_ci(utterance, st->argv[i + 1u])) {
                        if (!mach_default[0]) snprintf(mach_default, sizeof(mach_default), "%s", st->argv[i + 1u]);
                        if (strcasecmp(st->argv[i + 1u], mach_default) == 0) {
                            st->mach_arg_idx = (int32_t)(i + 1u);
                        }
                    }
                }
                /* Parameterize `{url}` and `{number}` if they appear in the utterance. */
                for (uint32_t i = 0; i < st->argc; ++i) {
                    if (strncmp(st->argv[i], "https://", 8) == 0 || strncmp(st->argv[i], "http://", 7) == 0) {
                        if (!url_default[0]) snprintf(url_default, sizeof(url_default), "%s", st->argv[i]);
                        if (strcmp(st->argv[i], url_default) == 0) st->url_arg_idx = (int32_t)i;
                    } else if (is_all_digits_str(st->argv[i]) && utterance_contains_word_ci(utterance, st->argv[i])) {
                        if (!num_default[0]) snprintf(num_default, sizeof(num_default), "%s", st->argv[i]);
                        if (strcmp(st->argv[i], num_default) == 0) st->num_arg_idx = (int32_t)i;
                    }
                }
                ++step_count;

                cursor = amp ? (amp + 2) : nullptr;
            }

            cp = skip_ws(cp);
            if (*cp == ',') {
                ++cp;
                continue;
            }
            if (*cp == ']') break;
            snprintf(err_buf, err_cap, "malformed commands array");
            return false;
        }
    }

    /* Hybrid CUA + CLI distillation: lift safe native CUA actions (`rx_cua`) from Tier-1 traces. */
    if (cuap) {
        cuap = strchr(cuap, '[');
        if (!cuap) {
            snprintf(err_buf, err_cap, "cuaActions is not an array");
            return false;
        }
        ++cuap;
        while (true) {
            cuap = skip_ws(cuap);
            if (*cuap == ']') break;
            if (*cuap != '{') {
                snprintf(err_buf, err_cap, "malformed cuaActions entry");
                return false;
            }
            /* Find matching '}' for this action object. */
            const char *obj_start = cuap;
            int depth = 0;
            bool in_str = false;
            while (*cuap) {
                if (*cuap == '"' && (cuap == obj_start || cuap[-1] != '\\')) in_str = !in_str;
                else if (!in_str) {
                    if (*cuap == '{') ++depth;
                    else if (*cuap == '}') { --depth; if (depth == 0) { ++cuap; break; } }
                }
                ++cuap;
            }
            if (depth != 0) {
                snprintf(err_buf, err_cap, "unclosed cuaActions object");
                return false;
            }
            size_t olen = (size_t)(cuap - obj_start);
            char obj_buf[1024];
            if (olen >= sizeof(obj_buf)) olen = sizeof(obj_buf) - 1u;
            memcpy(obj_buf, obj_start, olen);
            obj_buf[olen] = '\0';

            char tool[64] = {0};
            const char *tp = strstr(obj_buf, "\"tool\"");
            if (!tp || !(tp = strchr(tp, ':')) || !parse_json_str(tp + 1, tool, sizeof(tool))) {
                snprintf(err_buf, err_cap, "cuaActions entry missing tool");
                return false;
            }
            if (!is_safe_cua_tool(tool)) {
                snprintf(err_buf, err_cap, "cua tool '%s' is outside safe auto-distillation allowlist", tool);
                return false;
            }
            char args_json[512] = "{}";
            const char *ap = strstr(obj_buf, "\"args\"");
            if (ap && (ap = strchr(ap, ':'))) {
                ap = skip_ws(ap + 1);
                if (*ap == '{') {
                    const char *as = ap;
                    int ad = 0;
                    bool ais = false;
                    while (*ap) {
                        if (*ap == '"' && (ap == as || ap[-1] != '\\')) ais = !ais;
                        else if (!ais) {
                            if (*ap == '{') ++ad;
                            else if (*ap == '}') { --ad; if (ad == 0) { ++ap; break; } }
                        }
                        ++ap;
                    }
                    if (ad == 0) {
                        size_t alen = (size_t)(ap - as);
                        if (alen < sizeof(args_json)) {
                            memcpy(args_json, as, alen);
                            args_json[alen] = '\0';
                        }
                    }
                }
            }
            char red_args[512];
            vc_privacy_redact(args_json, red_args, sizeof(red_args));
            if (strcmp(red_args, args_json) != 0) {
                snprintf(err_buf, err_cap, "refused distillation: cua args contain sensitive secret");
                return false;
            }
            if (step_count >= DISTILL_MAX_STEPS) {
                snprintf(err_buf, err_cap, "too many steps to auto-distill (max %u)", DISTILL_MAX_STEPS);
                return false;
            }
            lifted_step_t *st = &steps[step_count++];
            memset(st, 0, sizeof(*st));
            st->is_cua = true;
            st->app_arg_idx = -1;
            st->url_arg_idx = -1;
            st->num_arg_idx = -1;
            st->mach_arg_idx = -1;
            snprintf(st->bin, sizeof(st->bin), "%s", tool);
            snprintf(st->cua_args_json, sizeof(st->cua_args_json), "%s", args_json);
            uses_cua = true;

            cuap = skip_ws(cuap);
            if (*cuap == ',') { ++cuap; continue; }
            if (*cuap == ']') break;
            snprintf(err_buf, err_cap, "malformed cuaActions array");
            return false;
        }
    }

    if (step_count == 0) {
        snprintf(err_buf, err_cap, "no distillable commands or CUA actions in turn");
        return false;
    }

    /* Bug #1 fix: Never generalize `{app}` away from Ardia if another step calls `ardia`. */
    if (uses_ardia && app_default[0] && strcasecmp(app_default, "Ardia") == 0) {
        app_default[0] = '\0';
        for (uint32_t i = 0; i < step_count; ++i) steps[i].app_arg_idx = -1;
    }

    /* Build trigger pattern + skill ID. */
    char trigger_pat[VC_MAX_TEXT];
    snprintf(trigger_pat, sizeof(trigger_pat), "%s", utterance);
    if (app_default[0]) {
        char tmp[VC_MAX_TEXT];
        replace_ci_once(trigger_pat, app_default, "{app}", tmp, sizeof(tmp));
        snprintf(trigger_pat, sizeof(trigger_pat), "%s", tmp);
    }
    if (url_default[0]) {
        char tmp[VC_MAX_TEXT];
        replace_ci_once(trigger_pat, url_default, "{url}", tmp, sizeof(tmp));
        snprintf(trigger_pat, sizeof(trigger_pat), "%s", tmp);
    }
    if (num_default[0]) {
        char tmp[VC_MAX_TEXT];
        replace_ci_once(trigger_pat, num_default, "{number}", tmp, sizeof(tmp));
        snprintf(trigger_pat, sizeof(trigger_pat), "%s", tmp);
    }
    if (mach_default[0]) {
        char tmp[VC_MAX_TEXT];
        replace_ci_once(trigger_pat, mach_default, "{machine}", tmp, sizeof(tmp));
        snprintf(trigger_pat, sizeof(trigger_pat), "%s", tmp);
    }

    char skill_id[VC_MAX_ID];
    slugify_id(trigger_pat, skill_id, sizeof(skill_id));
    if (out_skill_id && out_id_cap > 0) snprintf(out_skill_id, out_id_cap, "%s", skill_id);

    char skill_dir[VC_MAX_PATH];
    snprintf(skill_dir, sizeof(skill_dir), "%s/%s", cfg->skills_dir, skill_id);
    ensure_dir_recursive(skill_dir);

    /* Build initial meta / spec. */
    vc_skill_meta_t meta;
    memset(&meta, 0, sizeof(meta));
    snprintf(meta.id, sizeof(meta.id), "%s", skill_id);
    snprintf(meta.title, sizeof(meta.title), "%s", utterance);
    snprintf(meta.description, sizeof(meta.description), "Auto-distilled from Companion trace (%u steps)", step_count);
    meta.max_steps = step_count + 1u;
    meta.allow_external = any_external;
    meta.allow_destructive = false;
    meta.uses_cli = uses_cli;
    meta.uses_cua = uses_cua;

    snprintf(meta.triggers[meta.trigger_count++], VC_MAX_TEXT, "%s", trigger_pat);
    if (strcasecmp(trigger_pat, utterance) != 0) {
        snprintf(meta.triggers[meta.trigger_count++], VC_MAX_TEXT, "%s", utterance);
    }

    if (app_default[0]) {
        vc_slot_def_t *s = &meta.slots[meta.slot_count++];
        snprintf(s->name, sizeof(s->name), "app");
        snprintf(s->default_val, sizeof(s->default_val), "%s", app_default);
        s->kind = VC_SLOT_INSTALLED_APP;
        s->required = false;
    }
    if (url_default[0]) {
        vc_slot_def_t *s = &meta.slots[meta.slot_count++];
        snprintf(s->name, sizeof(s->name), "url");
        snprintf(s->default_val, sizeof(s->default_val), "%s", url_default);
        s->kind = VC_SLOT_HTTPS_URL;
        s->required = false;
    }
    if (num_default[0]) {
        vc_slot_def_t *s = &meta.slots[meta.slot_count++];
        snprintf(s->name, sizeof(s->name), "number");
        snprintf(s->default_val, sizeof(s->default_val), "%s", num_default);
        s->kind = VC_SLOT_NUMBER;
        s->required = true;
    }
    if (mach_default[0]) {
        vc_slot_def_t *s = &meta.slots[meta.slot_count++];
        snprintf(s->name, sizeof(s->name), "machine");
        snprintf(s->default_val, sizeof(s->default_val), "%s", mach_default);
        s->kind = VC_SLOT_MACHINE;
        s->required = false;
    }

    /* Deduplicate allowedBins (CLI) and allowedTools (CUA). */
    for (uint32_t i = 0; i < step_count; ++i) {
        if (steps[i].is_cua) {
            bool seen = false;
            for (uint32_t j = 0; j < meta.allowed_tool_count; ++j) {
                if (strcmp(meta.allowed_tools[j], steps[i].bin) == 0) { seen = true; break; }
            }
            if (!seen && meta.allowed_tool_count < VC_MAX_ALLOWED) {
                snprintf(meta.allowed_tools[meta.allowed_tool_count++], 64, "%s", steps[i].bin);
            }
        } else {
            bool seen = false;
            for (uint32_t j = 0; j < meta.allowed_bin_count; ++j) {
                if (strcmp(meta.allowed_bins[j], steps[i].bin) == 0) { seen = true; break; }
            }
            if (!seen && meta.allowed_bin_count < VC_MAX_ALLOWED) {
                snprintf(meta.allowed_bins[meta.allowed_bin_count++], 64, "%s", steps[i].bin);
            }
        }
    }

    if (!vc_save_skill_meta(skill_dir, &meta, err_buf, err_cap)) return false;

    /* Emit strict ISO C23 skill.c calling `skill_guard_step()`. */
    char skill_c_path[VC_MAX_PATH];
    snprintf(skill_c_path, sizeof(skill_c_path), "%s/skill.c", skill_dir);
    FILE *f = fopen(skill_c_path, "wb");
    if (!f) {
        snprintf(err_buf, err_cap, "cannot write %s", skill_c_path);
        return false;
    }

    fprintf(f,
        "/* Auto-distilled ISO C23 Reflex Voice Skill: %s */\n"
        "#include \"reflex_skill.h\"\n"
        "#include \"skill_guard.h\"\n\n"
        "static bool vc_gate(skill_guard_state_t *st, const skill_guard_params_t *p,\n"
        "                    const rx_env_t *env, bool external, bool destructive) {\n"
        "    skill_guard_input_t in = {\n"
        "        .privacy_clear = env->privacy_clear,\n"
        "        .slots_valid   = env->slots_valid,\n"
        "        .user_stopped  = env->user_stopped,\n"
        "        .external      = external,\n"
        "        .destructive   = destructive,\n"
        "    };\n"
        "    skill_guard_step_result_t r = skill_guard_step(p, st, &in);\n"
        "    if (!r.ok || !r.flags.allow) return false;\n"
        "    *st = r.state;\n"
        "    return true;\n"
        "}\n\n"
        "int skill_run(const rx_env_t *env) {\n"
        "    skill_guard_params_t p  = { .max_steps = env->max_steps };\n"
        "    skill_guard_state_t  st = skill_guard_init(&p);\n",
        skill_id);

    if (app_default[0]) {
        fputs("    const char *slot_app = rx_slot(\"app\", ", f);
        write_c_escaped(f, app_default);
        fputs(");\n", f);
    }
    if (url_default[0]) {
        fputs("    const char *slot_url = rx_slot(\"url\", ", f);
        write_c_escaped(f, url_default);
        fputs(");\n", f);
    }
    if (num_default[0]) {
        fputs("    const char *slot_num = rx_slot(\"number\", ", f);
        write_c_escaped(f, num_default);
        fputs(");\n", f);
    }
    if (mach_default[0]) {
        fputs("    const char *slot_mach = rx_slot(\"machine\", ", f);
        write_c_escaped(f, mach_default);
        fputs(");\n", f);
    }
    fputc('\n', f);

    for (uint32_t i = 0; i < step_count; ++i) {
        fprintf(f, "    if (!vc_gate(&st, &p, env, %s, false)) return RX_ERR_POLICY;\n",
                steps[i].is_external ? "true" : "false");
        if (steps[i].is_cua) {
            fputs("    if (rx_cua(", f);
            write_c_escaped(f, steps[i].bin);
            fputs(", ", f);
            write_c_escaped(f, steps[i].cua_args_json);
            fputs(") != 0) return RX_ERR_TOOL;\n\n", f);
        } else {
            fprintf(f, "    const char *argv_%u[] = { ", i);
            for (uint32_t a = 0; a < steps[i].argc; ++a) {
                if ((int32_t)a == steps[i].app_arg_idx) {
                    fputs("slot_app, ", f);
                } else if ((int32_t)a == steps[i].url_arg_idx) {
                    fputs("slot_url, ", f);
                } else if ((int32_t)a == steps[i].num_arg_idx) {
                    fputs("slot_num, ", f);
                } else if ((int32_t)a == steps[i].mach_arg_idx) {
                    fputs("slot_mach, ", f);
                } else {
                    write_c_escaped(f, steps[i].argv[a]);
                    fputs(", ", f);
                }
            }
            fputs("nullptr };\n", f);
            fprintf(f, "    if (%s(", steps[i].capture_hud ? "rx_cli_hud" : "rx_cli");
            write_c_escaped(f, steps[i].bin);
            fprintf(f, ", argv_%u) != 0) return RX_ERR_TOOL;\n\n", i);
        }
    }

    fputs("    return RX_OK;\n}\n", f);
    fclose(f);

    /* Prove + audit with ftlc --facts + compile -O3 + AMFI probe warm! */
    return vc_compile_skill_dir(cfg, bridge, skill_dir, out_meta, err_buf, err_cap);
}
