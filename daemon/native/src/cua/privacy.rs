//! Local Privacy Shield & Secret Redactor for CUA frames and accessibility text.
//! Mirrors Benson's defense-in-depth redaction: excludes password managers,
//! security prompts, custom hidden apps, and banking/vault browser tabs, and
//! masks secrets/tokens/Luhn card numbers before any text leaves the machine.

use regex::Regex;
use std::sync::LazyLock;

const BUILTIN_SENSITIVE_APPS: &[&str] = &[
    "1password",
    "com.1password",
    "com.agilebits",
    "bitwarden",
    "com.bitwarden",
    "keepass",
    "keepassxc",
    "org.keepassxc",
    "passwords",
    "com.apple.passwords",
    "keychain access",
    "com.apple.keychainaccess",
    "dashlane",
    "lastpass",
    "enpass",
    "proton pass",
    "authy",
    "ente auth",
    "ledger live",
    "trezor suite",
    "phantom",
    "metamask",
];

const SYSTEM_SECURITY_BUNDLES: &[&str] = &[
    "com.apple.securityagent",
    "com.apple.localauthentication.uiclient",
    "com.apple.coreautha",
    "com.apple.userNotificationCenter",
    "com.apple.systempreferences",
];

const SENSITIVE_TAB_KEYWORDS: &[&str] = &[
    "1password",
    "bitwarden",
    "vault.",
    "lastpass",
    "dashlane",
    "online banking",
    "internet banking",
    "chase online",
    "chase bank",
    "chase.com",
    "checking account",
    "savings account",
    "credit card account",
    "wire transfer",
    "tax return",
    "password vault",
    "2fa recovery",
    "bank of america",
    "bankofamerica",
    "wells fargo",
    "wellsfargo",
    "citibank",
    "capital one",
    "capitalone",
    "american express",
    "americanexpress",
    "paypal.com",
    "venmo.com",
    "wise.com",
    "revolut.com",
    "mercury.com",
    "brex.com",
    "coinbase.com",
    "kraken.com",
    "binance.com",
    "stripe.com/settings",
    "dashboard.stripe.com/apikeys",
    "console.aws.amazon.com/iam",
    "accounts.google.com/signin",
    "login.microsoftonline.com",
    "recovery codes",
];

static SECRET_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:(?s:.{0,4096}?)-----END [A-Z0-9 ]*PRIVATE KEY-----|(?:[ \t]*\r?\n[A-Za-z0-9+/=]{16,})*)",
        r"|(?:postgres|postgresql|mysql|mongodb(?:\+srv)?|redis|amqp|https?)://[^:\s/@]+:[^@\s/]+@",
        r"|sk-(?:ant-|proj-|live-|test-|or-v1-)[A-Za-z0-9_\-]{16,}",
        r"|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}",
        r"|whsec_[A-Za-z0-9]{16,}",
        r"|gh[pousr]_[A-Za-z0-9]{20,}",
        r"|github_pat_[A-Za-z0-9_]{22,}",
        r"|glpat-[A-Za-z0-9_\-]{20,}",
        r"|hf_[A-Za-z0-9]{20,}",
        r"|npm_[A-Za-z0-9]{20,}",
        r"|pypi-[A-Za-z0-9_\-]{20,}",
        r"|AIza[0-9A-Za-z\-_]{25,}",
        r"|vck_[A-Za-z0-9_\-]{20,}",
        r"|AWS_SECRET_ACCESS_KEY\s*[:=]\s*'?'?[A-Za-z0-9/+=]{32,}['\x22]?",
        r"|(?:AKIA|ASIA)[0-9A-Z]{16}",
        r"|xox[baprs]-[A-Za-z0-9\-]{12,}",
        r"|gsk_[A-Za-z0-9]{20,}",
        r"|xai-[A-Za-z0-9]{20,}",
        r"|(?:Bearer|Basic)\s+[A-Za-z0-9\-_\.\+/=]{16,}",
        r"|eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}",
        r"|\b\d{3}-\d{2}-\d{4}\b",
    ))
    .unwrap()
});

static CARD_CANDIDATE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b\d(?:[ -]?\d){12,18}\b").unwrap());

fn normalize_id(raw: &str) -> String {
    let mut s = raw.trim();
    if let Some(pos) = s.rfind(['/', '\\']) {
        s = &s[pos + 1..];
    }
    let mut low = s.trim().to_ascii_lowercase();
    if let Some(stripped) = low.strip_suffix(".app") {
        low = stripped.to_string();
    }
    low
}

fn token_matches(candidate: &str, prefix: &str) -> bool {
    !candidate.is_empty()
        && !prefix.is_empty()
        && (candidate == prefix
            || candidate.starts_with(&format!("{prefix}."))
            || candidate.starts_with(&format!("{prefix}-"))
            || candidate.starts_with(&format!("{prefix} ")))
}

pub fn is_system_security_prompt(bundle_id: &str) -> bool {
    let low = normalize_id(bundle_id);
    SYSTEM_SECURITY_BUNDLES
        .iter()
        .any(|b| low == b.to_ascii_lowercase())
}

pub fn is_privacy_blocked(
    app_name: &str,
    bundle_id: &str,
    window_title: &str,
    user_excluded: &[String],
    shield_enabled: bool,
) -> bool {
    if is_system_security_prompt(bundle_id) {
        return true;
    }
    if !shield_enabled {
        return false;
    }
    let name_low = normalize_id(app_name);
    let bid_low = normalize_id(bundle_id);
    for raw in user_excluded {
        let ex = normalize_id(raw);
        if token_matches(&name_low, &ex) || token_matches(&bid_low, &ex) {
            return true;
        }
    }
    for prefix in BUILTIN_SENSITIVE_APPS {
        if token_matches(&name_low, prefix) || token_matches(&bid_low, prefix) {
            return true;
        }
    }
    let title_low = window_title.to_ascii_lowercase();
    if !title_low.is_empty()
        && SENSITIVE_TAB_KEYWORDS
            .iter()
            .any(|kw| title_low.contains(kw))
    {
        return true;
    }
    false
}

fn luhn_valid(digits: &[u8]) -> bool {
    if !(13..=19).contains(&digits.len()) {
        return false;
    }
    let mut sum = 0u32;
    let mut double = false;
    for &d in digits.iter().rev() {
        let mut v = d as u32;
        if double {
            v *= 2;
            if v > 9 {
                v -= 9;
            }
        }
        sum += v;
        double = !double;
    }
    sum % 10 == 0
}

/// Redact API keys, PEM blocks, JWTs, credentialed URLs, SSNs, and Luhn-valid
/// payment card numbers before text leaves the machine.
pub fn redact_text(input: &str) -> String {
    if input.len() < 11 {
        return input.to_string();
    }
    let step1 = SECRET_RE.replace_all(input, "[REDACTED]");
    let out = CARD_CANDIDATE_RE.replace_all(&step1, |caps: &regex::Captures<'_>| {
        let raw = caps.get(0).map(|m| m.as_str()).unwrap_or("");
        let digits: Vec<u8> = raw
            .bytes()
            .filter(|b| b.is_ascii_digit())
            .map(|b| b - b'0')
            .collect();
        if luhn_valid(&digits) {
            "[REDACTED_CARD]".to_string()
        } else {
            raw.to_string()
        }
    });
    out.into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_tokens_jwts_ssns_and_cards() {
        assert_eq!(
            redact_text("key=sk-ant-api03-abcdefghijklmnopqrstuvwx"),
            "key=[REDACTED]"
        );
        assert_eq!(
            redact_text("ghp_1234567890abcdefghij1234567890"),
            "[REDACTED]"
        );
        assert_eq!(redact_text("ssn 123-45-6789"), "ssn [REDACTED]");
        assert_eq!(
            redact_text("card 4111-1111-1111-1111 ok"),
            "card [REDACTED_CARD] ok"
        );
        assert_eq!(redact_text("order 12345678901234"), "order 12345678901234");
        // Bare BEGIN PRIVATE KEY header without END must NOT swallow subsequent lines/secrets.
        let multi = "AWS=AKIAIOSFODNN7EXAMPLE\nSSH=-----BEGIN PRIVATE KEY-----\nSSN=123-45-6789\nSAFE=hello_world";
        let mout = redact_text(multi);
        assert!(!mout.contains("AKIAIOSFODNN7EXAMPLE"));
        assert!(!mout.contains("BEGIN PRIVATE KEY"));
        assert!(!mout.contains("123-45-6789"));
        assert!(mout.contains("SAFE=hello_world"), "bare PEM header swallowed tail: {mout}");
    }

    #[test]
    fn blocks_vaults_custom_apps_and_bank_tabs() {
        assert!(is_privacy_blocked("1Password", "com.1password.1password", "", &[], true));
        assert!(is_privacy_blocked("Chrome", "com.google.Chrome", "Sign in - chase.com", &[], true));
        assert!(is_privacy_blocked("Signal", "org.whispersystems.signal-desktop", "", &["Signal".into()], true));
        assert!(!is_privacy_blocked("Xcode", "com.apple.dt.Xcode", "Reflex.xcodeproj", &[], true));
        assert!(is_privacy_blocked("SecurityAgent", "com.apple.securityagent", "", &[], false));
    }
}
