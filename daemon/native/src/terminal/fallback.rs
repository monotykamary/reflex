//! A machine with a live Core connection wins. A legacy tunnel may own
//! machines that are disconnected or absent in Core. Never retry a launch
//! on a second backend after submitting it to the first.
use super::*;

pub(super) async fn tunnels() -> Vec<String> {
    tokio::fs::read_to_string(format!("{}/machines/list", data_dir()))
        .await
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|s| simple(s))
        .map(str::to_owned)
        .collect()
}
fn socket(machine: &str) -> String {
    if machine.is_empty() {
        herdr()
    } else {
        format!("{}/machines/{machine}.sock", data_dir())
    }
}
pub(crate) async fn use_legacy(core: &str, machine: &str) -> bool {
    if env::var("REFLEX_BACKEND").as_deref() == Ok("herdr") {
        return true;
    }
    if machine.is_empty() {
        return tokio::fs::try_exists(herdr()).await.unwrap_or(false)
            && UnixStream::connect(core).await.is_err();
    }
    if !simple(machine) || !tunnels().await.iter().any(|m| m == machine) {
        return false;
    }
    !rpc(core, "machine.list", json!({}))
        .await
        .is_ok_and(|list| {
            list["machines"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|m| m["name"] == machine && m["state"] == "connected")
        })
}

pub(super) async fn agents(machine: &str) -> Result<Vec<Value>> {
    let list = old(&socket(machine), "agent.list", json!({})).await?;
    let mut out = vec![];
    for a in list["agents"].as_array().into_iter().flatten() {
        let mut pane = text(a, "pane_id").to_owned();
        if !machine.is_empty() {
            pane = format!("{machine}/{pane}")
        }
        let cwd = first(&[text(a, "foreground_cwd"), text(a, "cwd")]);
        let folder = cwd.rsplit('/').next().unwrap_or("");
        let kind = text(a, "agent");
        out.push(json!({
            "pane":pane, "name":text(a,"name"), "kind":kind,
            "status":text(a,"agent_status"),"cwd":cwd,
            "title":clean_title(kind, text(a,"terminal_title_stripped"), folder),"seq":num(&a["state_change_seq"]),
            "session":text(&a["agent_session"],"value"),"parent":"","profile":""
        }));
    }
    Ok(out)
}

pub(super) async fn start(params: &Value, args: &[&str], prompt: &str) -> Result<Value> {
    let machine = text(params, "on");
    let sock = socket(machine);
    let cwd = text(params, "cwd");
    let workspace = old(
        &sock,
        "workspace.create",
        json!({"cwd":cwd,"label":cwd.rsplit('/').next(),"focus":false}),
    )
    .await?;
    let id = text(&workspace["root_pane"], "pane_id");
    ensure!(!id.is_empty(), "workspace omitted root pane");
    let mut request = json!({"name":params["name"],"kind":params["labels"]["reflex.kind"],"pane_id":id,"timeout_ms":45000});
    if !args.is_empty() {
        request["args"] = json!(args);
    }
    old(&sock, "agent.start", request).await?;
    if !prompt.trim().is_empty() {
        for _ in 0..40 {
            let status = old(&sock, "agent.get", json!({"target":id})).await?;
            if matches!(
                text(&status["agent"], "agent_status"),
                "idle" | "done" | "finished"
            ) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        old(&sock, "agent.prompt", json!({"target":id,"text":prompt})).await?;
    }
    let pane = if machine.is_empty() {
        id.to_owned()
    } else {
        format!("{machine}/{id}")
    };
    Ok(json!({"ok":true,"pane":pane,"text":pane}))
}
