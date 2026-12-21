//! Match the installed identity files and invitation cards byte-for-byte.
//! The private value is an Ed25519 seed encoded with standard base64.
use super::*;
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD as URL},
    Engine,
};
use quinn::crypto::rustls::{QuicClientConfig, QuicServerConfig};
use rcgen::{
    CertificateParams, DistinguishedName, DnType, ExtendedKeyUsagePurpose, KeyPair,
    KeyUsagePurpose, PKCS_ED25519,
};
use rustls::{
    pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer},
    RootCertStore,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::Path,
};
use x509_parser::prelude::{parse_x509_certificate, GeneralName};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub struct Route {
    pub address: String,
    pub certificate: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Identity {
    certificate: String,
    key: String,
}
fn save(path: &Path, value: &impl Serialize) -> Result<()> {
    let data = serde_json::to_vec(value)?;
    let mut file = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(path)?;
    file.write_all(&data)?;
    file.sync_all()?;
    Ok(())
}
fn load<T: serde::de::DeserializeOwned>(p: &Path) -> Result<T> {
    Ok(serde_json::from_slice(&fs::read(p)?)?)
}
fn pkcs(seed: &[u8]) -> Result<PrivatePkcs8KeyDer<'static>> {
    ensure!(seed.len() == 32, "invalid identity");
    // RFC 8410 OneAsymmetricKey, Ed25519, absent parameters.
    let mut key = vec![
        0x30, 0x2e, 2, 1, 0, 0x30, 5, 6, 3, 0x2b, 0x65, 0x70, 4, 0x22, 4, 0x20,
    ];
    key.extend(seed);
    Ok(key.into())
}
pub fn random() -> Result<[u8; 32]> {
    use ring::rand::{SecureRandom, SystemRandom};
    let mut data = [0; 32];
    SystemRandom::new()
        .fill(&mut data)
        .map_err(|_| anyhow!("random source unavailable"))?;
    Ok(data)
}
fn certificate(pin: &str) -> Result<CertificateDer<'static>> {
    let der = URL.decode(pin)?;
    let (rest, cert) =
        parse_x509_certificate(&der).map_err(|_| anyhow!("invalid peer certificate"))?;
    ensure!(
        rest.is_empty()
            && !cert.is_ca()
            && cert.public_key().algorithm.algorithm.to_id_string() == "1.3.101.112",
        "invalid peer certificate"
    );
    let names = cert
        .subject_alternative_name()?
        .context("missing peer names")?;
    ensure!(
        names
            .value
            .general_names
            .iter()
            .any(|n| matches!(n, GeneralName::DNSName("reflex.invalid"))),
        "invalid peer name"
    );
    Ok(der.into())
}
pub fn valid(s: &str) -> bool {
    let word = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    !s.is_empty()
        && s.len() <= 200
        && word(s.as_bytes()[0])
        && s.bytes().all(|c| word(c) || b".@-".contains(&c))
}
fn check(name: &str) -> Result<()> {
    ensure!(valid(name), "invalid peer name");
    Ok(())
}
pub fn init(dir: &Path) -> Result<String> {
    for sub in ["allowed", "routes"] {
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir.join(sub))?
    }
    let path = dir.join("identity.json");
    if path.try_exists()? {
        return Ok(load::<Identity>(&path)?.certificate);
    }
    let seed = random()?;
    let key = KeyPair::from_pkcs8_der_and_sign_algo(&pkcs(&seed)?, &PKCS_ED25519)?;
    let mut p = CertificateParams::new(vec!["reflex.invalid".into()])?;
    p.not_before = ::time::OffsetDateTime::now_utc() - ::time::Duration::hours(1);
    p.not_after = p.not_before + ::time::Duration::days(1096);
    p.distinguished_name = DistinguishedName::new();
    p.distinguished_name.push(DnType::CommonName, "Reflex link");
    p.key_usages = vec![KeyUsagePurpose::DigitalSignature];
    p.extended_key_usages = vec![
        ExtendedKeyUsagePurpose::ServerAuth,
        ExtendedKeyUsagePurpose::ClientAuth,
    ];
    let certificate = URL.encode(p.self_signed(&key)?.der());
    save(
        &path,
        &Identity {
            certificate: certificate.clone(),
            key: STANDARD.encode(seed),
        },
    )?;
    Ok(certificate)
}
pub fn allow(dir: &Path, name: &str, pin: &str, address: Option<&str>) -> Result<()> {
    check(name)?;
    certificate(pin)?;
    let card = if let Some(address) = address {
        candidates(address)?;
        let own = load::<Identity>(&dir.join("identity.json"))?;
        Some(URL.encode(serde_json::to_vec(&Route {
            address: address.into(),
            certificate: own.certificate,
        })?))
    } else {
        None
    };
    save(&dir.join(format!("allowed/{name}.json")), &pin)?;
    if let Some(card) = card {
        println!("reflex://{card}")
    }
    Ok(())
}
pub fn pair(dir: &Path, name: &str, addr: &str, pin: Option<&str>) -> Result<()> {
    check(name)?;
    let peer: Route = match pin {
        Some(pin) => Route {
            address: addr.into(),
            certificate: pin.into(),
        },
        None => serde_json::from_slice(
            &URL.decode(
                addr.strip_prefix("reflex://")
                    .context("expected invitation")?,
            )?,
        )?,
    };
    candidates(&peer.address)?;
    certificate(&peer.certificate)?;
    save(&dir.join(format!("routes/{name}.json")), &peer)
}
fn own(dir: &Path) -> Result<(Vec<CertificateDer<'static>>, PrivateKeyDer<'static>)> {
    let id = load::<Identity>(&dir.join("identity.json"))?;
    let key = pkcs(&STANDARD.decode(id.key)?)?;
    let cert = certificate(&id.certificate)?;
    let pair = KeyPair::from_pkcs8_der_and_sign_algo(&key, &PKCS_ED25519)?;
    ensure!(
        parse_x509_certificate(cert.as_ref())
            .unwrap()
            .1
            .public_key()
            .subject_public_key
            .data
            .as_ref()
            == pair.public_key_raw(),
        "identity does not match certificate"
    );
    Ok((vec![cert], key.into()))
}
fn options(relay: bool, server: bool) -> Arc<quinn::TransportConfig> {
    let mut t = quinn::TransportConfig::default();
    t.keep_alive_interval(Some(Duration::from_secs(3)))
        .max_idle_timeout(Some(Duration::from_secs(12).try_into().unwrap()))
        .max_concurrent_bidi_streams(if relay { 0u32 } else { 1 }.into())
        .max_concurrent_uni_streams(
            if relay {
                0u32
            } else if server {
                1
            } else {
                8
            }
            .into(),
        )
        .datagram_receive_buffer_size(Some(1024 * 1024))
        .datagram_send_buffer_size(1024 * 1024);
    if !enabled("REFLEX_LINK_PMTUD") {
        t.mtu_discovery_config(None);
    }
    Arc::new(t)
}
fn alpns(relay: bool, bytes: bool) -> Vec<Vec<u8>> {
    if relay {
        return vec![b"reflex-path/1".to_vec()];
    }
    (1..=if bytes { 1 } else { 6 })
        .rev()
        .map(|i| format!("reflex-hc/{i}").into_bytes())
        .collect()
}
pub type Pin = CertificateDer<'static>;
pub fn peer(c: &Connection) -> Result<Pin> {
    let certs = c
        .peer_identity()
        .and_then(|id| id.downcast::<Vec<Pin>>().ok())
        .context("missing peer identity")?;
    ensure!(certs.len() == 1, "unexpected certificate chain");
    Ok(certs[0].clone())
}
// Use the same rustls provider as Quinn on native and static musl builds.
#[allow(deprecated)]
fn provider() -> Arc<rustls::crypto::CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}
pub fn server(
    dir: &Path,
    names: Option<(&str, &str)>,
) -> Result<(quinn::ServerConfig, Arc<Vec<Pin>>)> {
    let (cert, key) = own(dir)?;
    let mut pins = Vec::new();
    if let Some((a, b)) = names {
        for name in [a, b] {
            check(name)?;
            pins.push(certificate(&load::<String>(
                &dir.join(format!("allowed/{name}.json")),
            )?)?)
        }
        ensure!(pins[0] != pins[1], "relay requires two different peers");
    } else {
        for file in fs::read_dir(dir.join("allowed"))? {
            let path = file?.path();
            if path.extension().is_some_and(|s| s == "json") {
                pins.push(certificate(&load::<String>(&path)?)?)
            }
        }
    }
    ensure!(!pins.is_empty(), "no trusted peers");
    let mut roots = RootCertStore::empty();
    for pin in &pins {
        roots.add(pin.clone())?
    }
    let verifier =
        rustls::server::WebPkiClientVerifier::builder_with_provider(Arc::new(roots), provider())
            .build()?;
    let mut cfg = rustls::ServerConfig::builder_with_provider(provider())
        .with_safe_default_protocol_versions()?
        .with_client_cert_verifier(verifier)
        .with_single_cert(cert, key)?;
    cfg.alpn_protocols = alpns(names.is_some(), false);
    let mut cfg = quinn::ServerConfig::with_crypto(Arc::new(QuicServerConfig::try_from(cfg)?));
    cfg.transport_config(options(names.is_some(), true));
    Ok((cfg, Arc::new(pins)))
}
#[derive(Clone)]
pub struct Target {
    pub config: quinn::ClientConfig,
    pub pin: Pin,
    pub routes: Vec<String>,
}
pub fn target(dir: &Path, name: &str, relay: bool) -> Result<Target> {
    check(name)?;
    let route = load::<Route>(&dir.join(format!("routes/{name}.json")))?;
    let routes = candidates(&route.address)?;
    let pin = certificate(&route.certificate)?;
    let (cert, key) = own(dir)?;
    let mut roots = RootCertStore::empty();
    roots.add(pin.clone())?;
    let mut cfg = rustls::ClientConfig::builder_with_provider(provider())
        .with_safe_default_protocol_versions()?
        .with_root_certificates(roots)
        .with_client_auth_cert(cert, key)?;
    cfg.alpn_protocols = alpns(relay, enabled("REFLEX_LINK_BYTES"));
    let mut config = quinn::ClientConfig::new(Arc::new(QuicClientConfig::try_from(cfg)?));
    config.transport_config(options(relay, false));
    Ok(Target {
        config,
        pin,
        routes,
    })
}
#[test]
fn safe_names() {
    for x in ["", "../foo", "x/y", "-bad", ".", "host:23"] {
        assert!(!valid(x))
    }
    assert!(valid("team@my-box.dev"))
}
