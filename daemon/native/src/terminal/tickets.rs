//! Short-lived single use WebTransport bootstrap grants. Store the exact
//! terminal and stream options behind a random handle, never in the relay.
use super::*;
use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use std::{
    collections::VecDeque,
    sync::{LazyLock, Mutex},
    time::Instant,
};
type Params = HashMap<String, String>;
static TICKETS: LazyLock<Mutex<HashMap<String, (Instant, Params)>>> =
    LazyLock::new(Default::default);
fn mint(mut q: Params, seconds: u64) -> std::result::Result<(String, String), StatusCode> {
    let url = env::var("REFLEX_QUIC_URL").unwrap_or_default();
    let Some(endpoint) = url::Url::parse(&url)
        .ok()
        .filter(|u| u.scheme() == "https")
        .and_then(|u| u.join("/term").ok())
    else {
        return Err(StatusCode::NO_CONTENT);
    };
    if q.get("pane").is_none_or(String::is_empty) {
        return Err(StatusCode::NO_CONTENT);
    }
    let now = Instant::now();
    let mut map = TICKETS.lock().unwrap();
    map.retain(|_, (expiry, _)| *expiry > now);
    if map.len() >= 512 {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    let id = uuid::Uuid::new_v4().to_string();
    q.retain(|k, _| {
        matches!(
            k.as_str(),
            "pane" | "cols" | "rows" | "stream" | "codec" | "continuity"
        )
    });
    map.insert(id.clone(), (now + Duration::from_secs(seconds), q));
    Ok((id, endpoint.into()))
}
pub async fn issue(q: Params) -> Response {
    match mint(q, 15) {
        Ok((ticket, endpoint)) => (
            [("cache-control", "no-store")],
            Json(json!({"ticket":ticket,"endpoint":endpoint})),
        )
            .into_response(),
        Err(status) => status.into_response(),
    }
}
pub async fn redeem(id: &str) -> Option<Params> {
    TICKETS
        .lock()
        .unwrap()
        .remove(id)
        .filter(|(t, _)| *t > Instant::now())
        .map(|(_, q)| q)
}
#[derive(Default)]
pub(crate) struct Renewals {
    issued: VecDeque<String>,
    last: Option<Instant>,
}
impl Renewals {
    pub(crate) fn renew(&mut self, query: &Params, dims: (u16, u16)) -> Option<String> {
        if self
            .last
            .is_some_and(|t| t.elapsed() < Duration::from_secs(4))
        {
            return None;
        }
        self.last = Some(Instant::now());
        let mut q = query.clone();
        q.insert("cols".into(), dims.0.to_string());
        q.insert("rows".into(), dims.1.to_string());
        let (ticket, endpoint) = mint(q, 40).ok()?;
        self.issued.push_back(ticket.clone());
        if self.issued.len() > 2 {
            TICKETS
                .lock()
                .unwrap()
                .remove(&self.issued.pop_front().unwrap());
        }
        // The JS transport recognizes this prefix before forwarding normal JSON.
        Some(format!(
            r#"{{"type":"resume","ticket":"{}","endpoint":{},"cols":{},"rows":{}}}"#,
            ticket,
            json!(endpoint),
            dims.0,
            dims.1
        ))
    }
}
#[tokio::test]
async fn redeem_once() {
    let id = uuid::Uuid::new_v4().to_string();
    TICKETS.lock().unwrap().insert(
        id.clone(),
        (Instant::now() + Duration::from_secs(2), Params::default()),
    );
    assert!(redeem(&id).await.is_some());
    assert!(redeem(&id).await.is_none())
}
