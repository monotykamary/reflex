use regex::Regex;
use std::sync::LazyLock;

fn protected(raw: &str) -> bool {
    static HOME: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:\.\.?|~[A-Za-z0-9._-]*|\$HOME|\$\{HOME\})(?:/+(?:\*|\.\.?(?:/+\*?)?)?)?$")
            .unwrap()
    });
    if HOME.is_match(raw) {
        return true;
    }
    if !raw.starts_with('/') {
        return false;
    }
    let mut parts = vec![];
    for p in raw.split('/') {
        match p {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(p),
        }
    }
    if parts.last() == Some(&"*") {
        parts.pop();
    }
    match parts.as_slice() {
        [] | ["System" | "etc" | "bin" | "sbin" | "dev", ..] => true,
        ["Users" | "home" | "root" | "Applications" | "Library" | "usr" | "var" | "tmp" | "opt"
        | "Volumes" | "private"] => true,
        ["Users" | "home", _]
        | ["usr", "bin" | "sbin" | "lib" | "libexec" | "share" | "include", ..] => true,
        ["var", "folders" | "tmp", _, ..] | ["private", "var", "folders" | "tmp", _, ..] => false,
        ["var", ..] | ["private", "etc" | "var", ..] | ["private", "tmp"] => true,
        _ => false,
    }
}

fn dangerous_args(args: &str, clean: bool) -> bool {
    let mut flags = String::new();
    let mut targets = vec![];
    let mut positional = false;
    let mut words = args.split_whitespace();
    while let Some(arg) = words.next() {
        if positional || !arg.starts_with('-') {
            targets.push(arg);
            continue;
        }
        match arg {
            "--" => positional = true,
            "--exclude" | "-e" => {
                words.next();
            }
            "--force" => flags.push('f'),
            "--dry-run" => flags.push('n'),
            "--recursive" => flags.push('r'),
            _ if !arg.starts_with("--") => {
                flags.push_str(arg);
                if clean && arg.ends_with('e') {
                    words.next();
                }
            }
            _ => {}
        }
    }
    let broad = targets
        .iter()
        .any(|p| protected(p.trim_end_matches([',', ']'])));
    if clean {
        flags.contains('f')
            && !flags.contains('n')
            && (flags.contains(['x', 'X'])
                || flags.contains('d') && (targets.is_empty() || broad || targets.contains(&"*")))
    } else {
        flags.contains(['r', 'R']) && broad
    }
}

// A redirection destination is not an argument to rm or git clean.
pub(super) fn destructive(text: &str) -> Option<&'static str> {
    static REDIRECT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?:\b\d+|&)?(?:>>?|<)\s*&?[^\s;|&]+").unwrap());
    static SHELL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\b(rm|git(?:\s+(?:-[Cc]\s+\S+|-\S+))*\s+clean)\s+([^;\n|&)]*)").unwrap()
    });
    static DROP: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?im)\b(?:dropdb|drop\s+(?:table|schema|database|collection)|truncate\s+table)\b|(?:^|[;"'(,]|\b(?:BEGIN|THEN|ELSE|DO|LOOP)\s+)\s*truncate\s+(?:only\s+)?[\w.\[\]"-]+\s*(?:$|[;"'),]|--|/\*|\b(?:restart|continue|identity|cascade|restrict|drop|reuse|storage|immediate|preserve|purge|on)\b)"#).unwrap()
    });
    static DELETE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\bdelete\s+from\s+([^;\n|&]+)").unwrap());
    static WHERE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\bwhere\b").unwrap());
    static ALL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\bwhere\s+(?:1\s*=\s*1|true)\b").unwrap());
    let plain = text.replace(['\'', '"', '\\', '`'], "");
    for cap in SHELL.captures_iter(&REDIRECT.replace_all(&plain, " ")) {
        let clean = &cap[1] != "rm";
        if dangerous_args(&cap[2], clean) {
            return Some(if clean {
                "destructive git clean"
            } else {
                "recursive delete of root, home, or system path"
            });
        }
    }
    if DROP.is_match(&text.replace(['\\', '`'], "")) {
        return Some("database drop or truncate");
    }
    if DELETE
        .captures_iter(&plain)
        .any(|cap| !WHERE.is_match(&cap[1]) || ALL.is_match(&cap[1]))
    {
        return Some("unfiltered SQL DELETE");
    }
    None
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn destructive_scope() {
        for text in [
            "rm -rf .",
            "rm -rf /tmp/..",
            "sh -c 'rm -rf /'",
            "rm -rf /tmp/work 2>&1 /",
            "rm -rf /Users/alice/*",
            "rm -rf /var/db/test",
            "git clean -fdx tests",
            "git -C /repo clean -fd",
            "psql -c 'TRUNCATE users'",
            "DELETE FROM notes WHERE 1=1",
        ] {
            assert!(destructive(text).is_some(), "{text}")
        }
        for text in [
            "rm -rf /tmp/test 2> /dev/null",
            "rm -rf /private/var/folders/test",
            "rm -rf ./cache",
            "git clean -fd tests",
            "git clean -nfdx",
            "DELETE FROM notes WHERE id=1",
            "do not truncate lines",
        ] {
            assert!(destructive(text).is_none(), "{text}")
        }
    }
}
