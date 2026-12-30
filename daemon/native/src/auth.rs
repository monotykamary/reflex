use super::*;
use axum::middleware::Next;
use subtle::ConstantTimeEq;
use tokio::{fs, io::AsyncWriteExt};
pub fn random() -> String {
    format!("{:032x}", rand::random::<u128>())
}
fn matches(a: &str, b: &str) -> bool {
    !a.is_empty() && bool::from(a.as_bytes().ct_eq(b.as_bytes()))
}
pub fn header<'a>(h: &'a HeaderMap, k: &str) -> &'a str {
    h.get(k).and_then(|x| x.to_str().ok()).unwrap_or("")
}
#[derive(Default)]
pub struct Sessions {
    pair: Mutex<()>,
}
fn cookie(cfg: &Config, h: &HeaderMap, r: &mut Response) {
    let secure = if header(h, "x-forwarded-proto").eq_ignore_ascii_case("https") {
        "; Secure"
    } else {
        ""
    };
    if let Ok(v) = format!(
        "reflex_session={}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000{}",
        cfg.token, secure
    )
    .parse()
    {
        r.headers_mut().insert("set-cookie", v);
    }
}
async fn consume(dir: &std::path::Path, id: &str) -> bool {
    if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return false;
    }
    // Claim the directory entry before reading it. Concurrent readers must
    // never both validate the same file, even on filesystems that coalesce unlinks.
    let grants = dir.join("grants");
    let claimed = grants.join(format!(".claimed-{}", random()));
    if fs::rename(grants.join(id), &claimed).await.is_err() {
        return false;
    }
    let expiry = fs::read_to_string(&claimed).await;
    let _ = fs::remove_file(claimed).await;
    expiry.is_ok_and(|s| s.trim().parse::<u64>().is_ok_and(|t| t >= now()))
}
pub async fn grant(cfg: &Config) -> Result<Value> {
    use std::os::unix::fs::DirBuilderExt;
    let dir = cfg.data.join("grants");
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)?;
    let id = random();
    let mut f = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(dir.join(&id))
        .await?;
    f.write_all(format!("{}\n", now() + 60000).as_bytes())
        .await?;
    f.flush().await?;
    let base = serve_url(cfg)
        .await
        .unwrap_or_else(|| format!("http://127.0.0.1:{}", cfg.port));
    let file = dir.join(&id);
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(65)).await;
        let _ = fs::remove_file(file).await;
    });
    Ok(json!({"ok":true,"grant":id,"baseUrl":base,"url":format!("{base}/?g={id}")}))
}
pub async fn session(app: &App, path: &str, b: &Value, h: &HeaderMap) -> Response {
    let mut reply = json!({"ok":true});
    if path == "/api/auth/grant" {
        return match grant(&app.cfg).await {
            Ok(v) => Json(v).into_response(),
            Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        };
    }
    if path == "/api/pair" {
        let _guard = app.auth.pair.lock().await;
        let file = app.cfg.data.join("pair.txt");
        let code = fs::read_to_string(&file).await.unwrap_or_default();
        if !matches(code.trim(), text(b, "code")) || fs::remove_file(file).await.is_err() {
            return error(StatusCode::FORBIDDEN, "used or expired");
        }
        reply["token"] = json!(app.cfg.token);
    }
    let mut r = Json(reply).into_response();
    cookie(&app.cfg, h, &mut r);
    r
}
fn same_origin(h: &HeaderMap) -> bool {
    if !h.contains_key("origin") {
        return true;
    }
    let host = if h.contains_key("x-forwarded-host") {
        header(h, "x-forwarded-host")
    } else {
        header(h, "host")
    };
    url::Url::parse(header(h, "origin")).is_ok_and(|u| {
        matches!(u.scheme(), "http" | "https")
            && !host.is_empty()
            && u[url::Position::BeforeHost..url::Position::AfterPort].eq_ignore_ascii_case(host)
    })
}
pub fn create_relay(cfg: &Config) -> Result<String> {
    use std::{io::Write, os::unix::fs::OpenOptionsExt};
    let tmp = cfg.data.join(format!("desktop-relay.{}", random()));
    let key = format!("{}{}", random(), random());
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)?;
    f.write_all(key.as_bytes())?;
    std::fs::rename(tmp, cfg.data.join("desktop-relay"))?;
    Ok(key)
}
pub fn relay(app: &App, h: &HeaderMap) -> bool {
    app.relay
        .as_ref()
        .is_some_and(|key| matches(header(h, "authorization"), &format!("Bearer {key}")))
}
gdp_wired_macros::gdp_fun! {
    pub fn Access {
        inputs { direct: Bool, session: Bool, query: Bool, sensitive: Bool, phone: Bool, origin: Bool, same: Bool }
        returns {
            authenticated: bool = direct || session || query,
            allow: bool = (direct || session || query)
                && (direct || query || !sensitive || same)
                && (!phone || (same && origin && !query))
        }
        law authenticated("protected routes require credentials"){ out.allow => out.authenticated }
        law cookie("a cross-origin cookie cannot authorize a desktop, socket or mutation"){
            (session && !direct && !query && sensitive && !same) => !out.allow
        }
        law phone("phone sockets require an explicit matching origin and no query credential"){
            (phone && out.allow) => (same && origin && !query)
        }
        law local("direct credentials work on non-phone routes"){ (direct && !phone) => out.allow }
    }
}
#[test]
fn protected_routes() {
    let v = gdp_wired::prove_decision(&Access::machine(), &Access::laws());
    assert!(v.checked && v.proven && v.assumes.is_empty(), "{v:?}");
}
pub async fn check(State(app): State<Shared>, req: Request, next: Next) -> Response {
    let h = req.headers();
    let path = req.uri().path();
    if relay(&app, h) {
        if !(path.starts_with("/desktop/this-mac/")
            || (path == "/api/desktops/start" && req.method() == Method::POST)
            || (path == "/api/desktops/stats" && req.method() == Method::GET)
            || (path == "/api/desktops/context" && req.method() == Method::POST)
            || (path == "/api/desktops/action" && req.method() == Method::POST))
        {
            return StatusCode::FORBIDDEN.into_response();
        }
        return next.run(req).await;
    }
    let key = &app.cfg.token;
    let a = header(h, "authorization");
    let bearer = a
        .split_once(' ')
        .is_some_and(|(scheme, t)| scheme.eq_ignore_ascii_case("bearer") && matches(t.trim(), key));
    let direct = bearer || matches(header(h, "x-reflex-token").trim(), key);
    let session = header(h, "cookie").split(';').any(|s| {
        s.trim()
            .strip_prefix("reflex_session=")
            .is_some_and(|v| matches(v, key))
    });
    let params: Params =
        url::form_urlencoded::parse(req.uri().query().unwrap_or_default().as_bytes())
            .into_owned()
            .collect();
    let query = params.get("t").is_some_and(|t| matches(t, key));
    let api = path.starts_with("/api/");
    let ws = path.starts_with("/ws/");
    let desktop = path.starts_with("/desktop/");
    if !api && !ws && req.method() == Method::GET {
        let granted = if let Some(id) = params.get("g") {
            consume(&app.cfg.data, id).await
        } else {
            false
        };
        if granted || query {
            if path.starts_with("//") || path.contains('\\') {
                return StatusCode::BAD_REQUEST.into_response();
            }
            let mut clean = url::form_urlencoded::Serializer::new(String::new());
            clean.extend_pairs(params.iter().filter(|(k, _)| *k != "g" && *k != "t"));
            let search = clean.finish();
            let mut target = path.to_owned();
            if desktop && path.matches('/').count() == 2 {
                target.push('/')
            }
            if !search.is_empty() {
                target.push('?');
                target.push_str(&search)
            }
            let Ok(loc) = target.parse() else {
                return StatusCode::BAD_REQUEST.into_response();
            };
            let mut r = StatusCode::FOUND.into_response();
            r.headers_mut().insert("location", loc);
            r.headers_mut()
                .insert("cache-control", "no-store".parse().unwrap());
            cookie(&app.cfg, h, &mut r);
            return r;
        }
    }
    if (api || ws || desktop) && !matches!(path, "/api/health" | "/api/pair") {
        let access = Access::run(&AccessInput {
            direct,
            session,
            query,
            sensitive: ws || desktop || !matches!(*req.method(), Method::GET | Method::HEAD),
            phone: path.starts_with("/ws/phone/"),
            origin: h.contains_key("origin"),
            same: same_origin(h),
        });
        if !access.authenticated {
            return error(StatusCode::UNAUTHORIZED, "bad token");
        }
        if !access.allow {
            return error(StatusCode::FORBIDDEN, "cross-origin request refused");
        }
    }
    let mut r = next.run(req).await;
    if api && !r.headers().contains_key("cache-control") {
        r.headers_mut()
            .insert("cache-control", "no-store".parse().unwrap());
    }
    r
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn one_grant_one_winner() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path();
        fs::create_dir(dir.join("grants")).await.unwrap();
        for _ in 0..32 {
            let id = random();
            fs::write(dir.join("grants").join(&id), (now() + 60000).to_string())
                .await
                .unwrap();
            let (a, b) = tokio::join!(consume(dir, &id), consume(dir, &id));
            assert_ne!(a, b);
            assert!(!consume(dir, &id).await);
        }
        assert!(!consume(dir, "../pair.txt").await);
    }
    #[test]
    fn origin_includes_port() {
        let mut h = HeaderMap::new();
        h.insert("host", "localhost:9090".parse().unwrap());
        h.insert("origin", "http://localhost:9091".parse().unwrap());
        assert!(!same_origin(&h));
        h.insert("origin", "http://localhost:9090".parse().unwrap());
        assert!(same_origin(&h))
    }
}

fn proxy_url(status: &Value, port: u16) -> Option<String> {
    for (host, entry) in status["Web"].as_object()? {
        let Some((name, num)) = host.rsplit_once(':') else {
            continue;
        };
        if name.is_empty()
            || !name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b".-".contains(&c))
        {
            continue;
        }
        let Ok(num) = num.parse::<u16>() else {
            continue;
        };
        if num == 0 {
            continue;
        }
        let Some(handlers) = entry["Handlers"].as_object() else {
            continue;
        };
        if handlers.values().any(|h| {
            ["127.0.0.1", "localhost", "[::1]"].iter().any(|ip| {
                text(h, "Proxy").trim().trim_end_matches('/') == format!("http://{ip}:{port}")
            })
        }) {
            return Some(if num == 443 {
                format!("https://{name}")
            } else {
                format!("https://{host}")
            });
        }
    }
    None
}
async fn serve_url(cfg: &Config) -> Option<String> {
    for bin in [
        "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
        "/opt/homebrew/bin/tailscale",
        "/usr/local/bin/tailscale",
        "/usr/bin/tailscale",
    ] {
        if !std::path::Path::new(bin).is_file() {
            continue;
        }
        let Ok(Ok(out)) = tokio::time::timeout(
            Duration::from_secs(2),
            tokio::process::Command::new(bin)
                .args(["serve", "status", "--json"])
                .kill_on_drop(true)
                .output(),
        )
        .await
        else {
            continue;
        };
        if out.status.success() && out.stdout.len() <= 65536 {
            if let Ok(value) = serde_json::from_slice(&out.stdout) {
                if let Some(base) = proxy_url(&value, cfg.port) {
                    return Some(base);
                }
            }
        }
    }
    None
}
#[test]
fn proxy_must_match_daemon() {
    let v = json!({"Web":{"mac.tail.example:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:4178/"}}}}});
    assert_eq!(proxy_url(&v, 4178).unwrap(), "https://mac.tail.example");
    assert!(proxy_url(&v, 4179).is_none());
}
