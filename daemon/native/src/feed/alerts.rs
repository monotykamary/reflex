use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use p256::elliptic_curve::{rand_core::OsRng, sec1::ToEncodedPoint};
use web_push::{
    ContentEncoding, SubscriptionInfo, Urgency, VapidSignatureBuilder, WebPushMessageBuilder,
};
fn endpoint(x: &str) -> bool {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    x.len()<=4096&&RE.get_or_init(||regex::Regex::new(r"^https://(?:fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)*push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)/[A-Za-z0-9_:./-]+$").unwrap()).is_match(x)
}
pub struct Alerts {
    file: PathBuf,
    registry: Mutex<Value>,
    previous: Mutex<Option<HashSet<String>>>,
}
impl Alerts {
    pub fn new(data: &Path, owner: &str) -> Arc<Self> {
        let file = data.join("web-push.json");
        let registry = std::fs::read(&file)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .filter(|v| {
                v["owner"] == owner
                    && v["devices"].is_array()
                    && v["keys"]["privateKey"].is_string()
                    && v["keys"]["publicKey"].is_string()
            })
            .unwrap_or_else(|| json!({"owner":owner,"devices":[]}));
        Arc::new(Self {
            file,
            registry: Mutex::new(registry),
            previous: Mutex::new(None),
        })
    }
    async fn write(&self, v: &Value) -> Result<()> {
        let tmp = self
            .file
            .with_extension(format!("tmp-{}", rand::random::<u64>()));
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&tmp)
            .await?;
        f.write_all(&serde_json::to_vec(v)?).await?;
        f.flush().await?;
        fs::rename(tmp, &self.file).await?;
        Ok(())
    }
    pub async fn api(&self, get: bool, q: &Value) -> Result<Value> {
        let mut reg = self.registry.lock().await;
        let mut next = reg.clone();
        if get {
            if reg["keys"].is_null() {
                let secret = p256::SecretKey::random(&mut OsRng);
                next["keys"] = json!({"privateKey":B64.encode(secret.to_bytes()),"publicKey":B64.encode(secret.public_key().to_encoded_point(false).as_bytes())});
                self.write(&next).await?;
                *reg = next;
            }
            return Ok(json!({"publicKey":reg["keys"]["publicKey"]}));
        }
        let url = s(q, "endpoint");
        if reg["keys"].is_null() || !endpoint(url) {
            return Ok(json!({"ok":false}));
        }
        let devices = next["devices"].as_array_mut().unwrap();
        devices.retain(|d| d["endpoint"] != url);
        if q["action"] != "remove" {
            let auth = s(q, "auth");
            let key = s(q, "p256dh");
            if devices.len() >= 64
                || !B64.decode(auth).is_ok_and(|x| x.len() == 16)
                || !B64
                    .decode(key)
                    .is_ok_and(|x| p256::PublicKey::from_sec1_bytes(&x).is_ok())
            {
                return Ok(json!({"ok":false}));
            }
            devices.push(json!({"endpoint":url,"keys":{"auth":auth,"p256dh":key}}));
        }
        if devices.is_empty() {
            *self.previous.lock().await = None
        }
        self.write(&next).await?;
        *reg = next;
        Ok(json!({"ok":true}))
    }
    pub async fn observe(self: &Arc<Self>, ids: Vec<String>) {
        let reg = self.registry.lock().await;
        if list(&reg, "devices").is_empty() {
            return;
        }
        let Some(old) = self
            .previous
            .lock()
            .await
            .replace(ids.iter().cloned().collect())
        else {
            return;
        };
        let mut fresh = ids.iter().filter(|id| !old.contains(*id)).peekable();
        if fresh.peek().is_none() {
            return;
        }
        let kind = if fresh.any(|x| x.starts_with("prompt:")) {
            "prompt"
        } else {
            "feed"
        };
        for device in list(&reg, "devices") {
            let device = device.clone();
            let key = s(&reg["keys"], "privateKey").to_owned();
            let this = self.clone();
            tokio::spawn(async move {
                if let Ok(404 | 410) = send(&device, &key, kind).await {
                    let mut reg = this.registry.lock().await;
                    let mut next = reg.clone();
                    next["devices"]
                        .as_array_mut()
                        .unwrap()
                        .retain(|d| d != &device);
                    if this.write(&next).await.is_ok() {
                        *reg = next
                    }
                }
            });
        }
    }
}
async fn send(device: &Value, key: &str, kind: &str) -> Result<u16> {
    let url = s(device, "endpoint");
    ensure!(endpoint(url), "unsupported push service");
    let info = SubscriptionInfo::new(
        url,
        s(&device["keys"], "p256dh"),
        s(&device["keys"], "auth"),
    );
    let mut signature = VapidSignatureBuilder::from_base64(key, &info)?;
    signature.add_claim("sub", "https://github.com/monotykamary/reflex");
    let mut msg = WebPushMessageBuilder::new(&info);
    msg.set_ttl(600);
    msg.set_urgency(Urgency::High);
    msg.set_payload(ContentEncoding::Aes128Gcm, kind.as_bytes());
    msg.set_vapid_signature(signature.build()?);
    let (parts, body) =
        web_push::request_builder::build_request::<reqwest::Body>(msg.build()?).into_parts();
    let mut req = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()?
        .post(url)
        .body(body);
    for (k, v) in parts.headers.iter() {
        req = req.header(k.as_str(), v.as_bytes())
    }
    Ok(req.send().await?.status().as_u16())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn registry_is_scoped_and_endpoints_are_restricted() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let first = Alerts::new(dir.path(), "one")
            .api(true, &Value::Null)
            .await?;
        assert_eq!(
            first,
            Alerts::new(dir.path(), "one")
                .api(true, &Value::Null)
                .await?
        );
        assert_ne!(
            first,
            Alerts::new(dir.path(), "two")
                .api(true, &Value::Null)
                .await?
        );
        assert!(endpoint("https://fcm.googleapis.com/fcm/send/x-1"));
        assert!(!endpoint("https://fcm.googleapis.com.evil.example.net/x"));
        assert!(!endpoint("https://127.0.0.1/foo"));
        Ok(())
    }
}
