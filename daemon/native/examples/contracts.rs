//! Compile with rustc to regenerate UI bindings without building the server.
#[path = "../src/capabilities.rs"]
mod caps;
use std::fmt::Write;
use std::path::Path;

fn spelling(t: &str, swift: bool) -> String {
    if let Some(inner) = t.strip_prefix("Option<").and_then(|s| s.strip_suffix('>')) {
        return spelling(inner, swift) + if swift { "?" } else { " | null" };
    }
    if let Some(inner) = t.strip_prefix("Vec<").and_then(|s| s.strip_suffix('>')) {
        let elem = spelling(inner, swift);
        return if swift {
            format!("[{elem}]")
        } else {
            format!("Array<{elem}>")
        };
    }
    match (swift, t) {
        (false, "String") => "string",
        (false, "bool") => "boolean",
        (false, "i64" | "f64") => "number",
        (true, "bool") => "Bool",
        (true, "i64") => "Int",
        (true, "f64") => "Double",
        _ => t,
    }
    .into()
}

fn generate(models: Vec<(&'static str, Vec<Field>)>) -> (String, String) {
    let header =
        "// Generated from daemon/native/src/wire.rs by scripts/contracts.sh. Do not edit.\n";
    let mut swift = header.to_string();
    let mut ts = header.to_string();
    for (name, fields) in models {
        writeln!(swift, "\nstruct {name}: Codable, Hashable {{").unwrap();
        writeln!(ts, "\nexport interface {name} {{").unwrap();
        let mut keys = vec![];
        for (field, t, alias) in &fields {
            let field = field.trim_start_matches("r#");
            let t = t.replace(' ', "");
            let key = alias.unwrap_or(field);
            let opt = if t.starts_with("Option<") { "?" } else { "" };
            writeln!(swift, "    var {field}: {}", spelling(&t, true)).unwrap();
            writeln!(ts, "  {key}{opt}: {}", spelling(&t, false)).unwrap();
            keys.push(if field == key {
                field.to_string()
            } else {
                format!("{field} = \"{key}\"")
            });
        }
        if fields.iter().any(|f| f.2.is_some()) {
            writeln!(
                swift,
                "    enum CodingKeys: String, CodingKey {{\n        case {}\n    }}",
                keys.join(", ")
            )
            .unwrap();
        }
        swift.push_str("}\n");
        ts.push_str("}\n");
    }
    (swift, ts)
}
type Field = (&'static str, &'static str, Option<&'static str>);
macro_rules! wire {
    ($($name:ident { $($field:ident : $ty:ty $(=> $key:literal)?,)* })*) => {
        fn schema()->Vec<(&'static str,Vec<Field>)>{vec![$((stringify!($name),vec![$((stringify!($field),stringify!($ty),None$(.or(Some($key)))?)),*])),*]}
    }
}
include!("../src/wire.rs");
#[allow(dead_code)]
#[path = "../../../helpers/src/cli/timing.rs"]
mod timing;
mod supervisor {
    use super::Field;
    include!("../../../helpers/src/cli/supervisor/wire.rs");
    pub(super) fn models() -> Vec<(&'static str, Vec<Field>)> {
        schema()
    }
}
fn main() {
    let (swift, ts) = generate(schema());
    let mut bridge = generate(supervisor::models()).0.replace(
        "daemon/native/src/wire.rs",
        "helpers/src/cli/supervisor/wire.rs",
    );
    writeln!(bridge, "\nenum MachineTiming {{\n    static let boatIdle = {}\n    static let instaboxIdle = {}\n    static let laneIdle = {}\n}}", timing::BOAT_IDLE,timing::INSTABOX_IDLE,timing::LANE_IDLE).unwrap();
    writeln!(
        bridge,
        "\nenum MachineRoute {{\n    static let sshAlias = {:?}\n}}",
        supervisor::SSH_ALIAS
    )
    .unwrap();
    let write = std::env::args().nth(1).as_deref() == Some("--write");
    let header = "// Generated from daemon/native/src/capabilities.rs by scripts/contracts.sh. Do not edit.\n";
    let mut harness_swift = format!("{header}enum HarnessCapabilities {{\n");
    let mut harness_ts = format!("{header}const harnessCapabilities = {{\n");
    for (key, list) in [
        ("profiles", caps::HARNESSES),
        ("feedResume", caps::FEED_RESUME),
        ("move", caps::MOVE),
        ("crossMachine", caps::CROSS_MACHINE),
        ("bare", caps::BARE),
        ("onboarding", caps::ONBOARDING),
    ] {
        assert!(list.iter().all(|h| caps::HARNESSES.contains(h)));
        writeln!(harness_swift, "    static let {key} = {list:?}").unwrap();
        writeln!(harness_ts, "  {key}: {list:?},").unwrap();
    }
    harness_swift.push_str("}\n");
    harness_ts.push_str("}\n");
    for (name, text) in [
        (
            "app/Sources/Reflex/HarnessCapabilities.generated.swift",
            harness_swift,
        ),
        (
            "frontend/runtime/harness-capabilities.generated.ts",
            harness_ts,
        ),
        ("app/Sources/Reflex/MachineBridge.generated.swift", bridge),
        ("app/Sources/Reflex/Contracts.generated.swift", swift),
        ("frontend/src/contracts.generated.ts", ts),
    ] {
        let path = Path::new(name);
        if write {
            if std::fs::read_to_string(path).is_ok_and(|s| s == text) {
                continue;
            }
            std::fs::write(path, text).unwrap()
        } else {
            assert!(
                std::fs::read_to_string(path).is_ok_and(|s| s == text),
                "{name} is stale. Run scripts/contracts.sh --write"
            );
        }
    }
}
