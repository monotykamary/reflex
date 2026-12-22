// One machine per prompt, one transition per viewer. The remote filesystem
// serializes contenders: only the creator sees a fresh reservation. A failed
// live check or uncertain send consumes it too, so another viewer cannot retry.
use super::*;
use crate::terminal::rpc;
use gdp_wired_macros::gdp_rule;

gdp_rule! {
    pub rule RemoteAnswer {
        inputs { fresh: Bool, owned: Bool, live: Bool, eligible: Bool }
        state { consumed: Bool = false, presses: Nat = 0 }
        flags {
            press = !consumed && fresh && owned && live && eligible;
        }
        step {
            consumed = true;
            presses = if press { presses + 1 } else { presses };
        }
        law single("at most one answer across all viewers") { presses <= 1 }
        law reserved("an answer consumes the prompt") { presses > 0 => consumed }
        step_law fail_closed("unverified or losing viewers cannot act") {
            when { !fresh || !owned || !live || !eligible || consumed }
            then { after.presses == before.presses }
        }
        step_law deliver("the first eligible owner answers a live prompt") {
            when { fresh && owned && live && eligible && !consumed }
            then { after.presses == 1 && after.consumed }
        }
    }
}

// Use the same host namespace as gate-poll, independent of the viewer's
// machine alias. Never interpolate terminal text into the shell program.
const CLAIM: &str = r#"
set -eu
umask 077
test ! -S "${REFLEX_GATE_SOCKET:-${REFLEX_DATA:-$HOME/Library/Application Support/Reflex}/gate.sock}" || exit 2
dir="${REFLEX_GATE_BRIDGE:-$HOME/.reflex/gate}/answers"
mkdir -p "$dir"
mkdir "$dir/$1" 2>/dev/null || { test -d "$dir/$1" && exit 3; exit 1; }
"#;

pub(super) enum Claim {
    Won,
    Taken,
    Unavailable,
}

impl Gate {
    pub(super) async fn claim_answer(&self, pane: &str, id: &str) -> Claim {
        let Some((machine, _)) = pane.split_once('/') else {
            return Claim::Unavailable;
        };
        if !self.owns(pane) || id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Claim::Unavailable;
        }
        let reply = rpc(
            &self.core,
            "machine.exec",
            json!({
                "on":machine,"argv":["sh","-c",CLAIM,"reflex",id],"timeout":3
            }),
        )
        .await;
        match reply.ok().and_then(|v| v["code"].as_i64()) {
            Some(0) => Claim::Won,
            Some(2 | 3) => Claim::Taken,
            _ => Claim::Unavailable,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proof() {
        let mut m = RemoteAnswer::machine();
        let laws = RemoteAnswer::laws();
        let steps = RemoteAnswer::step_laws();
        let v = gdp_wired::prove_steps(&m, &laws, &steps);
        assert!(v.proven && v.checked && v.assumes.is_empty(), "{v:?}");
        m.step
            .state
            .as_mut()
            .unwrap()
            .insert("presses".into(), gdp_wired_ir::E::Const { value: 2 });
        assert!(!gdp_wired::prove_steps(&m, &laws, &steps).proven);
    }

    #[test]
    fn viewers_race_and_host_has_priority() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let socket = tmp.path().join("gate.sock");
        let claim = |id: &str| {
            std::process::Command::new("sh")
                .args(["-c", CLAIM, "reflex", id])
                .env("REFLEX_GATE_SOCKET", &socket)
                .env("REFLEX_GATE_BRIDGE", tmp.path())
                .spawn()
        };
        let mut a = claim("same")?;
        let mut b = claim("same")?;
        let mut results = [a.wait()?.code(), b.wait()?.code()];
        results.sort();
        assert_eq!(results, [Some(0), Some(3)]);
        assert_eq!(claim("same")?.wait()?.code(), Some(3));
        assert!(claim("next")?.wait()?.success());
        let _host = std::os::unix::net::UnixListener::bind(socket.as_path())?;
        assert_eq!(claim("host")?.wait()?.code(), Some(2));
        Ok(())
    }
}
