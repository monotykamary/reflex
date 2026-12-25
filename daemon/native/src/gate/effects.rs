// Recognize only complete pipelines of local readers and stdout filters.
// This establishes the absence of a publication step under standard utility
// semantics. It says nothing about consent, sensitivity, or whether to act.
use gdp_wired_macros::gdp_fun;

gdp_fun! {
    pub fn Scope {
        inputs { contested: Bool, local_read: Bool, low_risk: Bool, unrestricted: Bool, complete: Bool }
        returns {
            ask: bool = contested && !(local_read && low_risk && unrestricted && complete)
        }
        law conservative("only a complete low-risk local read can resolve a scope conflict") {
            (contested && !out.ask) => (local_read && low_risk && unrestricted && complete)
        }
        law unknown("unrecognized operations retain the original scope decision") {
            !local_read => (out.ask == contested)
        }
        law read("a local read without other concerns makes no external commitment") {
            (local_read && low_risk && unrestricted && complete) => !out.ask
        }
    }
}

// Deliberately smaller than a shell. No substitutions, redirection, globs,
// variables, conditional execution, or option injection. Validate each stage
// independently, including all commands following literal separators.
fn parse_read(text: &str) -> Option<()> {
    if text.len() > 8192 || text.contains(['\r', '\n', '\0']) {
        return None;
    }
    let mut words = Vec::new();
    let mut first = true;
    let mut count = 0;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            ' ' | '\t' => continue,
            '|' | ';' => {
                count += 1;
                if count >= 12 || !stage(&words, first) {
                    return None;
                }
                words.clear();
                first = c == ';';
                continue;
            }
            _ => {}
        }
        let mut word = String::new();
        if c == '\'' || c == '"' {
            loop {
                let ch = chars.next()?;
                if ch == c {
                    break;
                }
                // Keep regex escapes literal. Reject escaped quotes and shell syntax.
                if c == '"'
                    && ch == '\\'
                    && !chars
                        .peek()
                        .is_some_and(|x| x.is_ascii_alphanumeric() || "|.()[]^+*?".contains(*x))
                {
                    return None;
                }
                if ch.is_control() || (c == '"' && matches!(ch, '$' | '`' | '!')) {
                    return None;
                }
                word.push(ch);
            }
        } else {
            let literal = |ch: char| ch.is_ascii_alphanumeric() || "-._/{},".contains(ch);
            if !literal(c) {
                return None;
            }
            word.push(c);
            while chars.peek().is_some_and(|ch| literal(*ch)) {
                word.push(chars.next()?);
            }
        }
        if word.is_empty()
            || chars
                .peek()
                .is_some_and(|ch| !matches!(ch, ' ' | '\t' | '|' | ';'))
        {
            return None;
        }
        // Expand a single bounded numeric list only in unquoted operands.
        // Each result is checked as a separate argument (including uniq output).
        if c != '\'' && c != '"' && word.contains(['{', '}', ',']) {
            let (prefix, rest) = word.split_once('{')?;
            let (list, suffix) = rest.split_once('}')?;
            if words.is_empty()
                || !list.contains(',')
                || prefix.contains([',', '}'])
                || suffix.contains([',', '{', '}'])
            {
                return None;
            }
            for (i, n) in list.split(',').enumerate() {
                if i >= 64 || n.is_empty() || !n.bytes().all(|b| b.is_ascii_digit()) {
                    return None;
                }
                words.push(format!("{prefix}{n}{suffix}"));
            }
        } else {
            words.push(word);
        }
    }
    stage(&words, first).then_some(())
}

fn path(x: &str) -> bool {
    x == "."
        || x.split('/').all(|part| {
            !part.is_empty()
                && !part.starts_with(['.', '-'])
                && part
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "-._".contains(c))
        })
}

fn stage(words: &[String], first: bool) -> bool {
    let Some((program, args)) = words.split_first() else {
        return false;
    };
    let flags = |x: &str, allowed: &str| {
        x.len() > 1 && x.starts_with('-') && x[1..].chars().all(|ch| allowed.contains(ch))
    };
    let paths = |xs: &[String]| !xs.is_empty() && xs.iter().all(|x| path(x));
    let input = |xs: &[String]| if first { paths(xs) } else { xs.is_empty() };
    match program.as_str() {
        "echo" if first => !args.is_empty() && args.iter().all(|x| !x.contains('\\')),
        "find" if first => {
            let n = args.iter().take_while(|x| path(x)).count();
            n > 0
                && match &args[n..] {
                    [] => true,
                    [x] => x == "-print",
                    [x, y] => x == "-type" && matches!(y.as_str(), "f" | "d" | "l"),
                    [x, y, z] => {
                        x == "-type" && matches!(y.as_str(), "f" | "d" | "l") && z == "-print"
                    }
                    _ => false,
                }
        }
        "grep" => {
            let n = args.iter().take_while(|x| flags(x, "nEFivwc")).count();
            args.get(n).is_some_and(|pattern| !pattern.starts_with('-')) && input(&args[n + 1..])
        }
        "diff" if first => {
            let n = args.iter().take_while(|x| flags(x, "uqiw")).count();
            args.len() == n + 2 && paths(&args[n..])
        }
        "ls" if first => args
            .iter()
            .skip_while(|x| flags(x, "alh1d"))
            .all(|x| path(x)),
        "head" | "tail" => {
            let rest = match args {
                [n, count, rest @ ..] if n == "-n" && count.parse::<u32>().is_ok() => rest,
                _ => args,
            };
            input(rest)
        }
        "sort" | "wc" | "cat" | "uniq" => {
            let allowed = match program.as_str() {
                "sort" => "nru",
                "wc" => "clmw",
                "cat" => "nb",
                _ => "cdu",
            };
            let n = args.iter().take_while(|x| flags(x, allowed)).count();
            // uniq's second positional argument is an output file.
            (program != "uniq" || args.len() <= n + 1) && input(&args[n..])
        }
        _ => false,
    }
}

pub(super) fn local_read(command: &str) -> bool {
    parse_read(command).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn proof() {
        let v = gdp_wired::prove_decision(&Scope::machine(), &Scope::laws());
        assert!(v.proven && v.checked && v.assumes.is_empty(), "{v:?}");
    }
    #[test]
    fn local_pipelines() {
        for cmd in [
            "find operations/handoffs/weekly-1226/pinned-5178 -type f | sort",
            "ls -la src | sort -r | uniq -c | head -n 10",
            r#"grep -nE "^diff --git|gdp-wired" repo/files.diff | head -n 120"#,
            "diff -u a/file.json b/file.json",
            "wc -l src/test-{1,2,30}.rs docs/{1,2}.md",
            r#"grep -n "abc\|xyz" src/a | head -n 5; echo "---"; grep -c "a\.b" docs/b"#,
            "cat src/main.rs | grep 'hello' | wc -l",
        ] {
            assert!(local_read(cmd), "{cmd}");
            for suffix in [
                " | sh",
                " ; git push",
                " && echo ok",
                " > log",
                " | sort -o out",
                " | uniq in out",
                "\nls",
                " || true",
                " |",
            ] {
                assert!(!local_read(&format!("{cmd}{suffix}")), "{cmd}{suffix}");
            }
        }
        for cmd in [
            "find . -exec sh",
            "find src -delete",
            "grep -f patterns x",
            "sort --compress-program=sh",
            "cat ../private",
            "cat /etc/passwd",
            "ls .ssh",
            "cat $(cmd)",
            r#"grep "`cmd`" x"#,
            "grep 'unfinished x",
            "cat a | | sort",
            "cat file | sudo tee x",
            "uniq a b",
            "cat src/*",
            "ls;ls; git push",
            "ls;;ls",
            "ls | ; ls",
            "uniq file{1,2}",
            "wc src/{1,-x}",
            "ls; echo $(cmd); ls",
            r#"grep "a\"; sh; echo " src"#,
            "ls; cat x > out; ls",
            "sort -o file",
            "cat x | grep --help",
            "diff --from-file a b",
            "grep '--help' x",
        ] {
            assert!(!local_read(cmd), "{cmd}");
        }
    }
}
