//! The remote host supplies only process and CPU samples. The caller
//! classifies agent descendants, detached work and terminal jobs.
use super::*;
use std::collections::{HashMap, HashSet};
const SAMPLE: &str = r#"test -r /proc/uptime || { echo none; exit 0; }
id -un
cat /proc/uptime
getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1
head -n 1 /proc/stat
sleep 3
head -n 1 /proc/stat
ps -eo pid=,ppid=,etimes=,user=,tty=,args="#;
fn cpu(s: &str) -> Option<(u64, u64)> {
    let v: Vec<u64> = s
        .split_whitespace()
        .skip(1)
        .take(8)
        .map(str::parse)
        .collect::<Result<_, _>>()
        .ok()?;
    Some((v.iter().sum(), v.get(3)? + v.get(4)?))
}
struct Proc<'a> {
    pid: u64,
    ppid: u64,
    age: u64,
    user: &'a str,
    tty: &'a str,
    args: &'a str,
}
fn parse(line: &str) -> Option<Proc<'_>> {
    let mut f = line.split_whitespace();
    let pid = f.next()?.parse().ok()?;
    let ppid = f.next()?.parse().ok()?;
    let age = f.next()?.parse().ok()?;
    let user = f.next()?;
    let tty = f.next()?;
    let mut args = line.trim_start();
    for _ in 0..5 {
        args = args.split_once(char::is_whitespace)?.1.trim_start()
    }
    Some(Proc {
        pid,
        ppid,
        age,
        user,
        tty,
        args,
    })
}
fn exe(args: &str) -> &str {
    args.split_whitespace()
        .next()
        .unwrap_or_default()
        .rsplit('/')
        .next()
        .unwrap_or_default()
}
fn agent(args: &str) -> bool {
    static HARNESS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(pi|pi-fabric|pi-fabric-tty(-[a-z0-9-]+)?|claude|codex|agy|antigravity|opencode|amp|grok|droid|cursor-agent|copilot|qwen|aider|goose|crush|kimi)$").unwrap()
    });
    let name = exe(args);
    HARNESS.is_match(name)
        || matches!(name, "node" | "bun")
            && args
                .split_whitespace()
                .skip(1)
                .any(|w| w.contains('/') && HARNESS.is_match(exe(w)))
}
fn processes<'a>(me: &str, up: u64, lines: impl Iterator<Item = &'a str>) -> String {
    static HELPER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new("mcp|language-server|tsserver|lsp|cua-driver|reflex-keys").unwrap()
    });
    static BASE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new("herdr-core|sshd|systemd|dbus|ibus|at-spi|pulseaudio|pipewire|wireplumber|sunshine|ascii|ssh-agent|gpg-agent|bus listen|reflex-keys|instabox").unwrap()
    });
    static SHELL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^-?(/[^ ]*/)?(ba|z|da|fi)?sh( (-[il]+|--login))*$").unwrap());
    let ps: Vec<_> = lines.filter_map(parse).collect();
    let index: HashMap<_, _> = ps.iter().map(|p| (p.pid, p)).collect();
    let mut children = HashMap::<u64, Vec<u64>>::new();
    for p in &ps {
        children.entry(p.ppid).or_default().push(p.pid);
    }
    let agents: HashSet<_> = ps.iter().filter(|p| agent(p.args)).map(|p| p.pid).collect();
    let mut holds = HashSet::new();
    let mut busy = HashSet::new();
    for &pid in &agents {
        let mut parent = pid;
        while holds.insert(parent) {
            if let Some(p) = index.get(&parent) {
                parent = p.ppid
            } else {
                break;
            }
        }
        let mut queue = vec![pid];
        let mut seen = HashSet::new();
        while let Some(x) = queue.pop() {
            if !seen.insert(x) {
                continue;
            }
            for &child in children.get(&x).into_iter().flatten() {
                if agents.contains(&child) {
                    continue;
                }
                let task = index[&child];
                if index[&pid].age.saturating_sub(task.age) >= 90 && !HELPER.is_match(task.args) {
                    busy.insert(child);
                } else {
                    queue.push(child)
                }
            }
        }
    }
    for p in &ps {
        if p.user != me {
            continue;
        }
        if p.ppid == 1 && up.saturating_sub(p.age) > 600 && !BASE.is_match(p.args) {
            busy.insert(p.pid);
        }
        if p.tty == "?"
            || holds.contains(&p.pid)
            || !index
                .get(&p.ppid)
                .is_some_and(|par| exe(par.args) == "herdr-core")
        {
            continue;
        }
        if SHELL.is_match(p.args) {
            if let Some(kids) = children.get(&p.pid) {
                busy.extend(kids)
            }
        } else {
            busy.insert(p.pid);
        }
    }
    if busy.is_empty() {
        return "none".into();
    }
    let mut out = busy.len().to_string();
    for p in ps.iter().filter(|p| busy.contains(&p.pid)).take(3) {
        out.push('\n');
        out.extend(p.args.chars().take(120));
    }
    out
}
pub(super) fn probe(name: &str) -> Result<()> {
    let data = rsh(name, SAMPLE)?;
    if data == "none" {
        println!("none");
        return Ok(());
    }
    let mut sample = data.lines();
    let me = sample.next().context("missing user")?;
    let up = sample
        .next()
        .and_then(|s| s.split('.').next())
        .context("missing uptime")?
        .parse()?;
    let n = sample
        .next()
        .context("missing core count")?
        .parse::<u64>()?;
    let (t1, i1) = sample.next().and_then(cpu).context("missing CPU sample")?;
    let (t2, i2) = sample.next().and_then(cpu).context("missing CPU sample")?;
    let total = t2.saturating_sub(t1);
    let idle = i2.saturating_sub(i1);
    if total > 0 {
        let cores =
            (total.saturating_sub(idle) as f64 / total as f64 * n as f64 * 10.0).round() / 10.0;
        if cores >= 0.75 {
            println!("1\ncpu: {cores:.1} of {n} cores busy");
            return Ok(());
        }
    }
    println!("{}", processes(me, up, sample));
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn background_work() {
        let ps="10 1 3500 alice ? herdr-core serve\n20 10 3000 alice pts/0 -zsh\n21 20 2999 alice pts/0 /usr/local/bin/agy\n22 10 3000 alice pts/1 bash --login\n23 22 2999 alice pts/1 node /usr/lib/opencode\n24 10 3000 alice pts/2 /opt/bin/amp\n25 10 3000 alice pts/3 bun /opt/grok/grok";
        assert_eq!(processes("alice", 3600, ps.lines()), "none");
        let ps=format!("{ps}\n30 21 2800 alice ? cargo build\n31 21 2800 alice ? mcp\n32 1 10 alice ? python -u task");
        assert_eq!(
            processes("alice", 3600, ps.lines()),
            "2\ncargo build\npython -u task"
        );
        let ps="10 1 3500 alice ? herdr-core serve\n20 10 3000 alice pts/0 -zsh\n21 20 50 alice pts/0 cargo test";
        assert_eq!(processes("alice", 3600, ps.lines()), "1\ncargo test");
    }
}
