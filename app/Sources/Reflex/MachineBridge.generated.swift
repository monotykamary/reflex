// Generated from helpers/src/cli/supervisor/wire.rs by scripts/contracts.sh. Do not edit.

struct MachineSession: Codable, Hashable {
    var kind: String
    var cwd: String
    var session: String
    var profile: String?
}

struct MachineAgent: Codable, Hashable {
    var pane: String
    var status: String
    var run: MachineSession
}

struct MachineSample: Codable, Hashable {
    var name: String
    var gcp: Bool
    var instabox: Bool
    var owner: Bool
    var ownerAround: Bool
    var state: String
    var panes: [String]
    var agents: [MachineAgent]
    var resumeArgs: [String]
}

struct MachineInput: Codable, Hashable {
    var kind: String
    var name: String?
    var samples: [MachineSample]?
    var token: Int?
    var value: String?
    var error: String?
}

struct MachineEffect: Codable, Hashable {
    var kind: String
    var name: String
    var token: Int?
    var sessions: [MachineSession]?
    var value: String?
}

enum MachineTiming {
    static let gcpIdle = 900
    static let boatIdle = 3600
    static let instaboxIdle = 900
    static let laneIdle = 600
}

enum MachineRoute {
    static let sshAlias = "^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9][A-Za-z0-9_.-]*$"
}
