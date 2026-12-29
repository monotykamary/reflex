// Shared by Rust route validation and the macOS eligibility toggle.
pub(super) const SSH_ALIAS: &str = r"^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9][A-Za-z0-9_.-]*$";

wire! {
    MachineSession { kind:String, cwd:String, session:String, profile:Option<String>, }
    MachineAgent { pane:String, status:String, run:MachineSession, }
    MachineSample {
        name:String, gcp:bool, instabox:bool, owner:bool, ownerAround:bool, state:String,
        panes:Vec<String>, agents:Vec<MachineAgent>, resumeArgs:Vec<String>,
    }
    MachineInput {
        kind:String, name:Option<String>, samples:Option<Vec<MachineSample>>,
        token:Option<i64>, value:Option<String>, error:Option<String>,
    }
    MachineEffect {
        kind:String, name:String, token:Option<i64>,
        sessions:Option<Vec<MachineSession>>, value:Option<String>,
    }
}
