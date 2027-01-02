/*
 * voice_core.h — Shared ISO C23 declarations for Reflex Voice & Skill Core (`reflex-voice-core`).
 *
 * All structs are ordered largest-alignment-first to compile cleanly under
 * FTLC `-Wall -Wextra -Werror` (which enables `-Wpadding`).
 */
#ifndef REFLEX_VOICE_CORE_H
#define REFLEX_VOICE_CORE_H

#include "gdp_wired.h"
#include "reflex_skill.h"
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define VC_MAX_PATH 1024u
#define VC_MAX_ID 96u
#define VC_MAX_TRIGGERS 16u
#define VC_MAX_SLOTS 8u
#define VC_MAX_ALLOWED 16u
#define VC_MAX_TEXT 256u
#define VC_MAX_ERR 512u
#define VC_MAX_RECENT_ACTIONS 5u
#define VC_PROMOTE_THRESHOLD 3u
#define VC_MAX_FAILURES 2u

typedef enum vc_slot_kind {
    VC_SLOT_SHORT_TEXT = 0,
    VC_SLOT_INSTALLED_APP,
    VC_SLOT_HTTPS_URL,
    VC_SLOT_NUMBER,
    VC_SLOT_MACHINE
} vc_slot_kind_t;

typedef struct vc_slot_def {
    char name[64];
    char default_val[256];
    vc_slot_kind_t kind;
    bool required;
} vc_slot_def_t;

typedef struct vc_slot_kv {
    char name[64];
    char value[512];
} vc_slot_kv_t;

typedef struct vc_skill_meta {
    uint64_t created_ms;
    uint64_t updated_ms;
    uint32_t max_steps;
    uint32_t clean_runs;
    uint32_t failures;
    uint32_t total_runs;
    uint32_t trigger_count;
    uint32_t slot_count;
    uint32_t allowed_bin_count;
    uint32_t allowed_tool_count;
    bool promoted;
    bool quarantined;
    bool allow_external;
    bool allow_destructive;
    bool proof_valid;
    bool uses_cua;
    bool uses_cli;
    char id[VC_MAX_ID];
    char title[VC_MAX_TEXT];
    char description[VC_MAX_TEXT];
    char compiler[64];
    char bundle_sha256[65];
    char proof_sha256[65];
    char triggers[VC_MAX_TRIGGERS][VC_MAX_TEXT];
    vc_slot_def_t slots[VC_MAX_SLOTS];
    char allowed_bins[VC_MAX_ALLOWED][64];
    char allowed_tools[VC_MAX_ALLOWED][64];
} vc_skill_meta_t;

typedef struct vc_dispatch_input {
    bool enabled;
    bool hash_matches;
    bool proof_valid;
    bool slots_valid;
    bool privacy_blocked;
    bool quarantined;
    bool promoted;
    bool exact_trigger;
    bool decision_confirmed;
    bool risk_high;
} vc_dispatch_input_t;

typedef struct vc_dispatch_output {
    bool run_l0;
    bool run_l1;
} vc_dispatch_output_t;

typedef struct vc_lifecycle_input {
    bool clean_run;
    bool failed;
    bool user_stopped;
    bool proof_valid;
    bool external_or_destructive;
    bool recompiled;
} vc_lifecycle_input_t;

typedef struct vc_match_result {
    double score;
    uint32_t slot_count;
    bool matched;
    bool exact;
    bool slots_valid;
    vc_skill_meta_t meta;
    vc_slot_kv_t slots[VC_MAX_SLOTS];
} vc_match_result_t;

typedef struct vc_run_result {
    double elapsed_ms;
    int32_t rc;
    uint32_t steps_executed;
    bool ok;
    bool blocked_by_policy;
    char hud_text[1024];
    char error[VC_MAX_ERR];
} vc_run_result_t;

typedef struct vc_config {
    char skills_dir[VC_MAX_PATH];
    char runtime_dir[VC_MAX_PATH];
    char ftlc_path[VC_MAX_PATH];
    char ffi_lib_path[VC_MAX_PATH];
    char cua_sock_path[VC_MAX_PATH];
} vc_config_t;

typedef struct vc_recent_action {
    uint64_t at_ms;
    char tier[24];
    char summary[256];
    char output[1024];
} vc_recent_action_t;

typedef struct vc_entities {
    uint64_t updated_ms;
    uint32_t recent_count;
    char last_app[128];
    char last_url[384];
    char last_pr[32];
    char last_machine[64];
    char last_skill[VC_MAX_ID];
    char last_utterance[VC_MAX_TEXT];
    vc_recent_action_t recent[VC_MAX_RECENT_ACTIONS];
} vc_entities_t;

/* policies.c */
vc_dispatch_output_t vc_skill_dispatch_gate(const vc_dispatch_input_t *in);
void vc_skill_lifecycle_step(vc_skill_meta_t *meta, const vc_lifecycle_input_t *in);
bool vc_prove_per_skill_guard(gdp_bridge_t *bridge, uint32_t max_steps,
                              bool allow_external, bool allow_destructive,
                              gdp_proof_t *out_proof, char **out_cert_json,
                              char out_emit_digest[65],
                              char *err_buf, size_t err_cap);
bool vc_emit_skill_guard_header(const char *out_path, const char *skill_id,
                                uint32_t max_steps, bool allow_external,
                                bool allow_destructive, const gdp_proof_t *proof,
                                const char *emit_digest,
                                char *err_buf, size_t err_cap);
bool vc_verify_core_policies(gdp_bridge_t *bridge, char *err_buf, size_t err_cap);

/* entities.c */
bool vc_load_entities(const vc_config_t *cfg, vc_entities_t *out);
bool vc_save_entities(const vc_config_t *cfg, const vc_entities_t *e);
void vc_record_working_context(const vc_config_t *cfg, const char *tier,
                               const char *summary, const char *output,
                               const char *app, const char *url, const char *pr,
                               const char *machine, const char *skill_id,
                               const char *utterance);

/* replays.c (Heuristic Learning golden replays + safe gated skill repair) */
bool vc_record_replay(const vc_config_t *cfg, const char *outcome, const char *tier,
                      const char *utterance, const char *skill_id, const char *app,
                      const char *reason, const char *expected_skill);
void vc_print_replays_json(const vc_config_t *cfg, uint32_t limit, void *file_ptr);
void vc_eval_replays_json(const vc_config_t *cfg, void *file_ptr);
bool vc_apply_skill_repair(const vc_config_t *cfg, gdp_bridge_t *bridge,
                           const char *skill_id, const char *candidate_c,
                           vc_skill_meta_t *out_meta, char *err_buf, size_t err_cap);

/* ftlc_audit.c */
typedef struct vc_audit_result {
    uint32_t functions_inspected;
    bool ok;
    bool called_guard;
    char error[VC_MAX_ERR];
} vc_audit_result_t;

bool vc_audit_ftlc_facts_file(const char *facts_path, const char *entry_fn,
                              vc_audit_result_t *out);
bool vc_audit_c_source_fallback(const char *c_source, vc_audit_result_t *out);

/* compiler.c */
bool vc_sha256_file(const char *path, char out_hex[65]);
bool vc_load_skill_meta(const char *skill_dir, vc_skill_meta_t *out, char *err, size_t err_cap);
bool vc_save_skill_meta(const char *skill_dir, const vc_skill_meta_t *meta, char *err, size_t err_cap);
bool vc_compile_skill_dir(const vc_config_t *cfg, gdp_bridge_t *bridge,
                          const char *skill_dir, vc_skill_meta_t *out_meta,
                          char *err_buf, size_t err_cap);

/* matcher.c */
bool vc_validate_slot_value(vc_slot_kind_t kind, const char *value);
bool vc_match_utterance(const vc_config_t *cfg, const char *utterance,
                        vc_match_result_t *out_best);
bool vc_match_skill_meta(const vc_skill_meta_t *meta, const char *utterance,
                         vc_match_result_t *out);

/* broker.c */
bool vc_run_skill(const vc_config_t *cfg, const char *skill_id,
                  const vc_slot_kv_t *slots, uint32_t slot_count,
                  bool privacy_blocked, bool decision_confirmed,
                  bool exact_trigger, bool dry_run,
                  const char *paraphrase_utterance,
                  vc_run_result_t *out);

/* distill.c */
bool vc_distill_turn_json(const vc_config_t *cfg, gdp_bridge_t *bridge,
                          const char *req_json, char *out_skill_id, size_t out_id_cap,
                          vc_skill_meta_t *out_meta, char *err_buf, size_t err_cap);

/* privacy.c */
void vc_privacy_redact(const char *in, char *out, size_t cap);

/* json helpers (in compiler.c) */
void vc_json_escape_to_file(void *file_ptr, const char *s);
char *vc_read_entire_file(const char *path, size_t *out_len);
bool vc_write_entire_file(const char *path, const char *data, size_t len);
uint64_t vc_now_ms(void);

#endif /* REFLEX_VOICE_CORE_H */
