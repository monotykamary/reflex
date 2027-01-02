/*
 * reflex_skill_rt.c — Minimal ISO C23 Pipe-Only Runtime for Compiled Reflex Skills.
 *
 * Runs inside a deny-default Apple Seatbelt sandbox (`sandbox-exec`) with NO
 * filesystem write, NO network, and NO child-process spawn privileges.
 * Communicates strictly over stdin/stdout JSONL with `reflex-voice-core`.
 *
 * Protocol:
 *   - `--probe`: exits 0 immediately (used once at compile time to warm AMFI).
 *   - Normal run: reads one initial JSONL init message from stdin:
 *       {"max_steps":4,"privacy_clear":true,"slots_valid":true,"user_stopped":false,"dry_run":false,"slots":{"app":"Ardia"}}
 *     Calls `skill_run(&env)`.
 *     For each `rx_cli`/`rx_cua`/`rx_hud_say`, writes one JSONL RPC request to stdout,
 *     flushes, and reads one JSONL reply line (`{"ok":true,"code":0}`) from stdin.
 *     Finally writes `{"op":"done","rc":<rc>}` to stdout and exits with `<rc>`.
 */
#include "reflex_skill.h"

#include <stdio.h>
#include <string.h>

#define RX_MAX_SLOTS 16u
#define RX_SLOT_KEY_MAX 64u
#define RX_SLOT_VAL_MAX 512u
#define RX_LINE_MAX 8192u

typedef struct rx_slot_entry {
    char key[RX_SLOT_KEY_MAX];
    char val[RX_SLOT_VAL_MAX];
} rx_slot_entry_t;

static rx_slot_entry_t g_slots[RX_MAX_SLOTS];
static size_t g_slot_count = 0;

static void write_json_escaped(FILE *out, const char *s) {
    fputc('"', out);
    if (s) {
        for (const unsigned char *p = (const unsigned char *)s; *p; ++p) {
            unsigned char c = *p;
            if (c == '"') {
                fputs("\\\"", out);
            } else if (c == '\\') {
                fputs("\\\\", out);
            } else if (c == '\n') {
                fputs("\\n", out);
            } else if (c == '\r') {
                fputs("\\r", out);
            } else if (c == '\t') {
                fputs("\\t", out);
            } else if (c < 0x20u) {
                static const char k_hex[] = "0123456789abcdef";
                fputs("\\u00", out);
                fputc(k_hex[(c >> 4) & 0xfu], out);
                fputc(k_hex[c & 0xfu], out);
            } else {
                fputc((int)c, out);
            }
        }
    }
    fputc('"', out);
}

static const char *skip_ws(const char *p) {
    while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') ++p;
    return p;
}

static const char *parse_json_string(const char *p, char *dst, size_t cap) {
    p = skip_ws(p);
    if (*p != '"') return nullptr;
    ++p;
    size_t n = 0;
    while (*p && *p != '"') {
        char ch = *p++;
        if (ch == '\\' && *p) {
            char esc = *p++;
            if (esc == 'n') ch = '\n';
            else if (esc == 'r') ch = '\r';
            else if (esc == 't') ch = '\t';
            else ch = esc;
        }
        if (n + 1u < cap) dst[n++] = ch;
    }
    if (*p != '"') return nullptr;
    if (cap > 0) dst[n] = '\0';
    return p + 1;
}

static const char *skip_json_value(const char *p) {
    p = skip_ws(p);
    if (*p == '"') {
        char tmp[4];
        return parse_json_string(p, tmp, sizeof(tmp));
    }
    if (*p == '{' || *p == '[') {
        char open = *p;
        char close = (open == '{') ? '}' : ']';
        int depth = 1;
        ++p;
        while (*p && depth > 0) {
            if (*p == '"') {
                char tmp[4];
                p = parse_json_string(p, tmp, sizeof(tmp));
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

static bool parse_bool_val(const char *p, bool *out, const char **next) {
    p = skip_ws(p);
    if (strncmp(p, "true", 4) == 0) {
        *out = true;
        *next = p + 4;
        return true;
    }
    if (strncmp(p, "false", 5) == 0) {
        *out = false;
        *next = p + 5;
        return true;
    }
    return false;
}

static bool parse_u32_val(const char *p, uint32_t *out, const char **next) {
    p = skip_ws(p);
    if (*p < '0' || *p > '9') return false;
    uint32_t v = 0;
    while (*p >= '0' && *p <= '9') {
        uint32_t d = (uint32_t)(*p - '0');
        if (v > (UINT32_MAX - d) / 10u) return false;
        v = v * 10u + d;
        ++p;
    }
    *out = v;
    *next = p;
    return true;
}

static const char *parse_slots_obj(const char *p) {
    p = skip_ws(p);
    if (*p != '{') return nullptr;
    ++p;
    g_slot_count = 0;
    while (true) {
        p = skip_ws(p);
        if (*p == '}') return p + 1;
        char k[RX_SLOT_KEY_MAX];
        char v[RX_SLOT_VAL_MAX];
        p = parse_json_string(p, k, sizeof(k));
        if (!p) return nullptr;
        p = skip_ws(p);
        if (*p != ':') return nullptr;
        ++p;
        p = skip_ws(p);
        if (*p == '"') {
            p = parse_json_string(p, v, sizeof(v));
            if (!p) return nullptr;
            if (g_slot_count < RX_MAX_SLOTS) {
                memcpy(g_slots[g_slot_count].key, k, sizeof(k));
                memcpy(g_slots[g_slot_count].val, v, sizeof(v));
                ++g_slot_count;
            }
        } else {
            p = skip_json_value(p);
            if (!p) return nullptr;
        }
        p = skip_ws(p);
        if (*p == ',') {
            ++p;
            continue;
        }
        if (*p == '}') return p + 1;
        return nullptr;
    }
}

static bool parse_init_line(const char *line, rx_env_t *env) {
    env->max_steps = 4;
    env->privacy_clear = false;
    env->slots_valid = false;
    env->user_stopped = true;
    env->dry_run = false;

    const char *p = skip_ws(line);
    if (*p != '{') return false;
    ++p;
    while (true) {
        p = skip_ws(p);
        if (*p == '}') return true;
        char key[64];
        p = parse_json_string(p, key, sizeof(key));
        if (!p) return false;
        p = skip_ws(p);
        if (*p != ':') return false;
        ++p;
        if (strcmp(key, "max_steps") == 0) {
            if (!parse_u32_val(p, &env->max_steps, &p)) return false;
        } else if (strcmp(key, "privacy_clear") == 0) {
            if (!parse_bool_val(p, &env->privacy_clear, &p)) return false;
        } else if (strcmp(key, "slots_valid") == 0) {
            if (!parse_bool_val(p, &env->slots_valid, &p)) return false;
        } else if (strcmp(key, "user_stopped") == 0) {
            if (!parse_bool_val(p, &env->user_stopped, &p)) return false;
        } else if (strcmp(key, "dry_run") == 0) {
            if (!parse_bool_val(p, &env->dry_run, &p)) return false;
        } else if (strcmp(key, "slots") == 0) {
            p = parse_slots_obj(p);
            if (!p) return false;
        } else {
            p = skip_json_value(p);
            if (!p) return false;
        }
        p = skip_ws(p);
        if (*p == ',') {
            ++p;
            continue;
        }
        if (*p == '}') return true;
        return false;
    }
}

static int read_rpc_reply_out(char *out_buf, size_t out_cap) {
    if (out_buf && out_cap > 0) out_buf[0] = '\0';
    char buf[RX_LINE_MAX];
    if (!fgets(buf, (int)sizeof(buf), stdin)) return RX_ERR_IPC;
    if (out_buf && out_cap > 0) {
        const char *p = strstr(buf, "\"out\":");
        if (p) {
            p = skip_ws(p + 6);
            if (*p == '"') {
                (void)parse_json_string(p, out_buf, out_cap);
            }
        }
    }
    if (strstr(buf, "\"ok\":true") != nullptr) return RX_OK;
    return RX_ERR_TOOL;
}

static int read_rpc_reply(void) {
    return read_rpc_reply_out(nullptr, 0);
}

const char *rx_slot(const char *name, const char *fallback) {
    if (!name) return fallback;
    for (size_t i = 0; i < g_slot_count; ++i) {
        if (strcmp(g_slots[i].key, name) == 0) {
            return g_slots[i].val;
        }
    }
    return fallback;
}

static int rx_cli_impl(const char *op, const char *bin, const char *const *argv,
                       char *out_buf, size_t out_cap) {
    if (!bin || !bin[0]) return RX_ERR_TOOL;
    fputs("{\"op\":", stdout);
    write_json_escaped(stdout, op);
    fputs(",\"bin\":", stdout);
    write_json_escaped(stdout, bin);
    fputs(",\"argv\":[", stdout);
    if (argv) {
        for (size_t i = 0; argv[i] != nullptr; ++i) {
            if (i > 0) fputc(',', stdout);
            write_json_escaped(stdout, argv[i]);
        }
    }
    fputs("]}\n", stdout);
    fflush(stdout);
    return read_rpc_reply_out(out_buf, out_cap);
}

int rx_cli(const char *bin, const char *const *argv) {
    return rx_cli_impl("cli", bin, argv, nullptr, 0);
}

int rx_cli_hud(const char *bin, const char *const *argv) {
    return rx_cli_impl("cli_hud", bin, argv, nullptr, 0);
}

int rx_cli_query(const char *bin, const char *const *argv, char *out_buf, size_t out_cap) {
    return rx_cli_impl("cli_query", bin, argv, out_buf, out_cap);
}

static int rx_cua_impl(const char *op, const char *tool, const char *args_json,
                       char *out_buf, size_t out_cap) {
    if (!tool || !tool[0]) return RX_ERR_TOOL;
    fputs("{\"op\":", stdout);
    write_json_escaped(stdout, op);
    fputs(",\"tool\":", stdout);
    write_json_escaped(stdout, tool);
    fputs(",\"args\":", stdout);
    if (args_json && args_json[0] == '{') {
        fputs(args_json, stdout);
    } else {
        fputs("{}", stdout);
    }
    fputs("}\n", stdout);
    fflush(stdout);
    return read_rpc_reply_out(out_buf, out_cap);
}

int rx_cua(const char *tool, const char *args_json) {
    return rx_cua_impl("cua", tool, args_json, nullptr, 0);
}

int rx_cua_query(const char *tool, const char *args_json, char *out_buf, size_t out_cap) {
    return rx_cua_impl("cua_query", tool, args_json, out_buf, out_cap);
}

int rx_hud_say(const char *text) {
    if (!text) return RX_ERR_TOOL;
    fputs("{\"op\":\"hud\",\"text\":", stdout);
    write_json_escaped(stdout, text);
    fputs("}\n", stdout);
    fflush(stdout);
    return read_rpc_reply();
}

int main(int argc, char **argv) {
    if (argc >= 2 && strcmp(argv[1], "--probe") == 0) {
        fputs("{\"op\":\"probe\",\"ok\":true}\n", stdout);
        fflush(stdout);
        return 0;
    }

    char init_line[RX_LINE_MAX];
    if (!fgets(init_line, (int)sizeof(init_line), stdin)) {
        fputs("{\"op\":\"done\",\"rc\":13,\"error\":\"missing init line\"}\n", stdout);
        fflush(stdout);
        return RX_ERR_IPC;
    }

    rx_env_t env;
    if (!parse_init_line(init_line, &env)) {
        fputs("{\"op\":\"done\",\"rc\":13,\"error\":\"malformed init line\"}\n", stdout);
        fflush(stdout);
        return RX_ERR_IPC;
    }

    int rc = skill_run(&env);
    fprintf(stdout, "{\"op\":\"done\",\"rc\":%d}\n", rc);
    fflush(stdout);
    return rc;
}
