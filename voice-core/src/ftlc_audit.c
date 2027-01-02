/*
 * ftlc_audit.c — Whole-program ISO C23 effect auditor driven by `ftlc -O0 --facts`.
 *
 * Parses `ftlc_facts: 1` JSON emitted by FTLC and performs a fixed-point
 * transitive call-graph walk starting at `skill_run`:
 *   1. Forbids `syscall != null`, `allocates != null`, `may_throw != null`
 *      on `skill_run` and every user helper it reaches.
 *   2. Forbids indirect/unknown callees (e.g. `__ftl_fnptr_call*`, `system`,
 *      `popen`, `execve`, `open`, `socket`, `dlopen`).
 *   3. Permits ONLY calls to:
 *      - internal user-defined helpers defined in the same skill TU (audited transitively),
 *      - `skill_guard_init` / `skill_guard_step` (emitted by gdp-wired),
 *      - trusted pipe-only broker helpers (`rx_slot`, `rx_cli`, `rx_cua`, `rx_hud_say`),
 *      - trivial pure C string inspection (`strcmp`, `strncmp`, `strlen`).
 *   4. Requires that `skill_run` transitively invokes `skill_guard_step`
 *      (eliminating "annotation theater").
 */
#include "voice_core.h"

#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define AUDIT_MAX_FUNCS 512u
#define AUDIT_MAX_CALLEES 64u
#define AUDIT_NAME_MAX 128u

typedef struct audit_fn {
    char name[AUDIT_NAME_MAX];
    char callees[AUDIT_MAX_CALLEES][AUDIT_NAME_MAX];
    char alloc_callee[AUDIT_NAME_MAX];
    char syscall_callee[AUDIT_NAME_MAX];
    uint32_t callee_count;
    bool runtime;
    bool has_syscall;
    bool has_alloc;
    bool has_throw;
    bool visited;
} audit_fn_t;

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
            ch = *p++;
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

static bool is_null_literal(const char *p) {
    p = skip_ws(p);
    return strncmp(p, "null", 4) == 0;
}

static bool is_allowed_external_callee(const char *name) {
    static const char *const k_allowed[] = {
        "skill_guard_init",
        "skill_guard_step",
        "rx_slot",
        "rx_cli",
        "rx_cli_hud",
        "rx_cli_query",
        "rx_cua",
        "rx_cua_query",
        "rx_hud_say",
        "strcmp",
        "strncmp",
        "strlen",
        "strchr",
        "strstr",
        "memcpy",
        "memset",
        nullptr,
    };
    for (size_t i = 0; k_allowed[i] != nullptr; ++i) {
        if (strcmp(name, k_allowed[i]) == 0) return true;
    }
    return false;
}

static const char *parse_calls_array(const char *p, audit_fn_t *fn) {
    p = skip_ws(p);
    if (*p != '[') return skip_val(p);
    ++p;
    while (true) {
        p = skip_ws(p);
        if (*p == ']') return p + 1;
        if (*p != '{') return nullptr;
        ++p;
        char callee[AUDIT_NAME_MAX] = {0};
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
            if (strcmp(k, "callee") == 0) {
                p = parse_str(p, callee, sizeof(callee));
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
        if (callee[0] && fn->callee_count < AUDIT_MAX_CALLEES) {
            snprintf(fn->callees[fn->callee_count++], AUDIT_NAME_MAX, "%s", callee);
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

static bool is_trusted_rx_boundary(const char *name) {
    return strcmp(name, "rx_cli") == 0
        || strcmp(name, "rx_cli_hud") == 0
        || strcmp(name, "rx_cli_query") == 0
        || strcmp(name, "rx_cua") == 0
        || strcmp(name, "rx_cua_query") == 0
        || strcmp(name, "rx_hud_say") == 0
        || strcmp(name, "rx_slot") == 0;
}

static const char *parse_effect_obj(const char *p, bool *has_eff, char callee_out[AUDIT_NAME_MAX]) {
    p = skip_ws(p);
    callee_out[0] = '\0';
    if (strncmp(p, "null", 4) == 0) {
        *has_eff = false;
        return p + 4;
    }
    *has_eff = true;
    if (*p != '{') return skip_val(p);
    ++p;
    while (true) {
        p = skip_ws(p);
        if (*p == '}') return p + 1;
        char k[64];
        p = parse_str(p, k, sizeof(k));
        if (!p) return nullptr;
        p = skip_ws(p);
        if (*p != ':') return nullptr;
        ++p;
        if (strcmp(k, "callee") == 0) {
            p = parse_str(p, callee_out, AUDIT_NAME_MAX);
        } else {
            p = skip_val(p);
        }
        if (!p) return nullptr;
        p = skip_ws(p);
        if (*p == ',') { ++p; continue; }
        if (*p == '}') return p + 1;
        return nullptr;
    }
}

static const char *parse_func_obj(const char *p, audit_fn_t *fn) {
    memset(fn, 0, sizeof(*fn));
    p = skip_ws(p);
    if (*p != '{') return nullptr;
    ++p;
    while (true) {
        p = skip_ws(p);
        if (*p == '}') return p + 1;
        char k[64];
        p = parse_str(p, k, sizeof(k));
        if (!p) return nullptr;
        p = skip_ws(p);
        if (*p != ':') return nullptr;
        ++p;
        p = skip_ws(p);
        if (strcmp(k, "name") == 0) {
            p = parse_str(p, fn->name, sizeof(fn->name));
        } else if (strcmp(k, "runtime") == 0) {
            fn->runtime = (strncmp(p, "true", 4) == 0);
            p = skip_val(p);
        } else if (strcmp(k, "syscall") == 0) {
            p = parse_effect_obj(p, &fn->has_syscall, fn->syscall_callee);
        } else if (strcmp(k, "allocates") == 0) {
            p = parse_effect_obj(p, &fn->has_alloc, fn->alloc_callee);
        } else if (strcmp(k, "may_throw") == 0) {
            fn->has_throw = !is_null_literal(p);
            p = skip_val(p);
        } else if (strcmp(k, "calls") == 0) {
            p = parse_calls_array(p, fn);
        } else {
            p = skip_val(p);
        }
        if (!p) return nullptr;
        p = skip_ws(p);
        if (*p == ',') {
            ++p;
            continue;
        }
        if (*p == '}') return p + 1;
        return nullptr;
    }
}

static int find_fn(const audit_fn_t *fns, uint32_t count, const char *name) {
    for (uint32_t i = 0; i < count; ++i) {
        if (strcmp(fns[i].name, name) == 0) return (int)i;
    }
    return -1;
}

static bool walk_fn(audit_fn_t *fns, uint32_t count, int idx, vc_audit_result_t *out) {
    audit_fn_t *fn = &fns[idx];
    if (fn->visited) return true;
    fn->visited = true;

    /* Trusted pipe runtime helpers (rx_cli/rx_cua/rx_hud_say) are audited at the boundary:
     * skill_run and its helpers must never invoke raw syscalls/alloc/throw directly. */
    if (fn->has_syscall && !is_trusted_rx_boundary(fn->syscall_callee)) {
        snprintf(out->error, sizeof(out->error),
                 "effect audit violation: '%s' performs a direct syscall (via '%s')",
                 fn->name, fn->syscall_callee[0] ? fn->syscall_callee : "self");
        return false;
    }
    if (fn->has_alloc && !is_trusted_rx_boundary(fn->alloc_callee)) {
        snprintf(out->error, sizeof(out->error),
                 "effect audit violation: '%s' performs heap allocation (via '%s')",
                 fn->name, fn->alloc_callee[0] ? fn->alloc_callee : "self");
        return false;
    }
    if (fn->has_throw) {
        snprintf(out->error, sizeof(out->error),
                 "effect audit violation: '%s' may throw", fn->name);
        return false;
    }

    for (uint32_t i = 0; i < fn->callee_count; ++i) {
        const char *callee = fn->callees[i];
        if (strcmp(callee, "skill_guard_step") == 0) {
            out->called_guard = true;
            continue;
        }
        if (strncmp(callee, "__ftl_fnptr_call", 16) == 0) {
            snprintf(out->error, sizeof(out->error),
                     "effect audit violation: '%s' performs indirect call '%s'", fn->name, callee);
            return false;
        }
        if (is_allowed_external_callee(callee)) {
            /* Do not recurse into trusted rx_* pipe runtime (it intentionally writes stdout/stdin). */
            continue;
        }
        int sub = find_fn(fns, count, callee);
        if (sub < 0 || fns[sub].runtime) {
            snprintf(out->error, sizeof(out->error),
                     "effect audit violation: '%s' calls disallowed function '%s'", fn->name, callee);
            return false;
        }
        if (!walk_fn(fns, count, sub, out)) return false;
    }
    return true;
}

bool vc_audit_ftlc_facts_file(const char *facts_path, const char *entry_fn,
                              vc_audit_result_t *out) {
    memset(out, 0, sizeof(*out));
    size_t len = 0;
    char *json = vc_read_entire_file(facts_path, &len);
    if (!json || len == 0) {
        free(json);
        snprintf(out->error, sizeof(out->error), "unable to read ftlc --facts file %s", facts_path);
        return false;
    }

    const char *p = strstr(json, "\"functions\"");
    if (!p) {
        free(json);
        snprintf(out->error, sizeof(out->error), "malformed ftlc --facts JSON: missing functions");
        return false;
    }
    p = strchr(p, '[');
    if (!p) {
        free(json);
        snprintf(out->error, sizeof(out->error), "malformed ftlc --facts JSON: functions not array");
        return false;
    }
    ++p;

    audit_fn_t *fns = calloc(AUDIT_MAX_FUNCS, sizeof(audit_fn_t));
    if (!fns) {
        free(json);
        snprintf(out->error, sizeof(out->error), "out of memory auditing facts");
        return false;
    }
    uint32_t count = 0;

    while (true) {
        p = skip_ws(p);
        if (*p == ']') break;
        if (count >= AUDIT_MAX_FUNCS) {
            free(fns);
            free(json);
            snprintf(out->error, sizeof(out->error), "too many functions in ftlc --facts");
            return false;
        }
        p = parse_func_obj(p, &fns[count]);
        if (!p) {
            free(fns);
            free(json);
            snprintf(out->error, sizeof(out->error), "failed parsing function entry in ftlc --facts");
            return false;
        }
        ++count;
        p = skip_ws(p);
        if (*p == ',') {
            ++p;
            continue;
        }
        if (*p == ']') break;
        free(fns);
        free(json);
        snprintf(out->error, sizeof(out->error), "unexpected token in ftlc --facts functions array");
        return false;
    }

    out->functions_inspected = count;
    int entry_idx = find_fn(fns, count, entry_fn ? entry_fn : "skill_run");
    if (entry_idx < 0) {
        free(fns);
        free(json);
        snprintf(out->error, sizeof(out->error), "entrypoint '%s' not found in ftlc --facts",
                 entry_fn ? entry_fn : "skill_run");
        return false;
    }

    bool ok = walk_fn(fns, count, entry_idx, out);
    if (ok && !out->called_guard) {
        snprintf(out->error, sizeof(out->error),
                 "effect audit violation: '%s' never invokes gdp-wired skill_guard_step()",
                 entry_fn ? entry_fn : "skill_run");
        ok = false;
    }
    out->ok = ok;
    free(fns);
    free(json);
    return ok;
}

/* Strict source-level fallback when FTLC is unavailable and clang -std=c23 is used. */
bool vc_audit_c_source_fallback(const char *c_source, vc_audit_result_t *out) {
    memset(out, 0, sizeof(*out));
    if (!c_source || !c_source[0]) {
        snprintf(out->error, sizeof(out->error), "empty skill C source");
        return false;
    }
    static const char *const k_forbidden[] = {
        "system(", "popen(", "execv", "execl", "posix_spawn", "fork(",
        "dlopen(", "dlsym(", "fopen(", "open(", "unlink(", "remove(",
        "socket(", "connect(", "malloc(", "calloc(", "realloc(",
        "__asm", "asm(", "syscall(", "<stdlib.h>", "<unistd.h>",
        "<sys/", "<dlfcn.h>", "<fcntl.h>", "<stdio.h>",
        nullptr,
    };
    for (size_t i = 0; k_forbidden[i] != nullptr; ++i) {
        if (strstr(c_source, k_forbidden[i]) != nullptr) {
            snprintf(out->error, sizeof(out->error),
                     "fallback audit violation: forbidden token '%s' in skill.c", k_forbidden[i]);
            return false;
        }
    }
    if (strstr(c_source, "skill_guard_step(") == nullptr) {
        snprintf(out->error, sizeof(out->error),
                 "fallback audit violation: skill.c never calls skill_guard_step()");
        return false;
    }
    out->called_guard = true;
    out->ok = true;
    return true;
}
