// Inspect a local, project-owned script only. No shell expansion, remote
// path resolution, pipes, device reads or inherited environment expansion.
use super::*;
use regex::Regex;
use std::sync::LazyLock;
pub(super) async fn inspect(b: &Value) -> Option<String> {
    if s(b, "pane").contains('/') || !s(b, "machine").is_empty() {
        return None;
    }
    let root = Path::new(s(b, "cwd"));
    if !root.is_absolute() {
        return None;
    }
    let command = s(b, "command");
    let mut args = command.split_whitespace().skip_while(|x| {
        x.contains('=') || matches!(*x, "env" | "time" | "nohup" | "command" | "exec")
    });
    let first = args.next()?;
    let raw = match first.rsplit('/').next()? {
        "bash" | "sh" | "zsh" | "python" | "python3" | "node" | "bun" | "ruby" | "perl" => {
            args.next()?
        }
        _ if first.starts_with("./") => first,
        _ => return None,
    };
    let file = raw.trim_matches(['\'', '"']);
    if file.starts_with('-')
        || !matches!(
            file.rsplit('.').next()?,
            "bash" | "sh" | "zsh" | "py" | "js" | "mjs" | "ts" | "rb" | "pl"
        )
    {
        return None;
    }
    let root = fs::canonicalize(root).await.ok()?;
    let path = fs::canonicalize(root.join(file)).await.ok()?;
    if !path.starts_with(root) || !path.is_file() {
        return None;
    }
    let fd = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .await
        .ok()?;
    if !fd.metadata().await.ok()?.is_file() {
        return None;
    }
    let mut body = String::new();
    fd.take(65537).read_to_string(&mut body).await.ok()?;
    (!body.contains('\0')).then_some(body)
}
pub(super) fn external(text: &str) -> bool {
    static MUTATIONS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?ix)
      \bgit(?:\s+(?:-C|-c)\s+\S+)*\s+push\b |
      \bgh\s+[^;&|\n]*\b(?:dispatches|mutation|POST|PATCH|PUT|DELETE|create|merge|edit|close|reopen|review|comment|upload|ready|rerun|cancel|workflow\s+(?:run|enable|disable))\b |
      \b(?:(?:npm|pnpm|yarn|bun)\s+publish|docker\s+push|kubectl\s+(?:apply|delete|rollout)|scp|rsync\b[^;&|\n]*\S+:\S+) |
      \bssh\s+\S+\s+[^\n|]*(?:install|restart|deploy|ditto|\brm\s) |
      \bcurl\b[^\n;&|]*\s(?:--(?:data(?:-\w+)?|upload-file|form)\b|-[dFT](?:\s|@)|(?:-X\s*|--request[ =])(?:POST|PUT|DELETE|PATCH)\b) |
      \b(?:curl|wget)\b[^;\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh)\b
    ").unwrap()
    });
    MUTATIONS.is_match(&text.replace(['\'', '"'], "").replace("\\\n", ""))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn project_only() -> Result<()> {
        let d = tempfile::tempdir()?;
        fs::write(d.path().join("task.sh"), "git push origin main").await?;
        let mut b = json!({"command":"bash task.sh","cwd":d.path()});
        assert!(external(&inspect(&b).await.unwrap()));
        assert!(!external("git status"));
        b["pane"] = json!("box/1");
        assert!(inspect(&b).await.is_none());
        Ok(())
    }
}
