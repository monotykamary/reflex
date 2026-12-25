// Detached Mac instructions. The verifier's key must come from enrollment,
// never from a post, a receipt, the daemon store or a peer.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use p256::ecdsa::{signature::Verifier, Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Instruction {
    domain: String,
    event_id: String,
    target_id: String,
    revision: u64,
    action: String,
    at: u64,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    payload: String,
    signature: String,
}

fn verify(raw: &[u8], key: &VerifyingKey, target: &str, name: &str) -> Result<Value> {
    let envelope: Envelope = serde_json::from_slice(raw)?;
    let payload = STANDARD.decode(&envelope.payload)?;
    let signature = Signature::from_der(&STANDARD.decode(&envelope.signature)?)?;
    key.verify(&payload, &signature)?;
    let event: Instruction = serde_json::from_slice(&payload)?;
    ensure!(
        event.domain == "dev.reflex.feed.action.v1"
            && event.target_id == target
            && event.revision > 0
            && event.at > 0
            && matches!(event.action.as_str(), "stop" | "resume")
            && Uuid::parse_str(&event.event_id)
                .is_ok_and(|id| id.get_version_num() == 4 && id.to_string() == event.event_id)
            && name == format!("{}.json", event.event_id),
        "invalid action"
    );
    Ok(json!({"event":event,"envelope":envelope}))
}

pub(super) async fn read(dir: &Path, q: &Value) -> Result<Value> {
    let target = s(q, "targetId");
    ensure!(
        target.starts_with("f_")
            && (3..=96).contains(&target.len())
            && target
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'),
        "invalid feed post ID"
    );
    let bytes = STANDARD.decode(s(q, "publicKey"))?;
    ensure!(
        bytes.len() == 65 && bytes[0] == 4,
        "expected an enrolled uncompressed P-256 public key"
    );
    let key = VerifyingKey::from_sec1_bytes(&bytes)?;
    let path = dir.join("verified-actions-v1").join(target);
    let mut events = Vec::new();
    let mut rejected = 0;
    match fs::read_dir(path).await {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
        Ok(mut files) => {
            while let Some(entry) = files.next_entry().await? {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if !name.ends_with(".json") {
                    continue;
                }
                ensure!(events.len() + rejected < 4096, "too many action records");
                if !entry.file_type().await?.is_file() || entry.metadata().await?.len() > 4096 {
                    rejected += 1;
                    continue;
                }
                let mut data = Vec::new();
                fs::File::open(entry.path())
                    .await?
                    .take(4097)
                    .read_to_end(&mut data)
                    .await?;
                match verify(&data, &key, target, &name) {
                    Ok(event) => events.push(event),
                    Err(_) => rejected += 1,
                }
            }
        }
    }
    events.sort_by_key(|v| {
        (
            number(&v["event"], "at"),
            s(&v["event"], "eventId").to_owned(),
        )
    });
    Ok(
        json!({"ok":true,"targetId":target,"publicKey":STANDARD.encode(bytes),"verifiedActions":events,"rejected":rejected}),
    )
}
