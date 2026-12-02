# Test signing key (not a secret)

`maglev-test.jks` signs every APK and app bundle CI builds. Its password is `maglev-test` and its alias is
`maglev-test`; both are written in `.github/workflows/ci.yml` on purpose.

It is not the release key and protects nothing. Pull request and branch builds signed with it install as
`com.maglev.pr` ("Maglev PR"), next to the real app. Builds of `dev` and `main` are re-signed with the release key
before anyone gets them. Never use this key for anything you publish.

Certificate SHA-256: `f37c9fbb12fc035de09fc526144e7907335eed199b4e685e3fff19618d748a98`
