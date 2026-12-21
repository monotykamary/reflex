mod amp;
#[allow(dead_code)]
#[path = "../../daemon/native/src/capabilities.rs"]
mod capabilities;
#[path = "../../daemon/native/src/identity.rs"]
mod identity;
mod cli;
mod feed;
mod gate;
mod remote;
mod scan;
mod sessions;

fn main() -> anyhow::Result<()> {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    // Installations link the public command to the same native executable.
    if std::env::args_os().next().is_some_and(|s| {
        std::path::Path::new(&s)
            .file_name()
            .is_some_and(|n| n == "reflex")
    }) {
        return cli::main(&args);
    }
    match args.first().map(String::as_str) {
        Some("supervise") => cli::supervisor::serve(),
        Some("cli") => cli::main(&args[1..]),
        Some("gate" | "gate-poll" | "cua" | "stream-encode") => gate::run(),
        Some("feed-sync") => feed::sync(),
        Some("feed" | "post") => feed::run(&args),
        Some("amp") => amp::run(&args[1..]),
        Some("index-version") => {
            println!("1");
            Ok(())
        }
        Some("sessions") => sessions::run(),
        Some("remote") => remote::run(),
        Some("scan") => scan::run(&args[1..]),
        _ => anyhow::bail!("expected gate, gate-poll, cua, feed, post, scan, remote or sessions"),
    }
}
