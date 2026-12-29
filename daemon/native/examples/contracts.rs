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

fn generate(models: Vec<(&'static str, Vec<Field>)>, is_public: bool) -> (String, String) {
    let header =
        "// Generated from daemon/native/src/wire.rs by scripts/contracts.sh. Do not edit.\n";
    let mut swift = header.to_string();
    let mut ts = header.to_string();
    let vis = if is_public { "public " } else { "" };
    let sendable = if is_public { ", Sendable" } else { "" };
    for (name, fields) in models {
        writeln!(swift, "\n{vis}struct {name}: Codable, Hashable{sendable} {{").unwrap();
        writeln!(ts, "\nexport interface {name} {{").unwrap();
        let mut keys = vec![];
        let mut init_params = vec![];
        let mut init_body = vec![];
        for (field, t, alias) in &fields {
            let field = field.trim_start_matches("r#");
            let t = t.replace(' ', "");
            let key = alias.unwrap_or(field);
            let opt = if t.starts_with("Option<") { "?" } else { "" };
            let swift_ty = spelling(&t, true);
            writeln!(swift, "    {vis}var {field}: {swift_ty}").unwrap();
            writeln!(ts, "  {key}{opt}: {}", spelling(&t, false)).unwrap();
            if is_public {
                let default = if swift_ty.ends_with('?') { " = nil" } else { "" };
                init_params.push(format!("{field}: {swift_ty}{default}"));
                init_body.push(format!("        self.{field} = {field}"));
            }
            keys.push(if field == key {
                field.to_string()
            } else {
                format!("{field} = \"{key}\"")
            });
        }
        if is_public {
            writeln!(swift, "\n    public init(\n        {}\n    ) {{\n{}\n    }}", init_params.join(",\n        "), init_body.join("\n")).unwrap();
        }
        if fields.iter().any(|f| f.2.is_some()) {
            writeln!(
                swift,
                "    {vis}enum CodingKeys: String, CodingKey {{\n        case {}\n    }}",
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
    let (swift, ts) = generate(schema(), true);
    let mut bridge = generate(supervisor::models(), false).0.replace(
        "daemon/native/src/wire.rs",
        "helpers/src/cli/supervisor/wire.rs",
    );
    writeln!(
        bridge,
        "\nenum MachineTiming {{\n    static let gcpIdle = {}\n    static let boatIdle = {}\n    static let instaboxIdle = {}\n    static let laneIdle = {}\n}}",
        timing::GCP_IDLE,
        timing::BOAT_IDLE,
        timing::INSTABOX_IDLE,
        timing::LANE_IDLE
    )
    .unwrap();
    writeln!(
        bridge,
        "\nenum MachineRoute {{\n    static let sshAlias = {:?}\n}}",
        supervisor::SSH_ALIAS
    )
    .unwrap();
    let write = std::env::args().nth(1).as_deref() == Some("--write");
    let header = "// Generated from daemon/native/src/capabilities.rs by scripts/contracts.sh. Do not edit.\n";
    let mut harness_swift = format!("{header}public enum HarnessCapabilities {{\n");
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
        writeln!(harness_swift, "    public static let {key} = {list:?}").unwrap();
        writeln!(harness_ts, "  {key}: {list:?},").unwrap();
    }
    harness_swift.push_str("}\n");
    harness_ts.push_str("}\n");
    for (name, text) in [
        (
            "frontend/src/harnesses.generated.ts",
            format!("{header}export const harnesses = {:?}\n", caps::HARNESSES),
        ),
        (
            "app/Sources/ReflexShared/HarnessCapabilities.generated.swift",
            harness_swift,
        ),
        (
            "frontend/runtime/harness-capabilities.generated.ts",
            harness_ts,
        ),
        ("app/Sources/Reflex/MachineBridge.generated.swift", bridge),
        ("app/Sources/ReflexShared/Contracts.generated.swift", swift),
        ("frontend/src/contracts.generated.ts", ts),
    ] {
        let path = Path::new(name);
        if write {
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).unwrap();
            }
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
