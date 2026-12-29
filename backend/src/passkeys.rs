//! Passkeys (WebAuthn): sign in with a fingerprint, face or device PIN instead of a password.
//!
//! A passkey is a key pair made on the person's device; Kanb keeps only the public key. Signing in is a challenge the
//! device signs, after the person unlocked it ("user verification"). That is why a passkey sign-in counts as two factors
//! and skips the authenticator-code step.
//!
//! Only what Kanb needs is implemented, with RustCrypto (no OpenSSL, the image has none):
//! - ES256 (ECDSA, P-256) keys, which every platform and security key supports;
//! - attestation "none": we don't ask who made the authenticator, only that it holds the key;
//! - discoverable credentials, so signing in needs no username (and reveals nothing about which accounts exist);
//! - user verification always required, on both steps.
//!
//! The ceremony checks follow https://www.w3.org/TR/webauthn-3/#sctn-registering-a-new-credential and
//! `#sctn-verifying-assertion`: challenge, origin, relying party hash, flags, signature, counter.

use axum::{
    extract::{ConnectInfo, Path, State},
    http::{header, HeaderMap},
    Json,
};
use axum_extra::extract::CookieJar;
use base64ct::{Base64UrlUnpadded, Encoding};
use chrono::{DateTime, Utc};
use ciborium::Value as Cbor;
use p256::ecdsa::{signature::Verifier, Signature, VerifyingKey};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::net::SocketAddr;
use uuid::Uuid;

use crate::{
    auth::{verify_password_bounded, CurrentUser, User},
    error::{AppError, AppResult},
    throttle, AppState,
};

const MAX_PASSKEYS: i64 = 10;
const FLAG_UP: u8 = 0x01;
const FLAG_UV: u8 = 0x04;
const FLAG_BE: u8 = 0x08;
const FLAG_BS: u8 = 0x10;
const FLAG_AT: u8 = 0x40;
/// COSE: key type EC2, curve P-256, algorithm ES256
const COSE_ES256: i128 = -7;

fn b64(b: &[u8]) -> String {
    Base64UrlUnpadded::encode_string(b)
}
fn unb64(s: &str) -> Option<Vec<u8>> {
    Base64UrlUnpadded::decode_vec(s).ok()
}

// ---------- which site this is ----------

/// The `Origin` of the request and the relying party id (its host). The origin must be one the site is configured for
/// (PUBLIC_ORIGIN, a list), so a page on another site can never start a ceremony for this one. A passkey belongs to a
/// host name: IP addresses can't be used.
fn relying_party(state: &AppState, headers: &HeaderMap) -> AppResult<(String, String)> {
    let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()).map(|o| o.trim_end_matches('/')).unwrap_or("");
    if origin.is_empty() || !state.config.origins().iter().any(|o| o == origin) {
        return Err(AppError::BadRequest("passkey_origin"));
    }
    let host = host_of(origin).ok_or(AppError::BadRequest("passkey_origin"))?;
    if host.parse::<std::net::IpAddr>().is_ok() || host.starts_with('[') {
        return Err(AppError::BadRequest("passkey_ip_address"));
    }
    Ok((origin.to_string(), host))
}

/// "https://kanb.example.com:8443" -> "kanb.example.com"
fn host_of(origin: &str) -> Option<String> {
    let rest = origin.split_once("://")?.1;
    let authority = rest.split('/').next()?;
    if authority.starts_with('[') {
        return Some(authority.to_string());
    }
    let host = authority.split(':').next()?;
    (!host.is_empty()).then(|| host.to_ascii_lowercase())
}

// ---------- the checks (no database: unit tested below) ----------

/// What the browser reports about the ceremony. The challenge, the kind of ceremony and the page it ran on must be ours.
fn check_client_data(json: &[u8], kind: &str, challenge: &[u8], origin: &str) -> Result<(), &'static str> {
    let v: Value = serde_json::from_slice(json).map_err(|_| "client data is not JSON")?;
    if v["type"] != kind {
        return Err("wrong ceremony type");
    }
    if v["challenge"].as_str().and_then(unb64).as_deref() != Some(challenge) {
        return Err("challenge differs");
    }
    if v["origin"] != origin {
        return Err("origin differs");
    }
    // a frame on another site asking on this site's behalf
    if v["crossOrigin"] == true {
        return Err("cross-origin");
    }
    Ok(())
}

struct AuthData {
    rp_id_hash: [u8; 32],
    flags: u8,
    sign_count: u32,
    /// (credential id, public key as an uncompressed SEC1 point); only in a registration
    credential: Option<(Vec<u8>, Vec<u8>)>,
}

fn parse_auth_data(b: &[u8], registration: bool) -> Result<AuthData, &'static str> {
    if b.len() < 37 {
        return Err("authenticator data too short");
    }
    let mut rp_id_hash = [0u8; 32];
    rp_id_hash.copy_from_slice(&b[..32]);
    let flags = b[32];
    let sign_count = u32::from_be_bytes([b[33], b[34], b[35], b[36]]);
    let mut out = AuthData { rp_id_hash, flags, sign_count, credential: None };
    if registration {
        if flags & FLAG_AT == 0 || b.len() < 55 {
            return Err("no credential in the registration");
        }
        // 16 bytes AAGUID, 2 bytes id length, the id, then the public key as COSE (CBOR)
        let id_len = u16::from_be_bytes([b[53], b[54]]) as usize;
        if id_len == 0 || id_len > 1023 || b.len() < 55 + id_len {
            return Err("bad credential id");
        }
        let id = b[55..55 + id_len].to_vec();
        let mut cur = std::io::Cursor::new(&b[55 + id_len..]);
        let key: Cbor = ciborium::de::from_reader(&mut cur).map_err(|_| "public key is not CBOR")?;
        out.credential = Some((id, cose_to_sec1(&key)?));
    }
    Ok(out)
}

fn int(v: &Cbor) -> Option<i128> {
    if let Cbor::Integer(i) = v {
        Some(i128::from(*i))
    } else {
        None
    }
}

/// A COSE EC2 / P-256 / ES256 key as an uncompressed SEC1 point, checked to be a real point on the curve.
fn cose_to_sec1(key: &Cbor) -> Result<Vec<u8>, &'static str> {
    let Cbor::Map(m) = key else { return Err("public key is not a map") };
    let get = |k: i128| m.iter().find(|(n, _)| int(n) == Some(k)).map(|(_, v)| v);
    if get(1).and_then(int) != Some(2) || get(3).and_then(int) != Some(COSE_ES256) || get(-1).and_then(int) != Some(1) {
        return Err("only ES256 (P-256) keys are supported");
    }
    let (Some(Cbor::Bytes(x)), Some(Cbor::Bytes(y))) = (get(-2), get(-3)) else { return Err("public key without coordinates") };
    if x.len() != 32 || y.len() != 32 {
        return Err("bad coordinates");
    }
    let mut sec1 = vec![4u8];
    sec1.extend_from_slice(x);
    sec1.extend_from_slice(y);
    VerifyingKey::from_sec1_bytes(&sec1).map_err(|_| "not a point on the curve")?;
    Ok(sec1)
}

pub struct NewCredential {
    pub id: Vec<u8>,
    pub public_key: Vec<u8>,
    pub sign_count: u32,
    pub backup_eligible: bool,
}

/// Step 2 of adding a passkey: what the device made, checked against the challenge we issued.
pub fn verify_registration(
    attestation_object: &[u8],
    client_data: &[u8],
    challenge: &[u8],
    origin: &str,
    rp_id: &str,
    claimed_id: &[u8],
) -> Result<NewCredential, &'static str> {
    check_client_data(client_data, "webauthn.create", challenge, origin)?;
    let att: Cbor = ciborium::de::from_reader(attestation_object).map_err(|_| "attestation is not CBOR")?;
    let Cbor::Map(m) = att else { return Err("attestation is not a map") };
    let Some(Cbor::Bytes(auth)) = m.iter().find(|(k, _)| matches!(k, Cbor::Text(t) if t == "authData")).map(|(_, v)| v) else {
        return Err("no authData");
    };
    let a = parse_auth_data(auth, true)?;
    if a.rp_id_hash[..] != Sha256::digest(rp_id.as_bytes())[..] {
        return Err("made for another site");
    }
    if a.flags & FLAG_UP == 0 || a.flags & FLAG_UV == 0 {
        return Err("the person was not verified");
    }
    // a passkey that says it is backed up must also say it can be
    if a.flags & FLAG_BS != 0 && a.flags & FLAG_BE == 0 {
        return Err("inconsistent backup flags");
    }
    let (id, public_key) = a.credential.ok_or("no credential")?;
    if id != claimed_id {
        return Err("credential id differs");
    }
    Ok(NewCredential { id, public_key, sign_count: a.sign_count, backup_eligible: a.flags & FLAG_BE != 0 })
}

pub struct Assertion {
    pub sign_count: u32,
}

/// Step 2 of signing in: the device's signature over our challenge, checked against the stored public key.
#[allow(clippy::too_many_arguments)]
pub fn verify_assertion(
    authenticator_data: &[u8],
    client_data: &[u8],
    signature: &[u8],
    challenge: &[u8],
    origin: &str,
    rp_id: &str,
    public_key: &[u8],
    stored_count: u32,
) -> Result<Assertion, &'static str> {
    check_client_data(client_data, "webauthn.get", challenge, origin)?;
    let a = parse_auth_data(authenticator_data, false)?;
    if a.rp_id_hash[..] != Sha256::digest(rp_id.as_bytes())[..] {
        return Err("made for another site");
    }
    if a.flags & FLAG_UP == 0 || a.flags & FLAG_UV == 0 {
        return Err("the person was not verified");
    }
    // the signature covers the authenticator data and the hash of the client data
    let mut signed = authenticator_data.to_vec();
    signed.extend_from_slice(&Sha256::digest(client_data));
    let key = VerifyingKey::from_sec1_bytes(public_key).map_err(|_| "stored key is broken")?;
    let sig = Signature::from_der(signature).map_err(|_| "signature is not DER")?;
    let sig = sig.normalize_s().unwrap_or(sig);
    key.verify(&signed, &sig).map_err(|_| "signature does not match")?;
    // a counter that did not go up means the passkey was copied; synced passkeys stay at 0 (and 0 -> 0 is fine)
    if (stored_count != 0 || a.sign_count != 0) && a.sign_count <= stored_count {
        return Err("counter went backwards");
    }
    Ok(Assertion { sign_count: a.sign_count })
}

// ---------- challenges ----------

async fn new_challenge(state: &AppState, purpose: &str, user: Option<Uuid>, origin: &str) -> AppResult<(Uuid, Vec<u8>)> {
    sqlx::query("DELETE FROM webauthn_challenges WHERE expires_at < now()").execute(&state.db).await?;
    let mut challenge = [0u8; 32];
    getrandom::fill(&mut challenge).map_err(|e| anyhow::anyhow!("random: {e}"))?;
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO webauthn_challenges (id, challenge, purpose, user_id, origin, expires_at) VALUES ($1, $2, $3, $4, $5, now() + interval '5 minutes')")
        .bind(id)
        .bind(&challenge[..])
        .bind(purpose)
        .bind(user)
        .bind(origin)
        .execute(&state.db)
        .await?;
    Ok((id, challenge.to_vec()))
}

/// A challenge can be used once: it is taken (deleted) before anything is checked, so a failed or repeated
/// attempt needs a new one. Returns (challenge, origin it was issued for).
async fn take_challenge(state: &AppState, id: Uuid, purpose: &str, user: Option<Uuid>) -> AppResult<(Vec<u8>, String)> {
    let row: Option<(Vec<u8>, String)> = sqlx::query_as(
        "DELETE FROM webauthn_challenges WHERE id = $1 AND purpose = $2 AND user_id IS NOT DISTINCT FROM $3 AND expires_at > now() RETURNING challenge, origin",
    )
    .bind(id)
    .bind(purpose)
    .bind(user)
    .fetch_optional(&state.db)
    .await?;
    row.ok_or(AppError::BadRequest("passkey_challenge_expired"))
}

// ---------- adding, listing, renaming, removing (signed in) ----------

#[derive(Deserialize)]
pub struct ReauthReq {
    /// the account password, again: someone at an unlocked screen must not be able to add a way in
    password: Option<String>,
}

/// Proves it is the account's owner. Accounts without a password (single sign-on only) were already identified by
/// their provider.
async fn reauthenticate(state: &AppState, u: &User, password: Option<String>) -> AppResult<()> {
    let (hash,): (Option<String>,) = sqlx::query_as("SELECT password_hash FROM users WHERE id = $1").bind(u.id).fetch_one(&state.db).await?;
    let Some(hash) = hash else { return Ok(()) };
    let key = format!("reauth:{}", u.id);
    state.throttle.check(&key, throttle::CODE_ACCOUNT)?;
    if verify_password_bounded(password.unwrap_or_default(), hash).await? {
        state.throttle.clear(&key);
        return Ok(());
    }
    state.throttle.hit(&key, throttle::CODE_ACCOUNT);
    Err(AppError::BadRequest("invalid_credentials"))
}

pub async fn list(State(state): State<AppState>, CurrentUser(u): CurrentUser) -> AppResult<Json<Value>> {
    let rows: Vec<(Uuid, String, bool, DateTime<Utc>, Option<DateTime<Utc>>)> =
        sqlx::query_as("SELECT id, name, backup_eligible, created_at, last_used_at FROM passkeys WHERE user_id = $1 ORDER BY created_at")
            .bind(u.id)
            .fetch_all(&state.db)
            .await?;
    Ok(Json(Value::Array(
        rows.into_iter()
            .map(|(id, name, synced, created_at, last_used_at)| json!({ "id": id, "name": name, "synced": synced, "created_at": created_at, "last_used_at": last_used_at }))
            .collect(),
    )))
}

/// Step 1 of adding a passkey: the options for `navigator.credentials.create()`.
pub async fn register_options(
    State(state): State<AppState>,
    headers: HeaderMap,
    CurrentUser(u): CurrentUser,
    Json(r): Json<ReauthReq>,
) -> AppResult<Json<Value>> {
    let (origin, rp_id) = relying_party(&state, &headers)?;
    reauthenticate(&state, &u, r.password).await?;
    let (count,): (i64,) = sqlx::query_as("SELECT count(*) FROM passkeys WHERE user_id = $1").bind(u.id).fetch_one(&state.db).await?;
    if count >= MAX_PASSKEYS {
        return Err(AppError::BadRequest("too_many_passkeys"));
    }
    let (id, challenge) = new_challenge(&state, "register", Some(u.id), &origin).await?;
    // the ones this account already has, so the device doesn't make a second one
    let have: Vec<(Vec<u8>,)> = sqlx::query_as("SELECT credential_id FROM passkeys WHERE user_id = $1").bind(u.id).fetch_all(&state.db).await?;
    Ok(Json(json!({
        "challenge_id": id,
        "options": {
            "rp": { "id": rp_id, "name": "Kanb" },
            "user": { "id": b64(u.id.as_bytes()), "name": u.username, "displayName": u.display_name },
            "challenge": b64(&challenge),
            "pubKeyCredParams": [{ "type": "public-key", "alg": COSE_ES256 }],
            "timeout": 300_000,
            "attestation": "none",
            // a discoverable credential (so signing in needs no username) that the person must unlock
            "authenticatorSelection": { "residentKey": "required", "requireResidentKey": true, "userVerification": "required" },
            "excludeCredentials": have.iter().map(|(c,)| json!({ "type": "public-key", "id": b64(c) })).collect::<Vec<_>>(),
        }
    })))
}

#[derive(Deserialize)]
pub struct RegisterReq {
    challenge_id: Uuid,
    name: Option<String>,
    id: String,
    response: RegisterResponse,
}
#[derive(Deserialize)]
struct RegisterResponse {
    #[serde(rename = "clientDataJSON")]
    client_data_json: String,
    #[serde(rename = "attestationObject")]
    attestation_object: String,
}

fn clean_name(name: Option<&str>, fallback: &str) -> String {
    let n: String = name.unwrap_or("").split_whitespace().collect::<Vec<_>>().join(" ").chars().take(60).collect();
    if n.is_empty() { fallback.to_string() } else { n }
}

/// Step 2 of adding a passkey: the device's answer.
pub async fn register_finish(
    State(state): State<AppState>,
    crate::audit::ClientIp(ip): crate::audit::ClientIp,
    CurrentUser(u): CurrentUser,
    Json(r): Json<RegisterReq>,
) -> AppResult<Json<Value>> {
    let (challenge, origin) = take_challenge(&state, r.challenge_id, "register", Some(u.id)).await?;
    let rp_id = host_of(&origin).ok_or(AppError::BadRequest("passkey_origin"))?;
    let bad = |why: &str| {
        tracing::warn!(user = %u.username, why, "passkey registration refused");
        AppError::BadRequest("passkey_invalid")
    };
    let (Some(client_data), Some(att), Some(raw_id)) = (unb64(&r.response.client_data_json), unb64(&r.response.attestation_object), unb64(&r.id)) else {
        return Err(bad("not base64url"));
    };
    let cred = verify_registration(&att, &client_data, &challenge, &origin, &rp_id, &raw_id).map_err(bad)?;
    let (count,): (i64,) = sqlx::query_as("SELECT count(*) FROM passkeys WHERE user_id = $1").bind(u.id).fetch_one(&state.db).await?;
    if count >= MAX_PASSKEYS {
        return Err(AppError::BadRequest("too_many_passkeys"));
    }
    let name = clean_name(r.name.as_deref(), "Passkey");
    let id = Uuid::now_v7();
    let inserted = sqlx::query(
        "INSERT INTO passkeys (id, user_id, credential_id, public_key, sign_count, name, rp_id, backup_eligible) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (credential_id) DO NOTHING",
    )
    .bind(id)
    .bind(u.id)
    .bind(&cred.id)
    .bind(&cred.public_key)
    .bind(i64::from(cred.sign_count))
    .bind(&name)
    .bind(&rp_id)
    .bind(cred.backup_eligible)
    .execute(&state.db)
    .await?;
    if inserted.rows_affected() == 0 {
        return Err(AppError::Conflict("passkey_exists"));
    }
    crate::audit::log(&state, Some(u.id), "passkey_added", Some(u.id), ip.as_deref(), json!({ "name": name })).await;
    Ok(Json(json!({ "id": id, "name": name })))
}

#[derive(Deserialize)]
pub struct RenameReq {
    name: String,
}

pub async fn rename(State(state): State<AppState>, CurrentUser(u): CurrentUser, Path(id): Path<Uuid>, Json(r): Json<RenameReq>) -> AppResult<Json<Value>> {
    let name = clean_name(Some(&r.name), "");
    if name.is_empty() {
        return Err(AppError::BadRequest("name_required"));
    }
    let done = sqlx::query("UPDATE passkeys SET name = $3 WHERE id = $1 AND user_id = $2").bind(id).bind(u.id).bind(&name).execute(&state.db).await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(json!({ "ok": true })))
}

pub async fn remove(
    State(state): State<AppState>,
    crate::audit::ClientIp(ip): crate::audit::ClientIp,
    CurrentUser(u): CurrentUser,
    Path(id): Path<Uuid>,
    Json(r): Json<ReauthReq>,
) -> AppResult<Json<Value>> {
    reauthenticate(&state, &u, r.password).await?;
    let gone: Option<(String,)> = sqlx::query_as("DELETE FROM passkeys WHERE id = $1 AND user_id = $2 RETURNING name").bind(id).bind(u.id).fetch_optional(&state.db).await?;
    let (name,) = gone.ok_or(AppError::NotFound)?;
    crate::audit::log(&state, Some(u.id), "passkey_removed", Some(u.id), ip.as_deref(), json!({ "name": name })).await;
    Ok(Json(json!({ "ok": true })))
}

/// For an admin resetting someone's two-factor sign-in: a passkey is two factors in one, so it goes too.
pub async fn clear(state: &AppState, user_id: Uuid) -> AppResult<()> {
    sqlx::query("DELETE FROM passkeys WHERE user_id = $1").bind(user_id).execute(&state.db).await?;
    Ok(())
}

// ---------- signing in (public) ----------

/// Step 1 of signing in: the options for `navigator.credentials.get()`. No username: the device offers the passkeys it
/// has for this site, so the answer is the same whoever asks.
pub async fn login_options(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let (origin, rp_id) = relying_party(&state, &headers)?;
    // every call counts: this endpoint writes a row
    let ip = throttle::ip_key("passkey", throttle::client_ip(peer, &headers, state.config.trust_proxy));
    state.throttle.check(&ip, throttle::PASSKEY_START_IP)?;
    state.throttle.hit(&ip, throttle::PASSKEY_START_IP);
    let (id, challenge) = new_challenge(&state, "login", None, &origin).await?;
    Ok(Json(json!({
        "challenge_id": id,
        "options": { "challenge": b64(&challenge), "rpId": rp_id, "timeout": 300_000, "userVerification": "required", "allowCredentials": [] }
    })))
}

#[derive(Deserialize)]
pub struct LoginReq {
    challenge_id: Uuid,
    id: String,
    response: LoginResponse,
}
#[derive(Deserialize)]
struct LoginResponse {
    #[serde(rename = "clientDataJSON")]
    client_data_json: String,
    #[serde(rename = "authenticatorData")]
    authenticator_data: String,
    signature: String,
    #[serde(rename = "userHandle")]
    user_handle: Option<String>,
}

type PasskeyRow = (Uuid, Uuid, Vec<u8>, i64, String, bool, bool, Option<String>, bool);

/// Step 2 of signing in: the device's signature. A session like any other sign-in, except it skips the
/// authenticator-code step (the passkey was unlocked on the device: possession and fingerprint/PIN).
pub async fn login_finish(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(r): Json<LoginReq>,
) -> AppResult<(CookieJar, Json<Value>)> {
    let client = throttle::client_ip(peer, &headers, state.config.trust_proxy);
    let ip = throttle::ip_key("passkey-fail", client);
    state.throttle.check(&ip, throttle::PASSKEY_FAIL_IP)?;
    let client = client.to_string();
    // every refusal looks the same from outside; the reason goes to the log
    let fail = |why: &str| {
        state.throttle.hit(&ip, throttle::PASSKEY_FAIL_IP);
        tracing::warn!(why, "failed passkey sign-in");
        crate::metrics::sign_in("failed");
        AppError::SignInFailed("passkey_failed")
    };
    let (challenge, origin) = take_challenge(&state, r.challenge_id, "login", None).await?;
    let rp_id = host_of(&origin).ok_or_else(|| fail("origin"))?;
    let (Some(client_data), Some(auth_data), Some(signature), Some(raw_id)) = (
        unb64(&r.response.client_data_json),
        unb64(&r.response.authenticator_data),
        unb64(&r.response.signature),
        unb64(&r.id),
    ) else {
        return Err(fail("not base64url"));
    };
    // one account's passkeys can't be guessed at: counted per credential as well
    let cred_key = format!("passkey-cred:{}", b64(&raw_id));
    state.throttle.check(&cred_key, throttle::CODE_ACCOUNT)?;
    let row: Option<PasskeyRow> = sqlx::query_as(
        "SELECT p.id, p.user_id, p.public_key, p.sign_count, p.rp_id, u.is_active, u.is_super_admin, u.signup, u.password_hash IS NOT NULL
         FROM passkeys p JOIN users u ON u.id = p.user_id WHERE p.credential_id = $1 AND u.deleted_at IS NULL",
    )
    .bind(&raw_id)
    .fetch_optional(&state.db)
    .await?;
    let Some((passkey_id, user_id, public_key, stored_count, passkey_rp, active, super_admin, signup, _)) = row else {
        state.throttle.hit(&cred_key, throttle::CODE_ACCOUNT);
        return Err(fail("unknown credential"));
    };
    let wrong = |why: &str| {
        state.throttle.hit(&cred_key, throttle::CODE_ACCOUNT);
        fail(why)
    };
    // the passkey was made for this host, and says whose it is (a discoverable credential carries the user handle)
    if passkey_rp != rp_id {
        return Err(wrong("made for another host"));
    }
    if r.response.user_handle.as_deref().and_then(unb64).as_deref() != Some(user_id.as_bytes().as_slice()) {
        return Err(wrong("user handle differs"));
    }
    let stored = u32::try_from(stored_count).unwrap_or(u32::MAX);
    let ok = match verify_assertion(&auth_data, &client_data, &signature, &challenge, &origin, &rp_id, &public_key, stored) {
        Ok(a) => a,
        Err(why) => {
            if why == "counter went backwards" {
                crate::audit::log(&state, None, "passkey_clone_suspected", Some(user_id), Some(&client), json!({})).await;
            }
            crate::audit::log(&state, None, "sign_in_failed", Some(user_id), Some(&client), json!({ "method": "passkey" })).await;
            return Err(wrong(why));
        }
    };
    state.throttle.clear(&cred_key);
    // the same rules as after a correct password
    if !active {
        return Err(wrong("deactivated account"));
    }
    crate::auth::check_may_sign_in(&state, signup.as_deref(), super_admin).await?;
    sqlx::query("UPDATE passkeys SET sign_count = $2, last_used_at = now() WHERE id = $1").bind(passkey_id).bind(i64::from(ok.sign_count)).execute(&state.db).await?;
    let (jar, Json(mut user)) = crate::auth::start_session(&state, user_id, &headers, jar, Some(&client), "passkey").await?;
    // a passkey was two factors already: the app must not send this session to "set up two-factor"
    user.require_2fa = false;
    Ok((jar, Json(serde_json::to_value(user).map_err(|e| anyhow::anyhow!(e))?)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use p256::ecdsa::{signature::Signer, SigningKey};

    const ORIGIN: &str = "https://kanb.example.com";
    const RP: &str = "kanb.example.com";

    /// A software authenticator: makes registrations and assertions the way a device would.
    struct Device {
        key: SigningKey,
        id: Vec<u8>,
    }
    impl Device {
        fn new() -> Self {
            let mut seed = [0u8; 32];
            getrandom::fill(&mut seed).unwrap();
            Device { key: SigningKey::from_slice(&seed).unwrap(), id: (1..=32).collect() }
        }
        fn cose(&self) -> Vec<u8> {
            let point = self.key.verifying_key().to_encoded_point(false);
            let map = Cbor::Map(vec![
                (Cbor::Integer(1.into()), Cbor::Integer(2.into())),
                (Cbor::Integer(3.into()), Cbor::Integer((-7).into())),
                (Cbor::Integer((-1).into()), Cbor::Integer(1.into())),
                (Cbor::Integer((-2).into()), Cbor::Bytes(point.x().unwrap().to_vec())),
                (Cbor::Integer((-3).into()), Cbor::Bytes(point.y().unwrap().to_vec())),
            ]);
            let mut out = vec![];
            ciborium::ser::into_writer(&map, &mut out).unwrap();
            out
        }
        fn auth_data(&self, rp: &str, flags: u8, count: u32, with_key: bool) -> Vec<u8> {
            let mut a = Sha256::digest(rp.as_bytes()).to_vec();
            a.push(flags);
            a.extend_from_slice(&count.to_be_bytes());
            if with_key {
                a.extend_from_slice(&[0u8; 16]);
                a.extend_from_slice(&(self.id.len() as u16).to_be_bytes());
                a.extend_from_slice(&self.id);
                a.extend_from_slice(&self.cose());
            }
            a
        }
        fn client_data(kind: &str, challenge: &[u8], origin: &str) -> Vec<u8> {
            json!({ "type": kind, "challenge": b64(challenge), "origin": origin, "crossOrigin": false }).to_string().into_bytes()
        }
        fn attestation(auth: &[u8]) -> Vec<u8> {
            let m = Cbor::Map(vec![
                (Cbor::Text("fmt".into()), Cbor::Text("none".into())),
                (Cbor::Text("attStmt".into()), Cbor::Map(vec![])),
                (Cbor::Text("authData".into()), Cbor::Bytes(auth.to_vec())),
            ]);
            let mut out = vec![];
            ciborium::ser::into_writer(&m, &mut out).unwrap();
            out
        }
        fn sign(&self, auth: &[u8], client_data: &[u8]) -> Vec<u8> {
            let mut msg = auth.to_vec();
            msg.extend_from_slice(&Sha256::digest(client_data));
            let sig: Signature = self.key.sign(&msg);
            sig.to_der().as_bytes().to_vec()
        }
    }

    const CH: [u8; 32] = [7u8; 32];
    const UPUV: u8 = FLAG_UP | FLAG_UV;

    fn registered(d: &Device) -> NewCredential {
        let auth = d.auth_data(RP, UPUV | FLAG_AT, 0, true);
        verify_registration(&Device::attestation(&auth), &Device::client_data("webauthn.create", &CH, ORIGIN), &CH, ORIGIN, RP, &d.id).unwrap()
    }

    #[test]
    fn registration_and_sign_in_round_trip() {
        let d = Device::new();
        let c = registered(&d);
        assert_eq!(c.id, d.id);
        assert_eq!(c.public_key.len(), 65);
        assert!(!c.backup_eligible);
        let auth = d.auth_data(RP, UPUV, 5, false);
        let cd = Device::client_data("webauthn.get", &CH, ORIGIN);
        let sig = d.sign(&auth, &cd);
        assert_eq!(verify_assertion(&auth, &cd, &sig, &CH, ORIGIN, RP, &c.public_key, 4).unwrap().sign_count, 5);
    }

    #[test]
    fn registration_refuses_what_it_should() {
        let d = Device::new();
        let ok_cd = Device::client_data("webauthn.create", &CH, ORIGIN);
        let auth = d.auth_data(RP, UPUV | FLAG_AT, 0, true);
        let att = Device::attestation(&auth);
        let go = |att: &[u8], cd: &[u8], ch: &[u8], origin: &str, rp: &str, id: &[u8]| verify_registration(att, cd, ch, origin, rp, id).err();
        assert_eq!(go(&att, &ok_cd, &CH, ORIGIN, RP, &d.id), None);
        assert_eq!(go(&att, &ok_cd, &[8u8; 32], ORIGIN, RP, &d.id), Some("challenge differs"));
        assert_eq!(go(&att, &ok_cd, &CH, "https://evil.example", RP, &d.id), Some("origin differs"));
        assert_eq!(go(&att, &Device::client_data("webauthn.get", &CH, ORIGIN), &CH, ORIGIN, RP, &d.id), Some("wrong ceremony type"));
        assert_eq!(go(&att, &ok_cd, &CH, ORIGIN, "other.example.com", &d.id), Some("made for another site"));
        assert_eq!(go(&att, &ok_cd, &CH, ORIGIN, RP, &[9u8; 32]), Some("credential id differs"));
        // not unlocked on the device
        let no_uv = Device::attestation(&d.auth_data(RP, FLAG_UP | FLAG_AT, 0, true));
        assert_eq!(go(&no_uv, &ok_cd, &CH, ORIGIN, RP, &d.id), Some("the person was not verified"));
        let no_up = Device::attestation(&d.auth_data(RP, FLAG_UV | FLAG_AT, 0, true));
        assert_eq!(go(&no_up, &ok_cd, &CH, ORIGIN, RP, &d.id), Some("the person was not verified"));
        // no credential in it
        let none = Device::attestation(&d.auth_data(RP, UPUV, 0, false));
        assert!(go(&none, &ok_cd, &CH, ORIGIN, RP, &d.id).is_some());
        // backed up but not backup-eligible is inconsistent
        let bad = Device::attestation(&d.auth_data(RP, UPUV | FLAG_AT | FLAG_BS, 0, true));
        assert_eq!(go(&bad, &ok_cd, &CH, ORIGIN, RP, &d.id), Some("inconsistent backup flags"));
        // synced passkeys say they can be backed up
        let synced = Device::attestation(&d.auth_data(RP, UPUV | FLAG_AT | FLAG_BE | FLAG_BS, 0, true));
        assert!(verify_registration(&synced, &ok_cd, &CH, ORIGIN, RP, &d.id).unwrap().backup_eligible);
        // cross-origin frames and garbage
        let cross = json!({ "type": "webauthn.create", "challenge": b64(&CH), "origin": ORIGIN, "crossOrigin": true }).to_string().into_bytes();
        assert_eq!(go(&att, &cross, &CH, ORIGIN, RP, &d.id), Some("cross-origin"));
        assert!(go(b"\xff\xff", &ok_cd, &CH, ORIGIN, RP, &d.id).is_some());
        assert!(go(&att, b"not json", &CH, ORIGIN, RP, &d.id).is_some());
    }

    #[test]
    fn only_es256_keys_are_taken() {
        let d = Device::new();
        let mut cose: Cbor = ciborium::de::from_reader(&d.cose()[..]).unwrap();
        if let Cbor::Map(m) = &mut cose {
            for (k, v) in m.iter_mut() {
                if int(k) == Some(3) {
                    *v = Cbor::Integer((-257).into()); // RS256
                }
            }
        }
        assert!(cose_to_sec1(&cose).is_err());
        // a point that is not on the curve
        let mut off = d.cose();
        let n = off.len();
        off[n - 1] ^= 0x55;
        let key: Cbor = ciborium::de::from_reader(&off[..]).unwrap();
        assert_eq!(cose_to_sec1(&key), Err("not a point on the curve"));
    }

    #[test]
    fn sign_in_refuses_what_it_should() {
        let d = Device::new();
        let c = registered(&d);
        let cd = Device::client_data("webauthn.get", &CH, ORIGIN);
        let auth = d.auth_data(RP, UPUV, 1, false);
        let sig = d.sign(&auth, &cd);
        let go = |auth: &[u8], cd: &[u8], sig: &[u8], ch: &[u8], origin: &str, rp: &str, key: &[u8], stored: u32| {
            verify_assertion(auth, cd, sig, ch, origin, rp, key, stored).err()
        };
        assert_eq!(go(&auth, &cd, &sig, &CH, ORIGIN, RP, &c.public_key, 0), None);
        // another device's key
        let other = registered(&Device::new());
        assert_eq!(go(&auth, &cd, &sig, &CH, ORIGIN, RP, &other.public_key, 0), Some("signature does not match"));
        // the authenticator data or the client data changed after signing
        let auth2 = d.auth_data(RP, UPUV, 2, false);
        assert_eq!(go(&auth2, &cd, &sig, &CH, ORIGIN, RP, &c.public_key, 0), Some("signature does not match"));
        let cd2 = Device::client_data("webauthn.get", &CH, "https://kanb.example.com ");
        assert_eq!(go(&auth, &cd2, &sig, &CH, ORIGIN, RP, &c.public_key, 0), Some("origin differs"));
        // wrong challenge (a replay of an older ceremony), origin, site, type
        assert_eq!(go(&auth, &cd, &sig, &[1u8; 32], ORIGIN, RP, &c.public_key, 0), Some("challenge differs"));
        assert_eq!(go(&auth, &cd, &sig, &CH, "https://evil.example", RP, &c.public_key, 0), Some("origin differs"));
        assert_eq!(go(&auth, &cd, &sig, &CH, ORIGIN, "evil.example", &c.public_key, 0), Some("made for another site"));
        let create_cd = Device::client_data("webauthn.create", &CH, ORIGIN);
        assert_eq!(go(&auth, &create_cd, &d.sign(&auth, &create_cd), &CH, ORIGIN, RP, &c.public_key, 0), Some("wrong ceremony type"));
        // not unlocked on the device
        let a_nouv = d.auth_data(RP, FLAG_UP, 1, false);
        assert_eq!(go(&a_nouv, &cd, &d.sign(&a_nouv, &cd), &CH, ORIGIN, RP, &c.public_key, 0), Some("the person was not verified"));
        // garbage
        assert!(go(&auth[..10], &cd, &sig, &CH, ORIGIN, RP, &c.public_key, 0).is_some());
        assert!(go(&auth, &cd, b"nope", &CH, ORIGIN, RP, &c.public_key, 0).is_some());
        assert!(go(&auth, &cd, &sig, &CH, ORIGIN, RP, &[1, 2, 3], 0).is_some());
    }

    #[test]
    fn the_counter_catches_a_copied_passkey() {
        let d = Device::new();
        let c = registered(&d);
        let cd = Device::client_data("webauthn.get", &CH, ORIGIN);
        let at = |count: u32, stored: u32| {
            let auth = d.auth_data(RP, UPUV, count, false);
            verify_assertion(&auth, &cd, &d.sign(&auth, &cd), &CH, ORIGIN, RP, &c.public_key, stored).map(|a| a.sign_count)
        };
        assert_eq!(at(0, 0), Ok(0), "synced passkeys keep 0");
        assert_eq!(at(6, 5), Ok(6));
        assert_eq!(at(5, 5), Err("counter went backwards"));
        assert_eq!(at(3, 5), Err("counter went backwards"));
        assert_eq!(at(0, 5), Err("counter went backwards"));
    }

    #[test]
    fn hosts_and_origins() {
        assert_eq!(host_of("https://Kanb.Example.com:8443").as_deref(), Some("kanb.example.com"));
        assert_eq!(host_of("http://localhost:5173").as_deref(), Some("localhost"));
        assert_eq!(host_of("https://kanb.example.com/").as_deref(), Some("kanb.example.com"));
        assert_eq!(host_of("nonsense"), None);
    }
}
