/*
 * reflex_skill.h — Pure ISO C23 Skill ABI for Reflex Distilled Voice Skills.
 *
 * Every distilled skill implements `int skill_run(const rx_env_t *env)` and
 * includes this header + its kernel-proved `skill_guard.h`.
 *
 * Security invariants enforced by `ftlc -O0 --facts` (effect audit) + Seatbelt:
 *   1. `skill_run()` MUST NOT invoke raw OS syscalls, allocate heap memory,
 *      throw, or perform indirect/unknown function calls.
 *   2. `skill_run()` MUST call the `gdp-wired`-emitted `skill_guard_step()`.
 *   3. All side effects happen exclusively via `rx_cli`, `rx_cua`, and
 *      `rx_hud_say`, which send JSONL RPC messages over stdout to the trusted
 *      `reflex-voice-core` broker (which enforces allowed_bins/tools & privacy).
 */
#ifndef REFLEX_SKILL_H
#define REFLEX_SKILL_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define RX_OK 0
#define RX_ERR_POLICY 10
#define RX_ERR_TOOL 11
#define RX_ERR_SLOT 12
#define RX_ERR_IPC 13

/* Ordered largest-alignment-first (zero -Wpadding under FTLC -Wextra -Werror). */
typedef struct rx_env {
    uint32_t max_steps;
    bool privacy_clear;
    bool slots_valid;
    bool user_stopped;
    bool dry_run;
} rx_env_t;

/* Look up a validated runtime slot value by name, or return fallback if absent. */
const char *rx_slot(const char *name, const char *fallback);

/* Brokered execve-style CLI call (no shell; argv is NULL-terminated, bin checked
 * against meta.json allowed_bins by reflex-voice-core). Returns 0 on success. */
int rx_cli(const char *bin, const char *const *argv);

/* Same as rx_cli, plus captures bounded stdout, redacts secrets via Privacy Shield,
 * and surfaces the concise output in the Reflex HUD (for read-only check skills). */
int rx_cli_hud(const char *bin, const char *const *argv);

/* Closed-loop read-only CLI query: runs brokered bin/argv (checked against allowed_bins),
 * redacts stdout via Privacy Shield, and copies bounded output into caller's stack buffer
 * so compiled C23 micro-controllers can inspect live state and branch without heap alloc. */
int rx_cli_query(const char *bin, const char *const *argv, char *out_buf, size_t out_cap);

/* Brokered CUA driver tool call (tool checked against meta.json allowed_tools).
 * args_json must be a valid JSON object string (e.g. "{\"app_name\":\"Ardia\"}"). */
int rx_cua(const char *tool, const char *args_json);

/* Closed-loop read-only CUA query (e.g. "get_window_state"): returns redacted
 * response text into caller's stack buffer so C23 skills can branch on live UI state. */
int rx_cua_query(const char *tool, const char *args_json, char *out_buf, size_t out_cap);

/* Display a short status/result message in the Reflex HUD (Privacy-Shielded). */
int rx_hud_say(const char *text);

/* Skill entrypoint implemented by the compiled skill.c file. */
int skill_run(const rx_env_t *env);

#endif /* REFLEX_SKILL_H */
