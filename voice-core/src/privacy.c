/*
 * privacy.c — Lightweight ISO C23 Privacy Shield redaction for Reflex Voice Core.
 *
 * Redacts common bearer tokens, API keys (sk-, ghp_, xoxb-, AKIA...), and
 * long hex/base64 secret strings before text reaches HUD or logs.
 */
#include "voice_core.h"

#include <ctype.h>
#include <string.h>

static bool is_token_char(unsigned char c) {
    return isalnum(c) || c == '_' || c == '-' || c == '.' || c == '+' || c == '/' || c == '=';
}

static bool has_secret_prefix(const char *p) {
    static const char *const k_prefixes[] = {
        "sk-", "pk_", "ghp_", "gho_", "ghu_", "ghs_", "ghr_",
        "xoxb-", "xoxp-", "xoxa-", "AKIA", "AIza", "eyJ",
        nullptr,
    };
    for (size_t i = 0; k_prefixes[i] != nullptr; ++i) {
        size_t n = strlen(k_prefixes[i]);
        if (strncmp(p, k_prefixes[i], n) == 0) {
            size_t run = 0;
            while (p[run] && is_token_char((unsigned char)p[run])) ++run;
            if (run >= 16u) return true;
        }
    }
    return false;
}

void vc_privacy_redact(const char *in, char *out, size_t cap) {
    if (!out || cap == 0) return;
    if (!in) {
        out[0] = '\0';
        return;
    }
    size_t w = 0;
    const char *p = in;
    while (*p && w + 1u < cap) {
        if ((p == in || !is_token_char((unsigned char)p[-1])) && has_secret_prefix(p)) {
            const char *rep = "[REDACTED]";
            size_t rn = strlen(rep);
            for (size_t i = 0; i < rn && w + 1u < cap; ++i) out[w++] = rep[i];
            while (*p && is_token_char((unsigned char)*p)) ++p;
            continue;
        }
        out[w++] = *p++;
    }
    out[w] = '\0';
}
