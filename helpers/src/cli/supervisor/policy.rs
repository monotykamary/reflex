#![allow(non_snake_case)]
use gdp_wired_macros::gdp_fun;
gdp_fun! {
    pub fn Active {
        inputs { local_expiry:Bool, working:Bool, blocked:Bool }
        returns { active:bool = working || (!local_expiry && blocked) }
        law working_keeps("Work prevents automatic idle") { working => out.active }
        law waiting("A blocked prompt alone cannot extend a locally-expiring sandbox") { (local_expiry && !working) => !out.active }
    }
}
gdp_fun! {
    pub fn Tick {
        inputs { local_expiry:Bool, active:Bool, previous:Bool, first:Bool, due:Bool, probeDue:Bool, lapseDue:Bool }
        returns {
            extend:bool = (active && due) || (!active && (previous || (first && !local_expiry))),
            resetIdle:bool = !active && previous,
            probe:bool = !active && probeDue,
            lapse:bool = !active && !previous && local_expiry && lapseDue
        }
        law running("No automatic lapse while agents work") { active => !out.lapse }
        law preserve("A first idle observation preserves the existing sandbox deadline") { (first && !previous && local_expiry && !active) => !out.extend }
        law edge("Finishing work starts a full idle interval") { (!active && previous) => (out.resetIdle && out.extend) }
        law no_race("A renewal never races a suspend or stop") { out.extend => !out.lapse }
        law provider("Only locally-expiring sandboxes lapse locally") { out.lapse => local_expiry }
    }
}
gdp_fun! {
    pub fn Hold {
        inputs { open:Bool, down:Bool, manual:Bool, resuming:Bool, retry:Bool, up:Bool, due:Bool }
        returns {
            wake:bool = open && down && !manual && !resuming && retry,
            extend:bool = open && !down && up && due
        }
        law manual_pause("A window cannot undo an explicit pause") { manual => !out.wake }
        law no_duplicate("At most one resume") { resuming => !out.wake }
        law distinct("Do not extend a machine while waking it") { out.wake => !out.extend }
    }
}
gdp_fun! {
    pub fn Background {
        inputs { busy:Bool, unanswered:Bool, cpu:Bool, within:Bool, due:Bool }
        returns {
            extend:bool = due && (unanswered || (busy && (cpu || within))),
            capped:bool = busy && !unanswered && !cpu && !within
        }
        law busy_cpu("A busy CPU does not hit the idle cap") { cpu => !out.capped }
        law conservative("A missed probe cannot be treated as an idle box") { (due && unanswered) => out.extend }
        law cap("Never renew at the cap") { out.capped => !out.extend }
    }
}
gdp_fun! {
    pub fn Recovery {
        inputs { connected:Bool, grace:Bool, resuming:Bool, owner:Bool, suspended:Bool }
        returns {
            restored:bool = connected && !grace && !resuming,
            replay:bool = connected && !grace && !resuming && owner && !suspended
        }
        law memory("Never replay sessions retained in memory") { suspended => !out.replay }
        law owner_only("Only the originating machine restores sessions") { out.replay => (owner && out.restored) }
    }
}

gdp_fun! {
    pub fn Replay {
        inputs { verified:Bool, eligible:Bool, live:Bool, duplicate:Bool }
        returns { launch:bool = verified && eligible && !live && !duplicate }
        law inspect("Only restore after a successful inventory") { out.launch => verified }
        law unique("Never duplicate a session") { (live || duplicate) => !out.launch }
    }
}
gdp_fun! {
    pub fn Loss {
        inputs { disconnected:Bool, stopped:Bool, error:Bool, expired:Bool }
        returns { down:bool = disconnected && (stopped || (error && expired)) }
        law stale("A reconnected machine cannot be marked down") { out.down => disconnected }
        law grace("Give transient errors time to recover") { (!stopped && !expired) => !out.down }
    }
}
#[test]
fn machine_laws() {
    macro_rules! check {
        ($($name:ident),*) => {$({
            let v = gdp_wired::prove_decision(&$name::machine(), &$name::laws());
            assert!(v.proven && v.checked, "{}", stringify!($name));
        })*};
    }
    check!(Active, Tick, Hold, Background, Recovery, Replay, Loss);
}
