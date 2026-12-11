# Vault cryptography format v1

Status: tested foundation, not an unlocked clinical runtime or a certification.

- AES-256-GCM uses 32-byte keys, random 12-byte nonces and 16-byte tags. Envelopes contain
  `version`, `keyVersion`, `nonce`, `ciphertext`, `tag` only. Binary fields use canonical
  unpadded base64url. Plaintext is capped at 1 MiB per envelope; AAD at 16 KiB.
- Authenticated bytes are RFC 8785 canonical JSON of `{version:1,keyVersion,context}`.
  Callers must include vault/fact/stream/scope/device identity, sequences and schema versions
  in context. The store must define and validate that header before it accepts durable facts.
- Content hashes cover canonical `{context,envelope}`. The hash is not authentication by itself.
- HKDF-SHA-256 uses the vault ID as salt and `pluma-health/<purpose>` as info. Independent
  random patient keys are wrapped with a dedicated derived key. Scope, key identity, patient
  key version and wrapping version are authenticated. Retained old versions remain readable.
- Blind indexes are HMAC-SHA-256 over `namespace || 0x00 || normalizedValue`. Namespaces
  cannot contain NUL. Normalization and uniqueness belong to the domain layer, not crypto.
- Recovery uses raw Argon2id v19 output, never a persisted password verifier. Creation calibrates
  passes toward 350 ms with a 64 MiB, three-pass, one-lane floor. Input maxima: 256 MiB,
  ten passes, four lanes, 16-byte salt. These bounds are checked before allocation/derivation.
  Recovery AAD binds the complete KDF configuration, vault ID, VMK version and format.
- VMK and patient DEKs are random 256-bit values. Recovery rewrap changes no clinical envelope.
- Device keys use ML-DSA-65 (FIPS 204). Keys use canonical DER (SPKI public, seed-form PKCS8 private), encoded as unpadded base64url. Signatures are 3,309 bytes.
  DER with trailing data is refused. Private keys require an encrypted key envelope before storage.
- Canonicalization uses the pinned `canonicalize` package from `package.json`. Reject non-JSON values, non-finite numbers,
  lone surrogates, accessors, sparse arrays and excessive depth/size instead of signing ambiguous
  representations. Always consume the canonical authenticated representation after validation.

Keys and intermediate mutable buffers are cleared where practical. JavaScript strings, native
crypto copies and a compromised unlocked process cannot be reliably zeroized or protected here.
File-level metadata leaks, nonce uniqueness across durable writes, device enrollment/revocation,
checkpoint anchoring and concurrency-limited unlock endpoints remain storage/runtime duties.

Evidence: 16 tests / 10,139 assertions; RFC 9106, RFC 5869 and NIST vectors; independent WebCrypto
authentication; bytewise nonce/ciphertext/tag mutation; wrong-key/scope/version controls; 10,000
fresh nonce samples; recovery rewrap. In an isolated copied implementation, omitting GCM final
authentication makes four security tests fail. No lowest-hardware or external crypto audit is claimed.
