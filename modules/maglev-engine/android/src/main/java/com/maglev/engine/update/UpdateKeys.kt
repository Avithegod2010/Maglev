package com.maglev.engine.update

/**
 * The public halves of the update key and its backup: ECDSA P-256, as base64 of the DER SubjectPublicKeyInfo, the
 * same shape as the source list key in lists/ListKeys.kt. Every release's `maglev-update.json` is signed with one of
 * them (`SHA256withECDSA`, base64 of the DER signature in `maglev-update.json.sig`).
 *
 * The update key decides which release should install: it can hide a release, pull one, or change its minSdk. It can
 * never make a foreign or older APK install; the APK signing certificate pinned in [ReleaseSigner] and Android's own
 * checks decide that.
 *
 * The backup key's private half is kept offline. When the main key is lost, the release workflow signs with the
 * backup from the next release on, and phones already trust it.
 *
 * Until a real key is filled in, a value stays [PLACEHOLDER] and is ignored. With no key at all the picker verifies
 * nothing, so it offers nothing and says why: it fails closed. The value to paste is the one-line base64 the release
 * workflow prints for the public key (`openssl ec -in key.pem -pubout -outform DER | base64 -w0`).
 */
object UpdateKeys {
    const val PLACEHOLDER = "UPDATE_PUBLIC_KEY_NOT_SET"

    /** The main update key. Fill in before the stepping stone release is built. */
    const val MAIN_SPKI_B64 = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEzNpj6C0Avfr9JSXNaQPpjaNVAR4FeHF04PE/yWEnTKGjMj87tpVxdIkvhfwN4STBh3ixP5Kf8qNSuEP1g42gQw=="

    /** The backup update key, whose private half is kept offline. */
    const val BACKUP_SPKI_B64 = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEtjd5MYS1L+EWGSfpw19e3rVmoPJKzIK7rWla2Odap3ics+69wXx+I6yVfLLizo8SdDBlhpIiohY0gE25jaDLjQ=="

    /** The keys a manifest may be signed with, main first. Empty while both are placeholders. */
    fun pinned(): List<String> = listOf(MAIN_SPKI_B64, BACKUP_SPKI_B64).filter { it.isNotBlank() && it != PLACEHOLDER }
}
