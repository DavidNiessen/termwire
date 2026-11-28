// SPDX-License-Identifier: GPL-3.0-or-later
//! TPM backend tests.
//!
//! * Command buffers are compared byte for byte with vectors assembled by hand from
//!   *TPM 2.0 Library Part 2* (structures) and *Part 3* (commands); every field is
//!   annotated.
//! * Response parsing is tested with well-formed, error and malformed responses.
//! * The backend runs end to end against [`FakeTpm`], a small TPM simulator that parses
//!   the commands strictly and signs with a software P-256 key.
//! * `real_tpm_roundtrip` (ignored) runs against a real TPM on Linux.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use p256::ecdsa::SigningKey;
use p256::ecdsa::signature::Verifier as _;
use p256::ecdsa::signature::hazmat::PrehashSigner as _;
use p256::elliptic_curve::sec1::ToSec1Point as _;

use super::marshal::*;
use super::*;
use crate::platform::PlatformSigner;
use crate::signer::HardwareSigner as _;
use sha2::Digest as _;

/// The 9-byte password session with an empty password, preceded by its size.
const EMPTY_PW_SESSION: [u8; 13] = [
    0x00, 0x00, 0x00, 0x09, // authorizationSize = 9
    0x40, 0x00, 0x00, 0x09, // sessionHandle = TPM_RS_PW
    0x00, 0x00, // nonceCaller: empty
    0x00, // sessionAttributes
    0x00, 0x00, // hmac (password): empty
];

fn hex(s: &str) -> Vec<u8> {
    let s: String = s.chars().filter(char::is_ascii_hexdigit).collect();
    ::hex::decode(s).unwrap()
}

// --- Command vectors -----------------------------------------------------------------

#[test]
fn get_capability_matches_known_vector() {
    // The well-known "read TPM_PT_MANUFACTURER" command.
    assert_eq!(
        get_capability(TPM_CAP_TPM_PROPERTIES, 0x105),
        hex("8001 00000016 0000017a 00000006 00000105 00000001")
    );
    assert_eq!(
        get_capability(TPM_CAP_ECC_CURVES, 3),
        hex("8001 00000016 0000017a 00000008 00000003 00000001")
    );
}

#[test]
fn flush_context_vector() {
    // flushHandle is a parameter, not a handle; no sessions.
    assert_eq!(
        flush_context(0x8000_0000),
        hex("8001 0000000e 00000165 80000000")
    );
}

#[test]
fn templates_match_spec_layout() {
    let srk = hex("0023 000b 00030472 0000 \
         0006 0080 0043 \
         0010 0003 0010 \
         0020 0000000000000000000000000000000000000000000000000000000000000000 \
         0020 0000000000000000000000000000000000000000000000000000000000000000");
    assert_eq!(srk_template(), srk);
    assert_eq!(srk_template().len(), 90);
    assert_eq!(SRK_ATTRIBUTES, 0x0003_0472);

    let key = hex("0023 000b 00040472 0000 0010 0018 000b 0003 0010 0000 0000");
    assert_eq!(signing_key_template(), key);
    assert_eq!(SIGNING_KEY_ATTRIBUTES, 0x0004_0472);
}

#[test]
fn create_primary_vector() {
    let mut expected = hex("8002 00000083 00000131 40000001");
    expected.extend_from_slice(&EMPTY_PW_SESSION);
    expected.extend(hex("0004 0000 0000")); // inSensitive: empty userAuth, empty data
    expected.extend(hex("005a")); // inPublic size = 90
    expected.extend(srk_template());
    expected.extend(hex("0000 00000000")); // outsideInfo, creationPCR
    assert_eq!(expected.len(), 0x83);
    assert_eq!(create_primary(&[]).unwrap(), expected);
}

#[test]
fn create_vector() {
    let mut expected = hex("8002 00000041 00000153 80000000");
    expected.extend_from_slice(&EMPTY_PW_SESSION);
    expected.extend(hex("0004 0000 0000"));
    expected.extend(hex("0018"));
    expected.extend(signing_key_template());
    expected.extend(hex("0000 00000000"));
    assert_eq!(expected.len(), 0x41);
    assert_eq!(create(0x8000_0000, &[]).unwrap(), expected);

    // A user auth value goes into inSensitive.userAuth.
    let with_auth = create(0x8000_0000, b"pin").unwrap();
    assert_eq!(&with_auth[27..36], &hex("0007 0003 70696e 0000")[..]);
    assert_eq!(&with_auth[2..6], &[0, 0, 0, 0x44]);
}

#[test]
fn load_vector() {
    let private = hex("0003 aabbcc");
    let public = hex("0002 1122");
    let mut expected = hex("8002 00000024 00000157 80000000");
    expected.extend_from_slice(&EMPTY_PW_SESSION);
    expected.extend(&private);
    expected.extend(&public);
    assert_eq!(expected.len(), 0x24);
    assert_eq!(load(0x8000_0000, &private, &public).unwrap(), expected);
}

#[test]
fn sign_vector() {
    let digest = [0x5a; 32];
    let mut expected = hex("8002 00000049 0000015d 80000001");
    expected.extend_from_slice(&EMPTY_PW_SESSION);
    expected.extend(hex("0020"));
    expected.extend(digest);
    expected.extend(hex("0018 000b")); // inScheme: ECDSA, SHA-256
    expected.extend(hex("8024 40000007 0000")); // TPMT_TK_HASHCHECK: NULL ticket
    assert_eq!(expected.len(), 0x49);
    assert_eq!(sign(0x8000_0001, &[], &digest).unwrap(), expected);

    // A password goes in the clear into the session's hmac field.
    let with_pw = sign(0x8000_0001, b"abc", &digest).unwrap();
    assert_eq!(
        &with_pw[14..30],
        &hex("0000000c 40000009 0000 00 0003 616263")[..]
    );
    assert_eq!(with_pw.len(), 0x49 + 3);
}

// --- Response parsing ----------------------------------------------------------------

#[test]
fn parses_responses_with_and_without_sessions() {
    // GetCapability(TPM_PT_MANUFACTURER) answered by an Intel TPM.
    let rsp = hex("8001 0000001b 00000000 01 00000006 00000001 00000105 494e5443");
    let parsed = parse_response(&rsp, false, 0).unwrap().unwrap();
    assert!(parsed.handles.is_empty());
    assert_eq!(
        parse_tpm_property(parsed.params, 0x105).unwrap(),
        Some(0x494e_5443)
    );
    assert_eq!(
        parse_tpm_property(parsed.params, TPM_PT_FAMILY_INDICATOR).unwrap(),
        None
    );

    // TPM2_Load: handle, parameterSize, name, password session response.
    let rsp = hex("8002 0000001d 00000000 80000001 00000006 0004 deadbeef 0000 01 0000");
    let parsed = parse_response(&rsp, true, 1).unwrap().unwrap();
    assert_eq!(parsed.handles, [0x8000_0001]);
    assert_eq!(parsed.params, &hex("0004 deadbeef")[..]);

    // FlushContext: header only.
    let rsp = hex("8001 0000000a 00000000");
    let parsed = parse_response(&rsp, false, 0).unwrap().unwrap();
    assert!(parsed.params.is_empty());
}

#[test]
fn parses_error_responses() {
    for (rc, base, location, name) in [
        (0x9a2, TPM_RC_BAD_AUTH, RcLocation::Session(1), "BAD_AUTH"),
        (0x98e, TPM_RC_AUTH_FAIL, RcLocation::Session(1), "AUTH_FAIL"),
        (0x18b, TPM_RC_HANDLE, RcLocation::Handle(1), "HANDLE"),
        (
            0x1df,
            TPM_RC_INTEGRITY,
            RcLocation::Parameter(1),
            "INTEGRITY",
        ),
        (0x2c4, 0x084, RcLocation::Parameter(2), "VALUE"),
        (0x0a6, TPM_RC_CURVE, RcLocation::None, "CURVE"),
        (0x921, TPM_RC_LOCKOUT, RcLocation::None, "LOCKOUT"),
        (
            0x902,
            TPM_RC_OBJECT_MEMORY,
            RcLocation::None,
            "OBJECT_MEMORY",
        ),
        (0x101, TPM_RC_FAILURE, RcLocation::None, "FAILURE"),
    ] {
        let mut rsp = hex("8001 0000000a");
        rsp.extend_from_slice(&u32::to_be_bytes(rc));
        let code = parse_response(&rsp, true, 1).unwrap().unwrap_err();
        assert_eq!(code, ResponseCode(rc));
        assert_eq!(code.base(), base, "{rc:#x}");
        assert_eq!(code.location(), location, "{rc:#x}");
        assert_eq!(code.name(), name, "{rc:#x}");
    }
    assert!(ResponseCode(TPM_RC_RETRY).is_retryable());
    assert!(ResponseCode(TPM_RC_YIELDED).is_retryable());
    assert!(ResponseCode(TPM_RC_TESTING).is_retryable());
    assert!(!ResponseCode(TPM_RC_LOCKOUT).is_retryable());
}

#[test]
fn rejects_malformed_responses() {
    let cases: &[(&str, bool, usize)] = &[
        ("", false, 0),
        ("8001 0000", false, 0),
        // responseSize does not match.
        ("8001 0000000b 00000000", false, 0),
        ("8001 00000009 00000000", false, 0),
        // Error responses must not carry a body.
        ("8001 0000000c 000009a2 0000", false, 0),
        // Success with the wrong tag for the command.
        ("8001 0000000e 00000000 80000001", true, 1),
        ("8002 00000013 00000000 00000000 0000 01 0000", false, 0),
        // Missing handle.
        ("8002 00000013 00000000 00000000 0000 01 0000", true, 1),
        // parameterSize larger than the response.
        (
            "8002 00000017 00000000 80000001 000000ff 0000 01 0000",
            true,
            1,
        ),
        // Missing session response, then trailing data.
        ("8002 00000012 00000000 80000001 00000000", true, 1),
        (
            "8002 00000018 00000000 80000001 00000000 0000 01 0000 ff",
            true,
            1,
        ),
    ];
    for (rsp, sessions, handles) in cases {
        let rsp = hex(rsp);
        assert!(
            matches!(
                parse_response(&rsp, *sessions, *handles),
                Err(Error::Malformed { .. })
            ),
            "{rsp:02x?}"
        );
    }
    // A TPM 1.2 answers with TPM_TAG_RSP_COMMAND and TPM_BADTAG.
    assert!(matches!(
        parse_response(&hex("00c4 0000000a 0000001e"), false, 0),
        Err(Error::Unsupported(_))
    ));
}

#[test]
fn parses_signatures_and_public_areas() {
    let mut params = hex("0018 000b 001f");
    params.extend([0x11; 31]); // a short r is left-padded
    params.extend(hex("0021 00")); // a 33-byte s with a leading zero is accepted
    params.extend([0x22; 32]);
    let sig = parse_ecdsa_signature(&params).unwrap();
    assert_eq!(sig[0], 0);
    assert_eq!(&sig[1..32], &[0x11; 31]);
    assert_eq!(&sig[32..], &[0x22; 32]);

    let mut long = hex("0018 000b 0021 01");
    long.extend([0x11; 32]);
    long.extend(hex("0001 01"));
    assert!(parse_ecdsa_signature(&long).is_err());
    assert!(parse_ecdsa_signature(&hex("0014 000b 0001 01 0001 01")).is_err()); // RSASSA
    assert!(parse_ecdsa_signature(&hex("0018 000c 0001 01 0001 01")).is_err()); // SHA-384
    assert!(parse_ecdsa_signature(&hex("0018 000b 0001 01 0001 01 00")).is_err());

    let key = soft_key(3);
    let public = public_area(&key, SIGNING_KEY_ATTRIBUTES);
    let parsed = parse_ecc_public(&public).unwrap();
    assert_eq!(parsed.attributes, SIGNING_KEY_ATTRIBUTES);
    assert_eq!(parsed.curve, TPM_ECC_NIST_P256);
    assert_eq!(parsed.scheme, TPM_ALG_ECDSA);
    assert_eq!(parsed.x.len(), 32);
    // The SRK template parses too (AES symmetric, NULL scheme).
    let mut srk = hex("005a");
    srk.extend(srk_template());
    let parsed = parse_ecc_public(&srk).unwrap();
    assert_eq!(parsed.symmetric, TPM_ALG_AES);
    assert_eq!(parsed.scheme, TPM_ALG_NULL);
    // Outer size mismatch and RSA keys are rejected.
    assert!(parse_ecc_public(&public[..public.len() - 1]).is_err());
    assert!(parse_ecc_public(&hex("0002 0001")).is_err());
}

// --- Key references ------------------------------------------------------------------

#[test]
fn platform_ref_roundtrip_and_validation() {
    let key = soft_key(5);
    let public = public_area(&key, SIGNING_KEY_ATTRIBUTES);
    let private = hex("0004 01020304");
    let stored = StoredKey::new(public.clone(), private.clone()).unwrap();
    let reference = stored.to_platform_ref();
    assert!(reference.starts_with("tpm2:v1:"));
    assert!(
        reference
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '-' | '_'))
    );
    let parsed = StoredKey::from_platform_ref(&reference).unwrap();
    assert_eq!(parsed, stored);
    assert_eq!(parsed.public_key, ssh_public_key(&key));
    assert_eq!(
        format!("{parsed:?}"),
        "StoredKey { public: 90, private: 6, .. }"
    );

    let b64 = |b: &[u8]| URL_SAFE_NO_PAD.encode(b);
    for bad in [
        String::new(),
        "se:1".to_owned(),
        "tpm2:v2:AA:AA".to_owned(),
        format!("tpm2:v1:{}", b64(&public)),
        format!("tpm2:v1:{}:***", b64(&public)),
        format!("tpm2:v1:{}:{}", b64(&public), b64(&hex("0000"))),
        format!("tpm2:v1:{}:{}", b64(&public), b64(&hex("0004 0102"))),
        format!("tpm2:v1:{}:{}", b64(&public[..40]), b64(&private)),
    ] {
        assert!(
            matches!(
                StoredKey::from_platform_ref(&bad),
                Err(Error::Malformed { .. })
            ),
            "{bad}"
        );
    }

    // Keys we would not create are rejected: restricted, decrypt, missing fixedTPM.
    for attributes in [
        SIGNING_KEY_ATTRIBUTES | RESTRICTED,
        SIGNING_KEY_ATTRIBUTES | DECRYPT,
        SIGNING_KEY_ATTRIBUTES & !FIXED_TPM,
        SIGNING_KEY_ATTRIBUTES & !SIGN,
    ] {
        let public = public_area(&key, attributes);
        assert!(StoredKey::new(public, private.clone()).is_err());
    }
    // A point that is not on the curve.
    let mut public = public_area(&key, SIGNING_KEY_ATTRIBUTES);
    let last = public.len() - 1;
    public[last] ^= 1;
    assert!(StoredKey::new(public, private).is_err());
}

// --- Fake TPM ------------------------------------------------------------------------

fn soft_key(seed: u8) -> SigningKey {
    let scalar: [u8; 32] = core::array::from_fn(|i| seed ^ (i as u8 + 1));
    SigningKey::from_bytes(&scalar.into()).unwrap()
}

fn ssh_public_key(key: &SigningKey) -> PublicKey {
    let point = key.verifying_key().as_affine().to_sec1_point(false);
    ecdsa_p256_public_key(point.as_bytes()).unwrap()
}

/// `TPM2B_PUBLIC` of `key` with the signing key parameters and `attributes`.
fn public_area(key: &SigningKey, attributes: u32) -> Vec<u8> {
    let point = key.verifying_key().as_affine().to_sec1_point(false);
    let point = point.as_bytes();
    let mut area = signing_key_template();
    area[4..8].copy_from_slice(&attributes.to_be_bytes());
    area.truncate(area.len() - 4); // drop the empty unique
    area.extend(hex("0020"));
    area.extend(&point[1..33]);
    area.extend(hex("0020"));
    area.extend(&point[33..]);
    let mut out = (area.len() as u16).to_be_bytes().to_vec();
    out.extend(area);
    out
}

fn creation_outputs() -> Vec<u8> {
    let mut out = hex("0000 0020"); // creationData (empty here), creationHash
    out.extend([0xcc; 32]);
    out.extend(hex("8021 40000001 0020")); // TPMT_TK_CREATION
    out.extend([0xdd; 32]);
    out
}

#[derive(Default)]
struct FakeState {
    /// Every command received.
    log: Vec<Vec<u8>>,
    /// Distinguishes fake TPMs: blobs from another id fail `TPM2_Load`.
    id: u8,
    next_seed: u8,
    next_handle: u32,
    srks: Vec<u32>,
    loaded: HashMap<u32, SigningKey>,
    /// Response codes to return (once) for the given command code.
    inject: VecDeque<(u32, u32)>,
    family: Option<u32>,
    curves: Vec<u16>,
}

#[derive(Clone)]
struct FakeTpm(Arc<Mutex<FakeState>>);

impl FakeTpm {
    fn new(id: u8) -> Self {
        Self(Arc::new(Mutex::new(FakeState {
            id,
            next_seed: id.wrapping_mul(16).wrapping_add(1),
            next_handle: 0x8000_0000,
            family: Some(TPM_FAMILY_2_0),
            curves: vec![TPM_ECC_NIST_P256, 4],
            ..FakeState::default()
        })))
    }

    fn backend(&self) -> TpmBackend {
        let fake = self.clone();
        TpmBackend::with_transport(move || Ok(fake.clone()))
    }

    fn state(&self) -> std::sync::MutexGuard<'_, FakeState> {
        self.0.lock().unwrap()
    }

    fn commands(&self) -> Vec<u32> {
        self.state()
            .log
            .iter()
            .map(|c| u32::from_be_bytes([c[6], c[7], c[8], c[9]]))
            .collect()
    }
}

fn error_response(rc: u32) -> Vec<u8> {
    let mut out = hex("8001 0000000a");
    out.extend(rc.to_be_bytes());
    out
}

fn success_response(handles: &[u32], params: &[u8], sessions: bool) -> Vec<u8> {
    let mut body = Vec::new();
    for h in handles {
        body.extend(h.to_be_bytes());
    }
    if sessions {
        body.extend((params.len() as u32).to_be_bytes());
        body.extend(params);
        body.extend(hex("0000 01 0000"));
    } else {
        body.extend(params);
    }
    let mut out = if sessions { hex("8002") } else { hex("8001") };
    out.extend(((body.len() + 10) as u32).to_be_bytes());
    out.extend([0; 4]);
    out.extend(body);
    out
}

impl Transport for FakeTpm {
    fn transact(&mut self, command: &[u8]) -> Result<Vec<u8>> {
        let mut s = self.state();
        s.log.push(command.to_vec());
        Ok(s.execute(command))
    }
}

impl FakeState {
    fn execute(&mut self, command: &[u8]) -> Vec<u8> {
        let mut r = Reader::new(command, "fake command");
        let tag = r.u16().unwrap();
        let size = r.u32().unwrap();
        let code = r.u32().unwrap();
        assert_eq!(size as usize, command.len(), "commandSize");
        if let Some(pos) = self.inject.iter().position(|(c, _)| *c == code) {
            let (_, rc) = self.inject.remove(pos).unwrap();
            return error_response(rc);
        }
        let sessions = tag == TPM_ST_SESSIONS;
        let handle = if sessions {
            Some(r.u32().unwrap())
        } else {
            None
        };
        if sessions {
            // Exactly one empty password session.
            assert_eq!(r.raw(13).unwrap(), &EMPTY_PW_SESSION[..]);
        } else {
            assert_eq!(tag, TPM_ST_NO_SESSIONS);
        }
        // Header, plus handle and password session.
        let params = &command[if sessions { 27 } else { 10 }..];
        match code {
            TPM_CC_GET_CAPABILITY => {
                let mut p = Reader::new(params, "fake params");
                let (cap, property, count) = (p.u32().unwrap(), p.u32().unwrap(), p.u32().unwrap());
                assert_eq!(count, 1);
                let mut out = vec![0];
                out.extend(cap.to_be_bytes());
                if cap == TPM_CAP_TPM_PROPERTIES {
                    assert_eq!(property, TPM_PT_FAMILY_INDICATOR);
                    out.extend(1u32.to_be_bytes());
                    out.extend(property.to_be_bytes());
                    out.extend(self.family.unwrap_or(0).to_be_bytes());
                } else {
                    assert_eq!(cap, TPM_CAP_ECC_CURVES);
                    let curves: Vec<u16> = self
                        .curves
                        .iter()
                        .copied()
                        .filter(|&c| u32::from(c) >= property)
                        .take(1)
                        .collect();
                    out.extend((curves.len() as u32).to_be_bytes());
                    for c in curves {
                        out.extend(c.to_be_bytes());
                    }
                }
                success_response(&[], &out, false)
            }
            TPM_CC_CREATE_PRIMARY => {
                assert_eq!(handle, Some(TPM_RH_OWNER));
                let mut expected = hex("0004 0000 0000 005a");
                expected.extend(srk_template());
                expected.extend(hex("0000 00000000"));
                assert_eq!(params, expected, "SRK template");
                let srk = self.alloc();
                self.srks.push(srk);
                let mut out = hex("005a");
                out.extend(srk_template());
                out.extend(creation_outputs());
                out.extend(hex("0022 000b"));
                out.extend([0xee; 32]);
                success_response(&[srk], &out, true)
            }
            TPM_CC_CREATE => {
                let parent = handle.unwrap();
                if !self.srks.contains(&parent) {
                    return error_response(0x18b);
                }
                let mut expected = hex("0004 0000 0000 0018");
                expected.extend(signing_key_template());
                expected.extend(hex("0000 00000000"));
                assert_eq!(params, expected, "signing key template");
                let seed = self.next_seed;
                self.next_seed += 1;
                let key = soft_key(seed);
                // The "wrapped" private area: TPM id and seed. A real TPM encrypts it.
                let mut out = hex("0006 46414b45");
                out.extend([self.id, seed]);
                out.extend(public_area(&key, SIGNING_KEY_ATTRIBUTES));
                out.extend(creation_outputs());
                success_response(&[], &out, true)
            }
            TPM_CC_LOAD => {
                if !self.srks.contains(&handle.unwrap()) {
                    return error_response(0x18b);
                }
                let mut p = Reader::new(params, "fake params");
                let private = p.tpm2b().unwrap();
                let public = p.tpm2b_with_size().unwrap().to_vec();
                p.finish().unwrap();
                if private.len() != 6 || &private[..4] != b"FAKE" || private[4] != self.id {
                    return error_response(0x1df); // TPM_RC_INTEGRITY, parameter 1
                }
                let key = soft_key(private[5]);
                if public != public_area(&key, SIGNING_KEY_ATTRIBUTES) {
                    return error_response(0x2a5); // TPM_RC_BINDING, parameter 2
                }
                let h = self.alloc();
                self.loaded.insert(h, key);
                let mut out = hex("0022 000b");
                out.extend([0xab; 32]);
                success_response(&[h], &out, true)
            }
            TPM_CC_SIGN => {
                let Some(key) = self.loaded.get(&handle.unwrap()) else {
                    return error_response(0x18b);
                };
                let mut p = Reader::new(params, "fake params");
                let digest = p.tpm2b().unwrap().to_vec();
                assert_eq!(p.raw(12).unwrap(), &hex("0018 000b 8024 40000007 0000")[..]);
                p.finish().unwrap();
                let sig: p256::ecdsa::Signature = key.sign_prehash(&digest).unwrap();
                let bytes = sig.to_bytes();
                let mut out = hex("0018 000b 0020");
                out.extend(&bytes[..32]);
                out.extend(hex("0020"));
                out.extend(&bytes[32..]);
                success_response(&[], &out, true)
            }
            TPM_CC_FLUSH_CONTEXT => {
                let h = u32::from_be_bytes(params.try_into().unwrap());
                let was_srk = self
                    .srks
                    .iter()
                    .position(|&s| s == h)
                    .map(|i| self.srks.remove(i));
                if was_srk.is_none() && self.loaded.remove(&h).is_none() {
                    return error_response(0x1cb); // TPM_RC_HANDLE, parameter 1
                }
                success_response(&[], &[], false)
            }
            _ => error_response(0x143), // TPM_RC_COMMAND_CODE
        }
    }

    fn alloc(&mut self) -> u32 {
        let h = self.next_handle;
        self.next_handle += 1;
        h
    }
}

// --- Backend -------------------------------------------------------------------------

#[tokio::test]
async fn creates_signs_and_verifies_through_platform_signer() {
    let fake = FakeTpm::new(1);
    let backend: Arc<dyn PlatformKeyBackend> = Arc::new(fake.backend());
    assert_eq!(backend.name(), "TPM 2.0");
    assert!(backend.is_available().await);
    backend.check_available().await.unwrap();

    let signer = PlatformSigner::create(backend.clone(), "laptop", AccessPolicy::default())
        .await
        .unwrap();
    assert_eq!(signer.key_algorithm(), core_model::KeyAlgorithm::EcdsaP256);
    assert_eq!(signer.signature_algorithm(), "ecdsa-sha2-nistp256");
    assert!(signer.platform_ref().starts_with("tpm2:v1:"));
    assert_eq!(
        signer.key_storage(),
        core_model::KeyStorage::Hardware {
            platform_ref: signer.platform_ref().to_owned(),
            device: "TPM 2.0".into(),
        }
    );
    assert_eq!(
        backend.public_key(signer.platform_ref()).await.unwrap(),
        signer.public_key()
    );

    // Each command was followed by flushing every transient object it created.
    assert_eq!(
        fake.commands(),
        [
            TPM_CC_GET_CAPABILITY,
            TPM_CC_GET_CAPABILITY,
            TPM_CC_GET_CAPABILITY,
            TPM_CC_GET_CAPABILITY,
            TPM_CC_CREATE_PRIMARY,
            TPM_CC_CREATE,
            TPM_CC_FLUSH_CONTEXT,
        ]
    );

    let data = b"session-id || userauth request";
    let blob = signer.sign(data).await.unwrap();
    let sig = ssh_key::Signature::try_from(blob.as_slice()).unwrap();
    signer.public_key().key_data().verify(data, &sig).unwrap();
    assert!(signer.public_key().key_data().verify(b"x", &sig).is_err());
    assert_eq!(
        fake.commands()[7..],
        [
            TPM_CC_CREATE_PRIMARY,
            TPM_CC_LOAD,
            TPM_CC_SIGN,
            TPM_CC_FLUSH_CONTEXT,
            TPM_CC_FLUSH_CONTEXT,
        ]
    );
    // The digest sent to the TPM is SHA-256(data).
    let sign_cmd = fake.state().log[9].clone();
    assert_eq!(&sign_cmd[27..29], &[0, 32]);
    assert_eq!(&sign_cmd[29..61], Sha256::digest(data).as_slice());
    {
        let s = fake.state();
        assert!(s.srks.is_empty() && s.loaded.is_empty(), "objects leaked");
    }

    // Nothing is stored in the TPM: delete only validates the reference.
    backend.delete(signer.platform_ref()).await.unwrap();
    assert!(matches!(
        backend.delete("se:1").await,
        Err(Error::Malformed { .. })
    ));
    assert!(matches!(
        backend.sign("tpm2:v1:x", data).await,
        Err(Error::Malformed { .. })
    ));
}

#[tokio::test]
async fn keys_from_another_tpm_are_not_found() {
    let ours = FakeTpm::new(1);
    let theirs = FakeTpm::new(2);
    let info = theirs
        .backend()
        .create("k", AccessPolicy::default())
        .await
        .unwrap();
    assert!(matches!(
        ours.backend().sign(&info.platform_ref, b"d").await,
        Err(Error::KeyNotFound)
    ));
    // The SRK was flushed although loading failed.
    assert!(ours.state().srks.is_empty());
}

#[tokio::test]
async fn retries_transient_warnings() {
    let fake = FakeTpm::new(1);
    let backend = fake.backend();
    let info = backend.create("k", AccessPolicy::default()).await.unwrap();
    fake.state()
        .inject
        .extend([(TPM_CC_SIGN, TPM_RC_RETRY), (TPM_CC_SIGN, TPM_RC_YIELDED)]);
    let raw = backend.sign(&info.platform_ref, b"data").await.unwrap();
    assert!(matches!(raw, PlatformSignature::EcdsaP1363(ref b) if b.len() == 64));
    let signs = fake
        .commands()
        .iter()
        .filter(|&&c| c == TPM_CC_SIGN)
        .count();
    assert_eq!(signs, 3);
}

#[tokio::test]
async fn maps_tpm_errors_to_actionable_messages() {
    let fake = FakeTpm::new(1);
    let backend = fake.backend();

    fake.state()
        .inject
        .push_back((TPM_CC_CREATE_PRIMARY, 0x9a2));
    let err = backend
        .create("k", AccessPolicy::default())
        .await
        .unwrap_err();
    assert!(
        err.to_string().contains("owner hierarchy has a password"),
        "{err}"
    );

    fake.state()
        .inject
        .push_back((TPM_CC_CREATE, TPM_RC_LOCKOUT));
    let err = backend
        .create("k", AccessPolicy::default())
        .await
        .unwrap_err();
    assert!(err.to_string().contains("lockout"), "{err}");
    assert!(fake.state().srks.is_empty());

    fake.state().inject.push_back((TPM_CC_CREATE, 0x2c4));
    let err = backend
        .create("k", AccessPolicy::default())
        .await
        .unwrap_err();
    assert_eq!(
        err.to_string(),
        "platform key store error: TPM2_Create failed with TPM error 0x2c4 (VALUE, parameter 2)"
    );

    fake.state().inject.push_back((TPM_CC_CREATE, 0x0a6));
    assert!(matches!(
        backend.create("k", AccessPolicy::default()).await,
        Err(Error::Unsupported(_))
    ));

    // Retries are bounded.
    fake.state().inject.extend(std::iter::repeat_n(
        (TPM_CC_CREATE_PRIMARY, TPM_RC_RETRY),
        10,
    ));
    let err = backend
        .create("k", AccessPolicy::default())
        .await
        .unwrap_err();
    assert!(err.to_string().contains("RETRY"), "{err}");
    fake.state().inject.clear();
}

#[tokio::test]
async fn availability_checks_family_and_curve() {
    let fake = FakeTpm::new(1);
    let backend = fake.backend();
    backend.check_available().await.unwrap();

    fake.state().curves = vec![4];
    assert!(matches!(
        backend.check_available().await,
        Err(Error::Unsupported(
            "the TPM does not support ECC P-256 keys"
        ))
    ));
    assert!(!backend.is_available().await);

    fake.state().family = None;
    assert!(matches!(
        backend.check_available().await,
        Err(Error::Unsupported("the TPM does not speak TPM 2.0"))
    ));

    // Errors opening the device are passed through.
    let missing = TpmBackend::with_transport(|| -> Result<FakeTpm> {
        Err(Error::Unsupported("no TPM 2.0 found"))
    });
    assert!(matches!(
        missing.check_available().await,
        Err(Error::Unsupported("no TPM 2.0 found"))
    ));
    assert!(matches!(
        missing.create("k", AccessPolicy::default()).await,
        Err(Error::Unsupported(_))
    ));
}

/// Runs against a real TPM. Needs read/write access to the device (membership in the
/// `tss` group, or root):
///
/// ```sh
/// cargo test -p hw-keys --no-default-features --lib real_tpm -- --ignored --nocapture
/// ```
///
/// Without TPM hardware, use a software TPM exposed through the kernel's vTPM proxy
/// (needs root and the `tpm_vtpm_proxy` module), then point the test at the new device:
///
/// ```sh
/// sudo modprobe tpm_vtpm_proxy
/// sudo swtpm chardev --vtpm-proxy --tpm2 --tpmstate dir=/tmp/swtpm --flags startup-clear
/// # prints e.g. "New TPM device: /dev/tpm1 (major/minor = 253/1)"
/// sudo chmod a+rw /dev/tpmrm1
/// VAULTPORT_TPM_DEVICE=/dev/tpmrm1 cargo test -p hw-keys --no-default-features --lib \
///     real_tpm -- --ignored
/// ```
#[cfg(target_os = "linux")]
#[tokio::test]
#[ignore = "needs a TPM 2.0 device"]
async fn real_tpm_roundtrip() {
    let backend = match std::env::var_os("VAULTPORT_TPM_DEVICE") {
        Some(path) => TpmBackend::with_device(std::path::PathBuf::from(path)),
        None => TpmBackend::new(),
    };
    backend.check_available().await.unwrap();
    let backend: Arc<dyn PlatformKeyBackend> = Arc::new(backend);
    let signer = PlatformSigner::create(backend.clone(), "test", AccessPolicy::default())
        .await
        .unwrap();
    for _ in 0..2 {
        // PlatformSigner verifies every signature against the public key.
        let blob = signer.sign(b"vaultport tpm test").await.unwrap();
        let sig = ssh_key::Signature::try_from(blob.as_slice()).unwrap();
        signer
            .public_key()
            .key_data()
            .verify(b"vaultport tpm test", &sig)
            .unwrap();
    }
    assert_eq!(
        backend.public_key(signer.platform_ref()).await.unwrap(),
        signer.public_key()
    );
    // A tampered private blob must not load.
    let mut bad = signer.platform_ref().to_owned();
    let last = bad.pop().unwrap();
    bad.push(if last == 'A' { 'B' } else { 'A' });
    assert!(backend.sign(&bad, b"x").await.is_err());
}
