//! Canonical Meniscus × Nimvo design system token table.
//!
//! Single source of truth mirrored 100% from `docs/design.md`,
//! `docs/mobile-nimvo-ux-spec.md`, `app/Sources/Reflex/Design.swift`, and
//! `app/Sources/Reflex/Themes.swift`, exported to Swift (iOS/macOS), Kotlin (Android),
//! and Web so all clients share identical motion curves, glass materials, tones, and palettes.

use reflex_wire::{
    MeniscusMaterialPalette, MeniscusMotionTokens, MeniscusRgba, MeniscusSurfaceTokens,
    MeniscusThemePalette, MeniscusTokens, MeniscusToneTokens, MeniscusTypographyTokens,
};

fn rgba(hex: &str, r: f32, g: f32, b: f32, a: f32) -> MeniscusRgba {
    MeniscusRgba {
        hex: hex.to_string(),
        r,
        g,
        b,
        a,
    }
}

fn rgba_u8(hex: &str, r: u8, g: u8, b: u8, a: f32) -> MeniscusRgba {
    MeniscusRgba {
        hex: hex.to_string(),
        r: f32::from(r) / 255.0,
        g: f32::from(g) / 255.0,
        b: f32::from(b) / 255.0,
        a,
    }
}

/// Returns the canonical Meniscus × Nimvo design token table.
pub fn meniscus_tokens() -> MeniscusTokens {
    MeniscusTokens {
        version: "meniscus-nimvo-1".to_string(),
        motion: MeniscusMotionTokens {
            enter_ms: 240,
            exit_ms: 160,
            swap_ms: 200,
            micro_ms: 120,
            spring_ms: 300,
            arrive_ms: 350,
            arrive_bounce: 0.35,
            hover_intent_ms: 220,
            stagger_ms: 28,
            reduced_motion_ms: 120,
            ease_out_quint: vec![0.23, 1.0, 0.32, 1.0],
            bead_breathe_period_ms: 2800,
            key_release_fade_ms: 110,
            hotbar_collapse_ms: 280,
            drag_lock_hold_ms: 350,
            drag_lock_enter_ms: 220,
            double_tap_drag_ms: 220,
            posture_resize_debounce_ms: 250,
            fullscreen_idle_hide_ms: 3000,
        },
        tones_dark: MeniscusToneTokens {
            working: rgba("#5C8CFF", 0.36, 0.55, 1.0, 1.0),
            blocked: rgba("#FFB021", 1.0, 0.69, 0.13, 1.0),
            done: rgba("#40D187", 0.25, 0.82, 0.53, 1.0),
            idle: rgba_u8("#8E8E93", 142, 142, 147, 0.55),
            route: rgba("#9E7AFF", 0.62, 0.48, 1.0, 1.0),
            remote: rgba("#29B3C7", 0.16, 0.70, 0.78, 1.0),
            mic_live: rgba_u8("#FF8A2B", 255, 138, 43, 1.0),
        },
        tones_light: MeniscusToneTokens {
            working: rgba_u8("#3B6CF6", 59, 108, 246, 1.0),
            blocked: rgba_u8("#D98200", 217, 130, 0, 1.0),
            done: rgba_u8("#1D9A5A", 29, 154, 90, 1.0),
            idle: rgba_u8("#8E8E93", 142, 142, 147, 0.55),
            route: rgba_u8("#7856EE", 120, 86, 238, 1.0),
            remote: rgba_u8("#0E8FA3", 14, 143, 163, 1.0),
            mic_live: rgba_u8("#E66A00", 230, 106, 0, 1.0),
        },
        materials_dark: MeniscusMaterialPalette {
            canvas_bg: rgba_u8("#0B0B0D", 11, 11, 13, 1.0),
            glass_veil: rgba_u8("#16181E", 22, 24, 30, 0.72),
            glass_capsule: rgba_u8("#1C1E26", 28, 30, 38, 0.66),
            glass_rim: rgba_u8("#FFFFFF", 255, 255, 255, 0.16),
            glass_rim_top: rgba_u8("#FFFFFF", 255, 255, 255, 0.24),
            deck_shell: rgba_u8("#181A20", 24, 26, 32, 0.90),
            deck_keywell: rgba_u8("#0E0F14", 14, 15, 20, 0.42),
            deck_keywell_rim: rgba_u8("#FFFFFF", 255, 255, 255, 0.13),
            key_fill: rgba_u8("#343843", 52, 56, 67, 0.84),
            key_mod_fill: rgba_u8("#262932", 38, 41, 50, 0.86),
            key_rim: rgba_u8("#FFFFFF", 255, 255, 255, 0.09),
            key_pressed_glow: rgba_u8("#3B82F6", 59, 130, 246, 1.0),
            key_latched: rgba_u8("#5C8CFF", 92, 140, 255, 0.82),
            key_locked: rgba_u8("#3B82F6", 59, 130, 246, 1.0),
            key_legend_primary: rgba_u8("#F4F5F8", 244, 245, 248, 0.94),
            key_legend_secondary: rgba_u8("#F4F5F8", 244, 245, 248, 0.44),
            pad_surface: rgba_u8("#262932", 38, 41, 50, 0.72),
            pad_touch_halo: rgba_u8("#3B82F6", 59, 130, 246, 0.36),
            pad_drag_lock_outline: rgba_u8("#5CA0FF", 92, 160, 255, 0.78),
            commit_primary_bg: rgba_u8("#FFFFFF", 255, 255, 255, 1.0),
            commit_primary_ink: rgba_u8("#121318", 18, 19, 24, 1.0),
        },
        materials_light: MeniscusMaterialPalette {
            canvas_bg: rgba_u8("#F4F4F6", 244, 244, 246, 1.0),
            glass_veil: rgba_u8("#F6F7FA", 246, 247, 250, 0.76),
            glass_capsule: rgba_u8("#FFFFFF", 255, 255, 255, 0.74),
            glass_rim: rgba_u8("#101016", 16, 16, 22, 0.11),
            glass_rim_top: rgba_u8("#FFFFFF", 255, 255, 255, 0.85),
            deck_shell: rgba_u8("#EEF0F4", 238, 240, 244, 0.92),
            deck_keywell: rgba_u8("#D8DCE4", 216, 220, 228, 0.48),
            deck_keywell_rim: rgba_u8("#101016", 16, 16, 22, 0.12),
            key_fill: rgba_u8("#FFFFFF", 255, 255, 255, 0.94),
            key_mod_fill: rgba_u8("#E2E5EC", 226, 229, 236, 0.92),
            key_rim: rgba_u8("#101016", 16, 16, 22, 0.08),
            key_pressed_glow: rgba_u8("#2563EB", 37, 99, 235, 1.0),
            key_latched: rgba_u8("#3B6CF6", 59, 108, 246, 1.0),
            key_locked: rgba_u8("#2563EB", 37, 99, 235, 1.0),
            key_legend_primary: rgba_u8("#141418", 20, 20, 24, 0.92),
            key_legend_secondary: rgba_u8("#141418", 20, 20, 24, 0.44),
            pad_surface: rgba_u8("#FFFFFF", 255, 255, 255, 0.84),
            pad_touch_halo: rgba_u8("#3B6CF6", 59, 108, 246, 0.24),
            pad_drag_lock_outline: rgba_u8("#3B6CF6", 59, 108, 246, 0.72),
            commit_primary_bg: rgba_u8("#141418", 20, 20, 24, 1.0),
            commit_primary_ink: rgba_u8("#FFFFFF", 255, 255, 255, 1.0),
        },
        typography: MeniscusTypographyTokens {
            title_pt: 13.0,
            body_pt: 13.0,
            meta_pt: 11.5,
            mono_pt: 11.5,
            count_pt: 11.0,
            field_pt: 19.0,
            default_terminal_pt: 12.5,
            key_alpha_portrait_pt: 18.0,
            key_alpha_clamshell_pt: 15.5,
            key_num_primary_portrait_pt: 15.5,
            key_num_primary_clamshell_pt: 14.0,
            key_num_sub_portrait_pt: 10.0,
            key_num_sub_clamshell_pt: 9.5,
            key_word_portrait_pt: 11.5,
            key_word_clamshell_pt: 10.5,
            key_flick_pt: 9.0,
            shortcut_chip_pt: 13.0,
            dictation_live_pt: 14.0,
            hud_clock_pt: 12.0,
            hud_pill_pt: 12.0,
            mono_font_stack: "\"Reflex Mono\", \"Geist Mono\", \"JetBrains Mono\", \"SF Mono\", ui-monospace, monospace".to_string(),
        },
        surfaces: MeniscusSurfaceTokens {
            veil_opacity: 0.40,
            hairline_opacity: 0.10,
            pill_opacity: 0.10,
            pill_selected_opacity: 0.20,
            press_scale: 0.97,
            surface_enter_scale: 0.96,
            surface_enter_offset_y_pt: 6.0,
            surface_enter_blur_pt: 4.0,
            bead_size_pt: 8.0,
            keycap_size_pt: 18.0,
            keycap_corner_radius_pt: 5.0,
            radius_deck_top_portrait_pt: 26.0,
            radius_deck_top_clamshell_pt: 22.0,
            radius_keywell_portrait_pt: 15.0,
            radius_keywell_clamshell_pt: 14.0,
            radius_keycap_portrait_pt: 8.0,
            radius_keycap_clamshell_pt: 7.5,
            radius_keycap_fn_pt: 6.0,
            gap_key_portrait_h_pt: 4.5,
            gap_key_portrait_v_pt: 5.5,
            gap_key_clamshell_h_pt: 4.0,
            gap_key_clamshell_v_pt: 4.5,
            gap_capsules_phone_pt: 8.0,
            gap_capsules_tablet_pt: 10.0,
            height_hotbar_compact_pt: 44.0,
            height_hotbar_tablet_pt: 48.0,
            height_accessory_bar_pt: 44.0,
            gutter_hinge_crease_pt: 14.0,
        },
        built_in_themes: built_in_terminal_themes(),
    }
}

pub fn built_in_terminal_themes() -> Vec<MeniscusThemePalette> {
    let pal = |xs: &[&str]| xs.iter().map(|s| (*s).to_string()).collect();
    vec![
        MeniscusThemePalette {
            name: "TokyoNight".to_string(),
            is_dark: true,
            background: "#1a1b26".to_string(),
            foreground: "#c0caf5".to_string(),
            cursor: "#c0caf5".to_string(),
            selection: "#33467c".to_string(),
            ansi_palette: pal(&[
                "#15161e", "#f7768e", "#9ece6a", "#e0af68", "#7aa2f7", "#bb9af7", "#7dcfff",
                "#a9b1d6", "#414868", "#f7768e", "#9ece6a", "#e0af68", "#7aa2f7", "#bb9af7",
                "#7dcfff", "#c0caf5",
            ]),
        },
        MeniscusThemePalette {
            name: "TokyoNight Storm".to_string(),
            is_dark: true,
            background: "#24283b".to_string(),
            foreground: "#c0caf5".to_string(),
            cursor: "#c0caf5".to_string(),
            selection: "#364a82".to_string(),
            ansi_palette: pal(&[
                "#1d202f", "#f7768e", "#9ece6a", "#e0af68", "#7aa2f7", "#bb9af7", "#7dcfff",
                "#a9b1d6", "#414868", "#f7768e", "#9ece6a", "#e0af68", "#7aa2f7", "#bb9af7",
                "#7dcfff", "#c0caf5",
            ]),
        },
        MeniscusThemePalette {
            name: "TokyoNight Moon".to_string(),
            is_dark: true,
            background: "#222436".to_string(),
            foreground: "#c8d3f5".to_string(),
            cursor: "#c8d3f5".to_string(),
            selection: "#2d3f76".to_string(),
            ansi_palette: pal(&[
                "#1b1d2b", "#ff757f", "#c3e88d", "#ffc777", "#82aaff", "#c099ff", "#86e1fc",
                "#828bb8", "#444a73", "#ff757f", "#c3e88d", "#ffc777", "#82aaff", "#c099ff",
                "#86e1fc", "#c8d3f5",
            ]),
        },
        MeniscusThemePalette {
            name: "TokyoNight Day".to_string(),
            is_dark: false,
            background: "#e1e2e7".to_string(),
            foreground: "#3760bf".to_string(),
            cursor: "#3760bf".to_string(),
            selection: "#99a7df".to_string(),
            ansi_palette: pal(&[
                "#e9e9ed", "#f52a65", "#587539", "#8c6c3e", "#2e7de9", "#9854f1", "#007197",
                "#6172b0", "#a1a6c5", "#f52a65", "#587539", "#8c6c3e", "#2e7de9", "#9854f1",
                "#007197", "#3760bf",
            ]),
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meniscus_nimvo_tokens_match_ux_spec() {
        let tokens = meniscus_tokens();
        assert_eq!(tokens.motion.enter_ms, 240);
        assert_eq!(tokens.motion.exit_ms, 160);
        assert_eq!(tokens.motion.drag_lock_hold_ms, 350);
        assert_eq!(tokens.motion.posture_resize_debounce_ms, 250);
        assert_eq!(tokens.surfaces.gutter_hinge_crease_pt, 14.0);
        assert_eq!(tokens.tones_dark.mic_live.hex, "#FF8A2B");
        assert_eq!(tokens.materials_dark.key_pressed_glow.hex, "#3B82F6");
        assert_eq!(tokens.built_in_themes.len(), 4);
        for theme in &tokens.built_in_themes {
            assert_eq!(theme.ansi_palette.len(), 16);
        }
    }
}
