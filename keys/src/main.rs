use anyhow::{bail, ensure, Context, Result};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    env, fs,
    io::{Read, Write},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use wait_timeout::ChildExt;
mod lease;
mod profile;
use profile::*;
mod amp;
mod common;
mod keychain;
mod store;
use common::*;
mod ops;
mod usage;
mod watch;
const USAGE:&str="usage: reflex-keys seed SPEC | require-holder SPEC | tick | watch [--quiet] | hold SPEC --on MACHINE [--force] | status [--json] | usage [--json] [SPEC...] | receive | export SPEC | meta | release SPEC --to ID | takeover SPEC";
fn cli(cmd: &str, argv: &[String]) -> Result<u8> {
    match cmd {
        "--version" | "version" => {
            println!("{}", env!("CARGO_PKG_VERSION"));
            return Ok(0);
        }
        "" | "-h" | "--help" | "help" => {
            println!("{USAGE}");
            return Ok(0);
        }
        _ => {}
    }
    ensure!(home().is_absolute(), "HOME is required");
    let me = machine_id()?;
    let mut lines = vec![];
    let mut args: Vec<_> = argv.iter().map(String::as_str).collect();
    let mut flag = |name: &str| -> Option<&str> {
        let i = args.iter().position(|&a| a == name)?;
        args.remove(i);
        (i < args.len()).then(|| args.remove(i))
    };
    let on = flag("--on");
    let to = flag("--to");
    let has = |key: &str| argv.iter().any(|a| a == key);
    args.retain(|a| !matches!(*a, "--force" | "--quiet" | "--json"));
    match (cmd, args.as_slice()) {
        ("id", []) => println!("{me}"),
        ("meta" | "whoami", []) => println!("{}", ops::meta(&me)?),
        ("status", []) => {
            let xs = ops::status(&me)?;
            if has("--json") {
                println!("{}", json!(xs))
            } else {
                ops::show_status(&xs)
            }
        }
        ("require-holder", [key]) => {
            let p = Profile::parse(key)?;
            ensure!(
                p.load()?.lease.holder == me,
                "This Mac doesn't refresh {key}. Check Settings → Profiles for its owner."
            )
        }
        ("export", [key]) => println!("{}", ops::export(&Profile::parse(key)?, &me)?),
        ("receive", []) => {
            let v: V = serde_json::from_reader(std::io::stdin().take(16 << 20))
                .context("receive: stdin is not JSON")?;
            println!("{}", ops::receive(&v, &me)?)
        }
        ("adopt-amp", [key, email]) => Profile::parse(key)?.adopt_amp(email)?,
        ("seed" | "takeover", [key]) => {
            ops::seed(&Profile::parse(key)?, &me, cmd == "takeover", &mut lines)?
        }
        ("hold", [key]) if on.is_some() => ops::hold(
            &Profile::parse(key)?,
            &me,
            on.unwrap(),
            has("--force"),
            &mut lines,
        )?,
        ("release", [key]) if to.is_some() => {
            ops::release(&Profile::parse(key)?, &me, to.unwrap(), &mut lines)?
        }
        ("usage", _) => usage::usage(&args, has("--json"))?,
        ("watch", []) => watch::watch(&me, has("--quiet"))?,
        ("tick", []) => ops::tick(&me, false, &mut lines)?,
        _ => {
            eprintln!("{USAGE}");
            return Ok(2);
        }
    }
    if matches!(cmd, "release" | "takeover") {
        println!(
            "{}",
            json!({"lines":lines.iter().map(|l|redact(l)).collect::<Vec<_>>()})
        )
    } else if !has("--quiet") {
        for line in lines {
            eprintln!("{}", redact(&line))
        }
    }
    Ok(0)
}
fn main() -> std::process::ExitCode {
    let argv: Vec<_> = env::args().skip(1).collect();
    let cmd = argv.first().map(String::as_str).unwrap_or("");
    match cli(cmd, argv.get(1..).unwrap_or_default()) {
        Ok(code) => code.into(),
        Err(e) => {
            let error = redact(&e.to_string());
            if matches!(cmd, "receive" | "export" | "meta" | "release" | "takeover") {
                println!("{}", json!({"error":error}))
            }
            eprintln!("reflex-keys: {error}");
            1.into()
        }
    }
}

#[cfg(test)]
mod protocol;

#[cfg(test)]
mod tests;
