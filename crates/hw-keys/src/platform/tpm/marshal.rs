// SPDX-License-Identifier: GPL-3.0-or-later
//! TPM 2.0 command marshalling and response unmarshalling for the handful of commands the
//! TPM backend needs.
//!
//! All structures are big-endian as defined in *TPM 2.0 Library, Part 2: Structures* and
//! *Part 3: Commands*. A command is
//!
//! ```text
//! TPMI_ST_COMMAND_TAG tag | UINT32 commandSize | TPM_CC commandCode
//! | handles | [UINT32 authorizationSize | TPMS_AUTH_COMMAND ...] | parameters
//! ```
//!
//! and a response is
//!
//! ```text
//! TPM_ST tag | UINT32 responseSize | TPM_RC responseCode
//! | handles | [UINT32 parameterSize] | parameters | [TPMS_AUTH_RESPONSE ...]
//! ```
//!
//! where the bracketed parts are present only with tag `TPM_ST_SESSIONS`. Error
//! responses are always the bare 10-byte header with tag `TPM_ST_NO_SESSIONS`.
//!
//! The parser is strict: every size is bounds-checked, sizes must match the data and
//! trailing bytes are rejected. It never panics on untrusted input.

use crate::error::{Error, Result};

// --- Structure tags (TPM_ST) ---------------------------------------------------------
pub(crate) const TPM_ST_NO_SESSIONS: u16 = 0x8001;
pub(crate) const TPM_ST_SESSIONS: u16 = 0x8002;
pub(crate) const TPM_ST_HASHCHECK: u16 = 0x8024;

// --- Command codes (TPM_CC) ----------------------------------------------------------
pub(crate) const TPM_CC_CREATE_PRIMARY: u32 = 0x0000_0131;
pub(crate) const TPM_CC_CREATE: u32 = 0x0000_0153;
pub(crate) const TPM_CC_LOAD: u32 = 0x0000_0157;
pub(crate) const TPM_CC_SIGN: u32 = 0x0000_015D;
pub(crate) const TPM_CC_FLUSH_CONTEXT: u32 = 0x0000_0165;
pub(crate) const TPM_CC_GET_CAPABILITY: u32 = 0x0000_017A;

// --- Handles (TPM_RH / TPM_RS) -------------------------------------------------------
pub(crate) const TPM_RH_OWNER: u32 = 0x4000_0001;
pub(crate) const TPM_RH_NULL: u32 = 0x4000_0007;
pub(crate) const TPM_RS_PW: u32 = 0x4000_0009;

// --- Algorithms (TPM_ALG_ID) and curves (TPM_ECC_CURVE) ------------------------------
pub(crate) const TPM_ALG_SHA256: u16 = 0x000B;
pub(crate) const TPM_ALG_AES: u16 = 0x0006;
pub(crate) const TPM_ALG_NULL: u16 = 0x0010;
pub(crate) const TPM_ALG_ECDSA: u16 = 0x0018;
pub(crate) const TPM_ALG_ECC: u16 = 0x0023;
pub(crate) const TPM_ALG_CFB: u16 = 0x0043;
pub(crate) const TPM_ECC_NIST_P256: u16 = 0x0003;

// --- Capabilities (TPM_CAP / TPM_PT) -------------------------------------------------
pub(crate) const TPM_CAP_TPM_PROPERTIES: u32 = 0x0000_0006;
pub(crate) const TPM_CAP_ECC_CURVES: u32 = 0x0000_0008;
pub(crate) const TPM_PT_FAMILY_INDICATOR: u32 = 0x0000_0100;
/// `TPM_PT_FAMILY_INDICATOR` of a TPM 2.0: the ASCII string `"2.0\0"`.
pub(crate) const TPM_FAMILY_2_0: u32 = 0x322E_3000;

// --- Object attributes (TPMA_OBJECT) -------------------------------------------------
pub(crate) const FIXED_TPM: u32 = 1 << 1;
pub(crate) const FIXED_PARENT: u32 = 1 << 4;
pub(crate) const SENSITIVE_DATA_ORIGIN: u32 = 1 << 5;
pub(crate) const USER_WITH_AUTH: u32 = 1 << 6;
pub(crate) const NO_DA: u32 = 1 << 10;
pub(crate) const RESTRICTED: u32 = 1 << 16;
pub(crate) const DECRYPT: u32 = 1 << 17;
pub(crate) const SIGN: u32 = 1 << 18;

/// The storage root key attributes of the TCG *TPM 2.0 Provisioning Guidance* SRK
/// template: `fixedTPM | fixedParent | sensitiveDataOrigin | userWithAuth | noDA |
/// restricted | decrypt` (`0x0003_0472`).
pub(crate) const SRK_ATTRIBUTES: u32 = FIXED_TPM
    | FIXED_PARENT
    | SENSITIVE_DATA_ORIGIN
    | USER_WITH_AUTH
    | NO_DA
    | RESTRICTED
    | DECRYPT;

/// The SSH signing key attributes: `fixedTPM | fixedParent | sensitiveDataOrigin |
/// userWithAuth | noDA | sign` (`0x0004_0472`).
///
/// `noDA` is set because the key has an empty authorization value: there is no secret to
/// guess, so dictionary-attack accounting would only let other programs' failed attempts
/// lock this key out.
pub(crate) const SIGNING_KEY_ATTRIBUTES: u32 =
    FIXED_TPM | FIXED_PARENT | SENSITIVE_DATA_ORIGIN | USER_WITH_AUTH | NO_DA | SIGN;

/// Largest TPM response accepted (the PC Client platform's maximum buffer is 4 KiB).
pub(crate) const MAX_RESPONSE: usize = 4096;
/// Size of a P-256 coordinate / scalar.
pub(crate) const P256_LEN: usize = 32;

// --- Writing -------------------------------------------------------------------------

/// Builds a command buffer and patches `commandSize` in [`finish`](Self::finish).
#[derive(Debug)]
pub(crate) struct Command {
    buf: Vec<u8>,
}

impl Command {
    /// Starts a command with `tag` and `code`; `commandSize` is filled in by `finish`.
    pub(crate) fn new(tag: u16, code: u32) -> Self {
        let mut buf = Vec::with_capacity(128);
        buf.extend_from_slice(&tag.to_be_bytes());
        buf.extend_from_slice(&[0; 4]);
        buf.extend_from_slice(&code.to_be_bytes());
        Self { buf }
    }

    pub(crate) fn u8(&mut self, value: u8) -> &mut Self {
        self.buf.push(value);
        self
    }

    pub(crate) fn u16(&mut self, value: u16) -> &mut Self {
        self.buf.extend_from_slice(&value.to_be_bytes());
        self
    }

    pub(crate) fn u32(&mut self, value: u32) -> &mut Self {
        self.buf.extend_from_slice(&value.to_be_bytes());
        self
    }

    pub(crate) fn raw(&mut self, bytes: &[u8]) -> &mut Self {
        self.buf.extend_from_slice(bytes);
        self
    }

    /// A `TPM2B_*`: `UINT16 size || bytes`. Callers keep inputs far below 64 KiB.
    pub(crate) fn tpm2b(&mut self, bytes: &[u8]) -> Result<&mut Self> {
        let len = u16::try_from(bytes.len())
            .map_err(|_| Error::malformed("TPM command", "buffer too large"))?;
        Ok(self.u16(len).raw(bytes))
    }

    /// The authorization area with one password session (`TPM_RS_PW`) whose `hmac` field
    /// carries `auth` in the clear (Part 1 §19.6.4, Part 2 §10.13.2):
    /// `UINT32 authorizationSize | TPMI_SH_AUTH_SESSION handle | TPM2B_NONCE (empty) |
    /// TPMA_SESSION (0) | TPM2B_AUTH hmac`.
    pub(crate) fn password_session(&mut self, auth: &[u8]) -> Result<&mut Self> {
        let mut session = Self { buf: Vec::new() };
        session.u32(TPM_RS_PW).u16(0).u8(0).tpm2b(auth)?;
        let len = u32::try_from(session.buf.len())
            .map_err(|_| Error::malformed("TPM command", "authorization too large"))?;
        Ok(self.u32(len).raw(&session.buf))
    }

    /// Fills in `commandSize` and returns the buffer.
    pub(crate) fn finish(mut self) -> Vec<u8> {
        let len = u32::try_from(self.buf.len()).unwrap_or(u32::MAX);
        self.buf[2..6].copy_from_slice(&len.to_be_bytes());
        self.buf
    }
}

/// `TPMT_PUBLIC` of the storage root key: the ECC P-256 template of the TCG *TPM 2.0
/// Provisioning Guidance* (§7.5.1) with `unique` set to two 32-byte zero coordinates,
/// as used by most tools (e.g. `go-tpm-tools`' `SRKTemplateECC`). Deriving the primary
/// key from the owner seed with this template always yields the same key, so it never
/// has to be persisted.
pub(crate) fn srk_template() -> Vec<u8> {
    let mut c = Command { buf: Vec::new() };
    c.u16(TPM_ALG_ECC) // type
        .u16(TPM_ALG_SHA256) // nameAlg
        .u32(SRK_ATTRIBUTES) // objectAttributes
        .u16(0) // authPolicy: empty TPM2B_DIGEST
        // TPMS_ECC_PARMS
        .u16(TPM_ALG_AES) // symmetric.algorithm
        .u16(128) // symmetric.keyBits
        .u16(TPM_ALG_CFB) // symmetric.mode
        .u16(TPM_ALG_NULL) // scheme
        .u16(TPM_ECC_NIST_P256) // curveID
        .u16(TPM_ALG_NULL) // kdf
        // unique: TPMS_ECC_POINT
        .u16(P256_LEN as u16)
        .raw(&[0; P256_LEN])
        .u16(P256_LEN as u16)
        .raw(&[0; P256_LEN]);
    c.buf
}

/// `TPMT_PUBLIC` template of the SSH key: an unrestricted ECC P-256 signing key with the
/// ECDSA/SHA-256 scheme, an empty `authPolicy` and empty `unique`.
pub(crate) fn signing_key_template() -> Vec<u8> {
    let mut c = Command { buf: Vec::new() };
    c.u16(TPM_ALG_ECC) // type
        .u16(TPM_ALG_SHA256) // nameAlg
        .u32(SIGNING_KEY_ATTRIBUTES) // objectAttributes
        .u16(0) // authPolicy
        // TPMS_ECC_PARMS
        .u16(TPM_ALG_NULL) // symmetric (must be NULL for a non-storage key)
        .u16(TPM_ALG_ECDSA) // scheme
        .u16(TPM_ALG_SHA256) // scheme.details.hashAlg
        .u16(TPM_ECC_NIST_P256) // curveID
        .u16(TPM_ALG_NULL) // kdf
        .u16(0) // unique.x
        .u16(0); // unique.y
    c.buf
}

/// `TPM2B_SENSITIVE_CREATE` with the given `userAuth` and no `data`.
fn sensitive_create(c: &mut Command, user_auth: &[u8]) -> Result<()> {
    let mut inner = Command { buf: Vec::new() };
    inner.tpm2b(user_auth)?.u16(0);
    c.tpm2b(&inner.buf)?;
    Ok(())
}

/// `TPM2_GetCapability(capability, property, propertyCount = 1)` (Part 3 §30.2).
pub(crate) fn get_capability(capability: u32, property: u32) -> Vec<u8> {
    let mut c = Command::new(TPM_ST_NO_SESSIONS, TPM_CC_GET_CAPABILITY);
    c.u32(capability).u32(property).u32(1);
    c.finish()
}

/// `TPM2_CreatePrimary(TPM_RH_OWNER)` with the SRK template (Part 3 §24.1). The owner
/// hierarchy is authorized with a password session carrying `owner_auth`.
pub(crate) fn create_primary(owner_auth: &[u8]) -> Result<Vec<u8>> {
    let mut c = Command::new(TPM_ST_SESSIONS, TPM_CC_CREATE_PRIMARY);
    c.u32(TPM_RH_OWNER).password_session(owner_auth)?;
    sensitive_create(&mut c, &[])?;
    c.tpm2b(&srk_template())? // inPublic
        .u16(0) // outsideInfo
        .u32(0); // creationPCR: empty TPML_PCR_SELECTION
    Ok(c.finish())
}

/// `TPM2_Create(parent)` for the signing key template with `user_auth` (Part 3 §12.1).
pub(crate) fn create(parent: u32, user_auth: &[u8]) -> Result<Vec<u8>> {
    let mut c = Command::new(TPM_ST_SESSIONS, TPM_CC_CREATE);
    c.u32(parent).password_session(&[])?;
    sensitive_create(&mut c, user_auth)?;
    c.tpm2b(&signing_key_template())? // inPublic
        .u16(0) // outsideInfo
        .u32(0); // creationPCR
    Ok(c.finish())
}

/// `TPM2_Load(parent, inPrivate, inPublic)` (Part 3 §12.2). Both blobs are complete
/// `TPM2B` encodings (with their size prefix) as returned by `TPM2_Create`.
pub(crate) fn load(parent: u32, private: &[u8], public: &[u8]) -> Result<Vec<u8>> {
    let mut c = Command::new(TPM_ST_SESSIONS, TPM_CC_LOAD);
    c.u32(parent)
        .password_session(&[])?
        .raw(private)
        .raw(public);
    Ok(c.finish())
}

/// `TPM2_Sign(key, digest, ECDSA/SHA-256, NULL ticket)` (Part 3 §20.2). A null
/// `TPMT_TK_HASHCHECK` (`TPM_ST_HASHCHECK`, `TPM_RH_NULL`, empty digest) is valid because
/// the key is not restricted.
pub(crate) fn sign(key: u32, key_auth: &[u8], digest: &[u8; 32]) -> Result<Vec<u8>> {
    let mut c = Command::new(TPM_ST_SESSIONS, TPM_CC_SIGN);
    c.u32(key).password_session(key_auth)?;
    c.tpm2b(digest)?
        .u16(TPM_ALG_ECDSA) // inScheme.scheme
        .u16(TPM_ALG_SHA256) // inScheme.details.hashAlg
        .u16(TPM_ST_HASHCHECK) // validation.tag
        .u32(TPM_RH_NULL) // validation.hierarchy
        .u16(0); // validation.digest
    Ok(c.finish())
}

/// `TPM2_FlushContext(handle)` (Part 3 §28.4). The handle is a parameter, not in the
/// handle area, and the command has no sessions.
pub(crate) fn flush_context(handle: u32) -> Vec<u8> {
    let mut c = Command::new(TPM_ST_NO_SESSIONS, TPM_CC_FLUSH_CONTEXT);
    c.u32(handle);
    c.finish()
}

// --- Reading -------------------------------------------------------------------------

/// A strict big-endian reader.
#[derive(Debug, Clone)]
pub(crate) struct Reader<'a> {
    buf: &'a [u8],
    what: &'static str,
}

impl<'a> Reader<'a> {
    pub(crate) const fn new(buf: &'a [u8], what: &'static str) -> Self {
        Self { buf, what }
    }

    pub(crate) const fn malformed(&self, reason: &'static str) -> Error {
        Error::malformed(self.what, reason)
    }

    pub(crate) fn raw(&mut self, len: usize) -> Result<&'a [u8]> {
        if self.buf.len() < len {
            return Err(self.malformed("truncated input"));
        }
        let (head, tail) = self.buf.split_at(len);
        self.buf = tail;
        Ok(head)
    }

    pub(crate) fn u8(&mut self) -> Result<u8> {
        Ok(self.raw(1)?[0])
    }

    pub(crate) fn u16(&mut self) -> Result<u16> {
        let b = self.raw(2)?;
        Ok(u16::from_be_bytes([b[0], b[1]]))
    }

    pub(crate) fn u32(&mut self) -> Result<u32> {
        let b = self.raw(4)?;
        Ok(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }

    /// The contents of a `TPM2B_*`.
    pub(crate) fn tpm2b(&mut self) -> Result<&'a [u8]> {
        let len = self.u16()?;
        self.raw(usize::from(len))
    }

    /// A complete `TPM2B_*` including its size prefix (for storing blobs verbatim).
    pub(crate) fn tpm2b_with_size(&mut self) -> Result<&'a [u8]> {
        let start = self.buf;
        let len = self.tpm2b()?.len();
        Ok(&start[..len + 2])
    }

    pub(crate) fn finish(&self) -> Result<()> {
        if self.buf.is_empty() {
            Ok(())
        } else {
            Err(self.malformed("trailing data"))
        }
    }
}

/// A TPM response code (`TPM_RC`) other than `TPM_RC_SUCCESS`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ResponseCode(pub(crate) u32);

// Format-one error codes (`RC_FMT1 + n`, Part 2 §6.6.3).
pub(crate) const TPM_RC_ASYMMETRIC: u32 = 0x081;
pub(crate) const TPM_RC_HIERARCHY: u32 = 0x085;
pub(crate) const TPM_RC_KEY_SIZE: u32 = 0x087;
pub(crate) const TPM_RC_HANDLE: u32 = 0x08B;
pub(crate) const TPM_RC_AUTH_FAIL: u32 = 0x08E;
pub(crate) const TPM_RC_SCHEME: u32 = 0x092;
pub(crate) const TPM_RC_SIZE: u32 = 0x095;
pub(crate) const TPM_RC_INTEGRITY: u32 = 0x09F;
pub(crate) const TPM_RC_BAD_AUTH: u32 = 0x0A2;
pub(crate) const TPM_RC_CURVE: u32 = 0x0A6;
// Format-zero error and warning codes (`RC_VER1 + n`, `RC_WARN + n`).
pub(crate) const TPM_RC_INITIALIZE: u32 = 0x100;
pub(crate) const TPM_RC_FAILURE: u32 = 0x101;
pub(crate) const TPM_RC_DISABLED: u32 = 0x120;
pub(crate) const TPM_RC_OBJECT_MEMORY: u32 = 0x902;
pub(crate) const TPM_RC_YIELDED: u32 = 0x908;
pub(crate) const TPM_RC_CANCELED: u32 = 0x909;
pub(crate) const TPM_RC_TESTING: u32 = 0x90A;
pub(crate) const TPM_RC_LOCKOUT: u32 = 0x921;
pub(crate) const TPM_RC_RETRY: u32 = 0x922;

/// Which part of the command a format-one response code refers to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RcLocation {
    None,
    Handle(u8),
    Session(u8),
    Parameter(u8),
}

impl ResponseCode {
    /// The error without its handle/session/parameter number: `RC_FMT1 | (rc & 0x3F)` for
    /// format-one codes, otherwise the code itself.
    pub(crate) const fn base(self) -> u32 {
        if self.0 & 0x080 != 0 {
            0x080 | (self.0 & 0x03F)
        } else {
            self.0
        }
    }

    /// The handle, session or parameter a format-one code refers to.
    pub(crate) const fn location(self) -> RcLocation {
        if self.0 & 0x080 == 0 {
            return RcLocation::None;
        }
        let n = ((self.0 >> 8) & 0xF) as u8;
        if self.0 & 0x040 != 0 {
            RcLocation::Parameter(n)
        } else if n == 0 {
            RcLocation::None
        } else if n & 0x8 != 0 {
            RcLocation::Session(n & 0x7)
        } else {
            RcLocation::Handle(n)
        }
    }

    /// Transient conditions after which the command should simply be sent again.
    pub(crate) const fn is_retryable(self) -> bool {
        matches!(self.0, TPM_RC_YIELDED | TPM_RC_TESTING | TPM_RC_RETRY)
    }

    /// A short name for the code (the `TPM_RC_*` constant without prefix).
    pub(crate) const fn name(self) -> &'static str {
        match self.base() {
            TPM_RC_ASYMMETRIC => "ASYMMETRIC",
            TPM_RC_HIERARCHY => "HIERARCHY",
            TPM_RC_KEY_SIZE => "KEY_SIZE",
            TPM_RC_HANDLE => "HANDLE",
            TPM_RC_AUTH_FAIL => "AUTH_FAIL",
            TPM_RC_SCHEME => "SCHEME",
            TPM_RC_SIZE => "SIZE",
            TPM_RC_INTEGRITY => "INTEGRITY",
            TPM_RC_BAD_AUTH => "BAD_AUTH",
            TPM_RC_CURVE => "CURVE",
            0x084 => "VALUE",
            0x08F => "NONCE",
            0x09C => "KEY",
            0x09D => "POLICY_FAIL",
            0x0A5 => "BINDING",
            TPM_RC_INITIALIZE => "INITIALIZE",
            TPM_RC_FAILURE => "FAILURE",
            TPM_RC_DISABLED => "DISABLED",
            0x143 => "COMMAND_CODE",
            TPM_RC_OBJECT_MEMORY => "OBJECT_MEMORY",
            0x903 => "SESSION_MEMORY",
            0x904 => "MEMORY",
            TPM_RC_YIELDED => "YIELDED",
            TPM_RC_CANCELED => "CANCELED",
            TPM_RC_TESTING => "TESTING",
            TPM_RC_LOCKOUT => "LOCKOUT",
            TPM_RC_RETRY => "RETRY",
            _ => "unknown",
        }
    }
}

/// A successfully parsed response: its handle area and parameter area.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Response<'a> {
    pub(crate) handles: Vec<u32>,
    pub(crate) params: &'a [u8],
}

/// Parses a response to a command sent with or without sessions that returns
/// `handle_count` handles.
///
/// Returns `Ok(Err(code))` for a well-formed error response, `Err` for anything that is
/// not a valid TPM 2.0 response.
pub(crate) fn parse_response(
    response: &[u8],
    with_sessions: bool,
    handle_count: usize,
) -> Result<std::result::Result<Response<'_>, ResponseCode>> {
    let mut r = Reader::new(response, "TPM response");
    let tag = r.u16()?;
    let size = r.u32()?;
    let code = r.u32()?;
    if tag != TPM_ST_NO_SESSIONS && tag != TPM_ST_SESSIONS {
        // A TPM 1.2 answers TPM 2.0 commands with a 1.2 tag (0x00C4).
        return Err(Error::Unsupported("the TPM does not speak TPM 2.0"));
    }
    if usize::try_from(size).ok() != Some(response.len()) {
        return Err(r.malformed("size field does not match the response length"));
    }
    if code != 0 {
        r.finish()?;
        return Ok(Err(ResponseCode(code)));
    }
    let expected_tag = if with_sessions {
        TPM_ST_SESSIONS
    } else {
        TPM_ST_NO_SESSIONS
    };
    if tag != expected_tag {
        return Err(r.malformed("unexpected response tag"));
    }
    let mut handles = Vec::with_capacity(handle_count);
    for _ in 0..handle_count {
        handles.push(r.u32()?);
    }
    let params = if with_sessions {
        let len = usize::try_from(r.u32()?).map_err(|_| r.malformed("length overflow"))?;
        let params = r.raw(len)?;
        // One TPMS_AUTH_RESPONSE per session: TPM2B_NONCE | TPMA_SESSION | TPM2B_AUTH.
        r.tpm2b()?;
        r.u8()?;
        r.tpm2b()?;
        params
    } else {
        r.raw(r.buf.len())?
    };
    r.finish()?;
    Ok(Ok(Response { handles, params }))
}

/// Skips `TPM2B_CREATION_DATA creationData | TPM2B_DIGEST creationHash |
/// TPMT_TK_CREATION creationTicket` in `TPM2_Create(Primary)` responses.
pub(crate) fn skip_creation_outputs(r: &mut Reader<'_>) -> Result<()> {
    r.tpm2b()?; // creationData
    r.tpm2b()?; // creationHash
    r.u16()?; // creationTicket.tag
    r.u32()?; // creationTicket.hierarchy
    r.tpm2b()?; // creationTicket.digest
    Ok(())
}

/// Parses the `TPM2_GetCapability(TPM_CAP_TPM_PROPERTIES)` parameters and returns the
/// value of `property`, if the TPM reported it.
pub(crate) fn parse_tpm_property(params: &[u8], property: u32) -> Result<Option<u32>> {
    let mut r = Reader::new(params, "TPM capability data");
    r.u8()?; // moreData
    if r.u32()? != TPM_CAP_TPM_PROPERTIES {
        return Err(r.malformed("unexpected capability"));
    }
    let count = r.u32()?;
    let mut found = None;
    for _ in 0..count {
        let (p, value) = (r.u32()?, r.u32()?);
        if p == property {
            found = Some(value);
        }
    }
    r.finish()?;
    Ok(found)
}

/// Parses the `TPM2_GetCapability(TPM_CAP_ECC_CURVES)` parameters.
pub(crate) fn parse_ecc_curves(params: &[u8]) -> Result<Vec<u16>> {
    let mut r = Reader::new(params, "TPM capability data");
    r.u8()?; // moreData
    if r.u32()? != TPM_CAP_ECC_CURVES {
        return Err(r.malformed("unexpected capability"));
    }
    let count = r.u32()?;
    let mut curves = Vec::new();
    for _ in 0..count {
        curves.push(r.u16()?);
    }
    r.finish()?;
    Ok(curves)
}

/// The fields of an ECC `TPMT_PUBLIC` that the backend checks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct EccPublic {
    pub(crate) name_alg: u16,
    pub(crate) attributes: u32,
    pub(crate) auth_policy_len: usize,
    pub(crate) symmetric: u16,
    pub(crate) scheme: u16,
    pub(crate) scheme_hash: u16,
    pub(crate) curve: u16,
    pub(crate) kdf: u16,
    pub(crate) x: Vec<u8>,
    pub(crate) y: Vec<u8>,
}

/// Parses a complete `TPM2B_PUBLIC` (size prefix included) holding an ECC key.
pub(crate) fn parse_ecc_public(tpm2b: &[u8]) -> Result<EccPublic> {
    let mut outer = Reader::new(tpm2b, "TPM public area");
    let mut r = Reader::new(outer.tpm2b()?, "TPM public area");
    outer.finish()?;
    if r.u16()? != TPM_ALG_ECC {
        return Err(r.malformed("not an ECC key"));
    }
    let name_alg = r.u16()?;
    let attributes = r.u32()?;
    let auth_policy_len = r.tpm2b()?.len();
    let symmetric = r.u16()?;
    if symmetric != TPM_ALG_NULL {
        r.u16()?; // keyBits
        r.u16()?; // mode
    }
    let scheme = r.u16()?;
    let scheme_hash = match scheme {
        TPM_ALG_NULL => TPM_ALG_NULL,
        TPM_ALG_ECDSA => r.u16()?,
        _ => return Err(r.malformed("unsupported signing scheme")),
    };
    let curve = r.u16()?;
    let kdf = r.u16()?;
    if kdf != TPM_ALG_NULL {
        r.u16()?; // kdf hashAlg
    }
    let x = r.tpm2b()?.to_vec();
    let y = r.tpm2b()?.to_vec();
    r.finish()?;
    Ok(EccPublic {
        name_alg,
        attributes,
        auth_policy_len,
        symmetric,
        scheme,
        scheme_hash,
        curve,
        kdf,
        x,
        y,
    })
}

/// Strips leading zeros from a big-endian integer and left-pads it to 32 bytes.
pub(crate) fn p256_field(value: &[u8], what: &'static str) -> Result<[u8; P256_LEN]> {
    let first = value.iter().position(|&b| b != 0).unwrap_or(value.len());
    crate::wire::left_pad::<P256_LEN>(&value[first..])
        .ok_or_else(|| Error::malformed(what, "value larger than 32 bytes"))
}

/// Parses `TPMT_SIGNATURE` from `TPM2_Sign` and returns the P1363 `r || s` encoding.
pub(crate) fn parse_ecdsa_signature(params: &[u8]) -> Result<[u8; 2 * P256_LEN]> {
    let mut r = Reader::new(params, "TPM signature");
    if r.u16()? != TPM_ALG_ECDSA {
        return Err(r.malformed("not an ECDSA signature"));
    }
    if r.u16()? != TPM_ALG_SHA256 {
        return Err(r.malformed("not a SHA-256 signature"));
    }
    let sig_r = p256_field(r.tpm2b()?, "TPM signature")?;
    let sig_s = p256_field(r.tpm2b()?, "TPM signature")?;
    r.finish()?;
    let mut out = [0u8; 2 * P256_LEN];
    out[..P256_LEN].copy_from_slice(&sig_r);
    out[P256_LEN..].copy_from_slice(&sig_s);
    Ok(out)
}

/// The `TPM2_*` name of a command code, for error messages.
pub(crate) const fn command_name(code: u32) -> &'static str {
    match code {
        TPM_CC_CREATE_PRIMARY => "TPM2_CreatePrimary",
        TPM_CC_CREATE => "TPM2_Create",
        TPM_CC_LOAD => "TPM2_Load",
        TPM_CC_SIGN => "TPM2_Sign",
        TPM_CC_FLUSH_CONTEXT => "TPM2_FlushContext",
        TPM_CC_GET_CAPABILITY => "TPM2_GetCapability",
        _ => "TPM command",
    }
}
