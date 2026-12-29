// Lanes retain work until it is explicitly fetched, pushed, or discarded.
// Git and the provider CLI run where their data lives. Interpret their output
// here so branch names and user paths never become shell program text.
use super::*;
use sha2::{Digest, Sha256};
const USAGE:&str="lane new NAME [--provider gcp|instabox] [--desktop] [--repo DIR] [--branch B] [--base REF] [--from M] [--size VxG] | ls | fetch NAME [--into M] | rm NAME [--force]";
struct Lane {
    name: String,
    id: String,
    state: String,
    gcp_meta: Option<machine::gcp::GcpMeta>,
}
fn lane_provider(explicit: Option<&str>) -> Result<Provider> {
    if let Some(p) = explicit {
        return match Provider::parse(p) {
            Some(Provider::Gcp) => Ok(Provider::Gcp),
            Some(Provider::Instabox) => Ok(Provider::Instabox),
            _ => bail!("lane --provider supports gcp or instabox"),
        };
    }
    if let Ok(p) = env::var("REFLEX_PROVIDER") {
        match p.trim() {
            "gcp" => return Ok(Provider::Gcp),
            "instabox" => return Ok(Provider::Instabox),
            _ => {}
        }
    }
    if machine::provider_ready(Provider::Gcp) {
        return Ok(Provider::Gcp);
    }
    if machine::provider_ready(Provider::Instabox) {
        return Ok(Provider::Instabox);
    }
    bail!("no lane provider available (configure gcloud for gcp, or log in to instabox)")
}
fn list() -> Result<Vec<Lane>> {
    let mut out = vec![];
    if machine::provider_ready(Provider::Gcp) {
        if let Ok(rows) = machine::gcp::list_lanes() {
            for (name, id, state, meta) in rows {
                out.push(Lane {
                    name,
                    id,
                    state,
                    gcp_meta: Some(meta),
                });
            }
        }
    }
    if machine::provider_ready(Provider::Instabox) {
        if let Ok(payload) =
            output(Command::new("instabox").args(["ls", "--meta", "reflex=lane", "--json"]))
        {
            if let Ok(v) = serde_json::from_str::<Value>(&payload) {
                if let Some(rows) = v
                    .as_array()
                    .or_else(|| v["sandboxes"].as_array())
                    .or_else(|| v["machines"].as_array())
                {
                    for v in rows {
                        out.push(Lane {
                            name: v["metadata"]["lane"]
                                .as_str()
                                .unwrap_or_else(|| text(v, "name"))
                                .into(),
                            id: text(v, "id").into(),
                            state: text(v, "state").into(),
                            gcp_meta: None,
                        });
                    }
                }
            }
        }
    }
    Ok(out)
}
fn validate(name: &str) -> Result<()> {
    ensure!(
        !name.is_empty()
            && !name.starts_with('-')
            && name
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'),
        "a lane's name is a-z, 0-9 and - (not \"{name}\")"
    );
    ensure!(name.len() <= 26, "a lane's name is at most 26 characters");
    Ok(())
}
fn ask(a: &[String]) -> Result<()> {
    let mut args = a.to_vec();
    let mut repo = false;
    for i in 0..args.len() {
        ensure!(
            args[i] != "--force",
            "lane rm --force only from a Mac: it can lose work"
        );
        if args[i] == "--repo" {
            let path = fs::canonicalize(arg(&args, i + 1, "--repo needs a folder")?)?;
            ensure!(path.is_dir(), "no folder {}", path.display());
            args[i + 1] = txt(&path)?.to_owned();
            repo = true;
        }
    }
    if a[0] == "new" && !repo {
        args.push("--repo".into());
        args.push(
            output(Command::new("git").args(["rev-parse", "--show-toplevel"]))
                .unwrap_or(txt(&env::current_dir()?)?.into()),
        );
    }
    ask_home("lane", 1800, &[], &args)
}
fn settings(k: &str, default: &str) -> String {
    env::var(k)
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| default.to_owned())
}
fn fork(opts: &Options, source: &str, m: &str, id: &str, name: &str, idle: &str) -> Result<()> {
    let size = machine::size_flags(opts.size)?;
    eprintln!("Forking {source} ({id}) as {m}...");
    let attempt = |suspend: bool| -> Result<std::process::Output> {
        let mut c = Command::new("instabox");
        c.args(["fork", id, "--name", m, "--json"]);
        if suspend {
            c.args(["--auto-suspend", idle]);
        }
        Ok(c.args([
            "--meta",
            "reflex=lane",
            "--meta",
            &format!("lane={name}"),
            "--meta",
            &format!("from={source}"),
        ])
        .args(&size)
        .output()?)
    };
    let mut result = attempt(true)?;
    if !result.status.success()
        && [&result.stderr, &result.stdout]
            .iter()
            .any(|b| String::from_utf8_lossy(b).contains("spec_not_allowed"))
    {
        result = attempt(false)?
    }
    let data: Value = serde_json::from_slice(&result.stdout).unwrap_or_default();
    ensure!(
        result.status.success(),
        "instabox fork failed: {}",
        text(&data, "message")
    );
    let child = text(&data, "id");
    ensure!(
        child.starts_with("m_")
            && child != id
            && child.len() > 2
            && child[2..].bytes().all(|b| b.is_ascii_alphanumeric()),
        "instabox fork gave no new box id"
    );
    // Only ever scrub the newly allocated fork. If it cannot be cleared, do
    // not start herdr-core against the source machine's saved terminals.
    let scrub = r#"systemctl --user stop 'hc-serve-*.service' >/dev/null 2>&1 || :
rm -rf "$HOME/.local/state/herdr-core" "$HOME/.reflex/held" "$HOME/.reflex/bus" "$HOME/.reflex/id" "$HOME/.reflex/until" "$HOME/.reflex/lane" "$HOME/.reflex/lane-fetched" "$HOME/.reflex/lane-start""#;
    ensure!(
        quiet(Command::new("instabox").args([
            "exec",
            child,
            "--timeout",
            "120",
            "--",
            "sh",
            "-c",
            scrub
        ])),
        "couldn't clear {source}'s own state on the new fork {child}"
    );
    machine::join(
        m,
        child,
        &format!("instabox ssh {child} --"),
        &format!("fork:{source}"),
        600,
        false,
    )
}
#[derive(Default)]
struct Options<'a> {
    provider: Option<&'a str>,
    repo: &'a str,
    branch: &'a str,
    base: &'a str,
    source: &'a str,
    size: &'a str,
    desktop: bool,
}
fn options(a: &[String]) -> Result<Options<'_>> {
    let mut opts = Options {
        source: ".",
        base: "HEAD",
        ..Default::default()
    };
    let mut i = 0;
    while i < a.len() {
        let k = a[i].as_str();
        i += 1;
        if k == "--desktop" {
            opts.desktop = true;
            continue;
        }
        let value = arg(a, i, USAGE)?;
        i += 1;
        match k {
            "--provider" => opts.provider = Some(value),
            "--repo" => opts.repo = value,
            "--branch" => opts.branch = value,
            "--base" => opts.base = value,
            "--from" => opts.source = value,
            "--size" => opts.size = value,
            _ => bail!("lane new: unknown {k}"),
        }
    }
    Ok(opts)
}
fn new(name: &str, a: &[String]) -> Result<()> {
    let opts = options(a)?;
    let m = format!("lane-{name}");
    let src = Source::new(opts.source)?;
    let from = &src.machine;
    let idle = settings("REFLEX_LANE_IDLE", "10m");
    let max = settings("REFLEX_LANE_MAX", "10").parse::<usize>()?;
    let lanes = list()?;
    ensure!(!lanes.iter().any(|l|l.name==name),"there's a lane {name} already (reflex lane ls; a paused one comes back with reflex machine resume {m})");
    let live = lanes
        .iter()
        .filter(|l| !matches!(l.state.as_str(), "paused" | "stopped" | "suspended"))
        .count();
    ensure!(
        live < max,
        "{live} lanes are up already (at most {max}: REFLEX_LANE_MAX); pause or remove one first"
    );
    let mut repo = src.expand(opts.repo, false);
    if from == "." {
        if repo.is_empty() {
            repo = ".".into()
        }
        repo =
            txt(&fs::canonicalize(&repo).with_context(|| format!("no folder {repo}"))?)?.to_owned();
    } else {
        ensure!(
            !repo.is_empty(),
            "lane new --from {from}: name the repository there (--repo DIR)"
        )
    }
    let info = src.shell(&format!(
        r#"set -e
cd {}
c=$(git rev-parse --path-format=absolute --git-common-dir)
g=$(git rev-parse --path-format=absolute --git-dir)
(cd "$c/.." && pwd -P)
git rev-parse --verify --end-of-options {}
if [ "$g" != "$c" ]; then git rev-parse --show-toplevel; git branch --show-current; fi"#,
        q(&repo),
        q(&format!("{}^{{commit}}", opts.base))
    ))?;
    let mut lines = info.lines();
    let top = lines.next().context("missing git repository")?;
    let base = lines
        .next()
        .filter(|x| x.len() >= 40 && x.bytes().all(|b| b.is_ascii_hexdigit()))
        .context("no base commit")?;
    let worktree = if opts.branch.is_empty() {
        lines.next().unwrap_or_default()
    } else {
        ""
    };
    let default_branch = format!("lane/{name}");
    let branch = if !worktree.is_empty() {
        lines
            .next()
            .context("detached worktree: specify --branch")?
    } else if opts.branch.is_empty() {
        &default_branch
    } else {
        opts.branch
    };
    ensure!(
        !branch.starts_with('-')
            && quiet(Command::new("git").args(["check-ref-format", "--branch", branch])),
        "invalid git branch"
    );
    let target_provider = lane_provider(opts.provider)?;
    let mut source_box = if opts.desktop || from == "." || target_provider != Provider::Instabox {
        None
    } else {
        machine::sandbox_info(from)
            .ok()
            .filter(|(p, id)| p == "instabox" && !id.is_empty())
            .map(|(_, id)| id)
    };
    if source_box.is_some() && machine::clean_identity(from).is_err() {
        eprintln!(
            "Using a clean sandbox and sync to avoid cloning credentials or machine identity"
        );
        source_box = None;
    }
    let (there, existing) = if let Some(id) = source_box {
        fork(&opts, from, &m, &id, name, &idle)?;
        (top.to_owned(), worktree.to_owned())
    } else {
        let mut create = cli(&["machine", "new", "--provider", target_provider.as_str()]);
        if !opts.desktop
            && fs::read(template_file_for(target_provider.as_str()))
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .is_some_and(|v| !text(&v, "snapshot").is_empty())
        {
            create.arg("--template");
        }
        if !opts.size.is_empty() {
            create.args(["--type", opts.size]);
        }
        run_cmd(
            create
                .args([
                    "--name",
                    &m,
                    "--idle",
                    &idle,
                    "--ttl",
                    "600",
                    "--meta",
                    "reflex=lane",
                    "--meta",
                    &format!("lane={name}"),
                    "--meta",
                    &format!("from={from}"),
                ])
                .stdout(Stdio::null()),
        )?;
        let dest = sync(&m, &src, top, &[], false)?;
        let wt = if worktree.is_empty() {
            String::new()
        } else {
            sync(&m, &src, worktree, &[], false)?
        };
        (dest, wt)
    };
    let wt = if existing.is_empty() {
        let wt = format!("{there}-{name}");
        let cmd = format!(
            "cd {} && if git show-ref --verify -q {}; then git worktree add -f {path} {br}; else git worktree add -b {br} {path} {}; fi",
            q(&there),
            q(&format!("refs/heads/{branch}")),
            q(base),
            path = q(&wt),
            br = q(branch),
        );
        rsh(&m, &cmd).with_context(|| {
            format!("making the worktree on {m} failed ({m} is up: reflex lane rm {name} --force)")
        })?;
        wt
    } else {
        existing
    };
    let record = json!({"name":name,"from":from,"repo":top,"worktree":worktree,"branch":branch,"base":base,"there":wt,"repo_there":there});
    input(
        &m,
        r#"mkdir -p "$HOME/.reflex" && cat > "$HOME/.reflex/lane""#,
        format!("{record}\n").as_bytes(),
    )?;
    let state = state(&m, &there)?;
    input(&m, r#"cat > "$HOME/.reflex/lane-start""#, state.as_bytes())?;
    if opts.desktop {
        eprintln!("Preparing the desktop on {m}...");
        send_tool(&m, "reflex-helper", ".local/bin/reflex-helper")?;
        rsh(&m, r#""$HOME/.local/bin/reflex-helper" cua _provision"#)
            .context("desktop driver setup failed")?;
        rsh(&m,r#"set -e
export PATH="$HOME/.cargo/bin:$HOME/.local/bin:$PATH"
if ! command -v voxl >/dev/null; then
 sudo -n apt-get -qq update
 sudo -n env DEBIAN_FRONTEND=noninteractive apt-get -qq install -y libx264-dev libopus-dev libyuv-dev libx11-dev libxfixes-dev libxdamage-dev libxrandr-dev libxtst-dev libxi-dev libxext-dev libpulse-dev libclang-dev clang esbuild pkg-config
 cargo install --locked voxl-server
fi"#).context("desktop streaming setup failed")?;
        eprintln!("Use reflex cua --on {m} request and review it in Desktops.");
    }
    println!("{m}\n{wt}");
    Ok(())
}
fn record(m: &str) -> Result<Value> {
    if !connected(m) {
        eprintln!("Resuming {m}...");
        run_cmd(cli(&["machine", "resume", m]).stdout(Stdio::null()))?
    }
    let s = rsh(m, r#"cat "$HOME/.reflex/lane""#)
        .with_context(|| format!("{m} isn't a lane (no ~/.reflex/lane there)"))?;
    let v: Value = serde_json::from_str(&s)?;
    ensure!(
        text(&v, "repo_there").starts_with('/'),
        "invalid lane record"
    );
    Ok(v)
}
fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))[..16].to_owned()
}
fn state(m: &str, repo: &str) -> Result<String> {
    let info = rsh(
        m,
        &format!(
            r#"cd {} && git for-each-ref --format='branch %(refname:short) %(objectname)' refs/heads && git worktree list --porcelain"#,
            q(repo)
        ),
    )?;
    let mut lines = String::new();
    for line in info.lines() {
        if line.starts_with("branch ") && line.split_whitespace().count() == 3 {
            lines.push_str(line);
            lines.push('\n');
        }
        if let Some(path) = line.strip_prefix("worktree ") {
            let out = rsh_raw(
                m,
                &format!(
                    "if [ -d {0} ]; then git -C {0} status --porcelain; fi",
                    q(path)
                ),
            )
            .output()?;
            ensure!(out.status.success(), "couldn't check {path}");
            lines.push_str(&format!("dirty {} {path}\n", digest(&out.stdout)));
        }
    }
    Ok(lines)
}
struct Branch {
    name: String,
    tip: String,
    fetched: bool,
    pushed: bool,
}
struct Changes {
    branches: Vec<Branch>,
    dirty: Vec<String>,
    base: Vec<String>,
}
fn changes(m: &str, repo: &str) -> Result<Changes> {
    let start = rsh(m, r#"cat "$HOME/.reflex/lane-start""#)?;
    let fetched = rsh(
        m,
        r#"f="$HOME/.reflex/lane-fetched"; if [ -f "$f" ]; then cat "$f"; fi"#,
    )?;
    let current = state(m, repo)?;
    let mut c = Changes {
        branches: vec![],
        dirty: vec![],
        base: vec![],
    };
    for l in start.lines().filter(|l| l.starts_with("branch ")) {
        let tip = l.split_whitespace().nth(2).context("invalid lane start")?;
        ensure!(
            tip.len() >= 40 && tip.bytes().all(|b| b.is_ascii_hexdigit()),
            "invalid base commit"
        );
        c.base.push(tip.to_owned());
    }
    for l in current.lines() {
        if start.lines().any(|s| s == l) {
            continue;
        }
        if let Some(dirty) = l.strip_prefix("dirty ") {
            let (hash, path) = dirty.split_once(' ').context("invalid git status")?;
            if hash != digest(b"") {
                c.dirty.push(path.into())
            }
        } else if let Some(b) = l.strip_prefix("branch ") {
            let (name, tip) = b.split_once(' ').context("invalid git ref")?;
            let done = fetched.lines().any(|s| s == b);
            let pushed = !done
                && !rsh(
                    m,
                    &format!(
                        "git -C {} for-each-ref --count=1 --contains {} refs/remotes",
                        q(repo),
                        q(tip)
                    ),
                )?
                .is_empty();
            c.branches.push(Branch {
                name: name.into(),
                tip: tip.into(),
                fetched: done,
                pushed,
            });
        }
    }
    Ok(c)
}
fn fetch(name: &str, a: &[String]) -> Result<()> {
    let m = format!("lane-{name}");
    let record = record(&m)?;
    let from = text(&record, "from");
    let into = match a {
        [] => from,
        [k, v] if k == "--into" => v.as_str(),
        _ => bail!(USAGE),
    };
    let repo = text(&record, "repo");
    ensure!(
        repo.starts_with('/') && !into.is_empty(),
        "invalid lane destination"
    );
    let repo = if into == from {
        repo.to_owned()
    } else {
        Source::new(from)?.dest(into, repo)?
    };
    let there = text(&record, "repo_there");
    let c = changes(&m, there)?;
    for path in &c.dirty {
        eprintln!("  uncommitted (not fetched): {path}")
    }
    let branches = c.branches.iter().filter(|b| !b.fetched).collect::<Vec<_>>();
    if branches.is_empty() {
        println!("lane {name} has nothing new to fetch");
        return Ok(());
    }
    let refs = branches
        .iter()
        .map(|b| q(&format!("refs/heads/{}", b.name)))
        .collect::<Vec<_>>()
        .join(" ");
    let exclusions = if c.base.is_empty() {
        String::new()
    } else {
        format!("--not {}", c.base.join(" "))
    };
    let file = NamedTempFile::new()?;
    pull(
        &m,
        &format!(
            r#"set -e; cd {}; b=$(mktemp); trap 'rm -f "$b"' EXIT
git bundle create "$b" {refs} {exclusions} >/dev/null && cat "$b""#,
            q(there)
        ),
        file.path(),
    )?;
    ensure!(
        file.as_file().metadata()?.len() > 0,
        "bundling {m}'s branches failed"
    );
    let stage = if into == "." {
        None
    } else {
        let stage = Stage::new(into, false)?;
        write_remote(into, file.path(), &stage.path)?;
        Some(stage)
    };
    let bundle = stage
        .as_ref()
        .map(|s| s.path.as_str())
        .unwrap_or(txt(file.path())?);
    let mut receipt = String::new();
    for b in branches {
        let out = rsh(
            into,
            &format!(
                r#"cd {} || exit 1
br={}
if ! git worktree list --porcelain | grep -qxF "branch refs/heads/$br" && git fetch -q {bundle} "refs/heads/$br:refs/heads/$br" 2>/dev/null; then printf '%s' "$br"
elif git fetch -q {bundle} "+refs/heads/$br:refs/remotes/lane-{name}/$br"; then printf '%s' "lane-{name}/$br"
else printf '%s' -; fi"#,
                q(&repo),
                q(&b.name),
                bundle = q(bundle)
            ),
        )?;
        if out == "-" {
            println!("{}: fetching it failed", b.name);
            continue;
        }
        receipt.push_str(&format!("{} {}\n", b.name, b.tip));
        let suffix = if into == "." {
            String::new()
        } else {
            format!(" on {into}")
        };
        println!("{} from lane {name} is {out} in {repo}{suffix}", b.name)
    }
    input(
        &m,
        r#"cat >> "$HOME/.reflex/lane-fetched""#,
        receipt.as_bytes(),
    )
}
fn remove(name: &str, a: &[String]) -> Result<()> {
    let force = match a {
        [] => false,
        [flag] if flag == "--force" => true,
        _ => bail!(USAGE),
    };
    let m = format!("lane-{name}");
    let owned = dir().join("machines").join(&m).is_file();
    let lane = list()?.into_iter().find(|l| l.name == name);
    ensure!(owned || lane.is_some(), "no lane {name} (reflex lane ls)");
    if !force {
        let record = record(&m)?;
        let c = changes(&m, text(&record, "repo_there"))?;
        let mut left = c
            .dirty
            .iter()
            .map(|d| format!("uncommitted changes in {d}"))
            .collect::<Vec<_>>();
        for b in c.branches {
            if !b.fetched && !b.pushed {
                left.push(format!("{} not fetched or pushed", b.name))
            }
        }
        ensure!(
            left.is_empty(),
            "lane {name} still has work ({}): reflex lane fetch {name}, or reflex lane rm {name} --force",
            left[..left.len().min(3)].join("; ")
        );
    }
    if owned {
        return machine::remove(&m);
    }
    let found = lane.context("missing lane")?;
    let id = found.id;
    ensure!(
        id.starts_with("gcp_") || id.starts_with("m_"),
        "invalid lane id"
    );
    quiet(Command::new("hc").args(["machine", "rm", &m]));
    if let Some(meta) = found.gcp_meta.as_ref() {
        machine::delete_gcp_sandbox(&id, meta)?;
    } else {
        machine::delete_sandbox(&id)?;
    }
    println!("removed {m} ({id})");
    Ok(())
}
pub(super) fn run(a: &[String]) -> Result<()> {
    let sub = arg(a, 0, USAGE)?;
    ensure!(matches!(sub, "ls" | "new" | "fetch" | "rm"), USAGE);
    if !machine::provider_ready(Provider::Gcp) && !machine::provider_ready(Provider::Instabox) {
        return ask(a);
    }
    if sub == "ls" {
        for l in list()? {
            println!("{}\tlane-{}\t{}", l.name, l.name, l.state)
        }
        return Ok(());
    }
    let name = arg(a, 1, USAGE)?;
    validate(name)?;
    match sub {
        "new" => new(name, &a[2..]),
        "fetch" => fetch(name, &a[2..]),
        _ => remove(name, &a[2..]),
    }
}
