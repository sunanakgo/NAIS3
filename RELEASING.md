# Release procedure

Production releases use a stable version such as `1.0.26` in `package.json` and
the matching tag `v1.0.26`. The Release workflow builds **drafts only**.

## Android signing setup

Before pushing a release tag, configure the **android-release** environment in the
repository that publishes the release (Settings → Environments). Restrict deployment
to selected tags matching `v*` and allow only trusted maintainers to create release
tags. Add the following **environment secrets**. Keep the production key out of
repository-wide secrets so branch builds cannot use it.

| Secret                      | Value                                                        |
| --------------------------- | ------------------------------------------------------------ |
| `ANDROID_KEYSTORE_BASE64`   | The complete signing keystore encoded as one line of Base64. |
| `ANDROID_KEYSTORE_PASSWORD` | Password to open the keystore.                               |
| `ANDROID_KEY_ALIAS`         | Alias of the private key used to sign the APK.               |
| `ANDROID_KEY_PASSWORD`      | Optional. Defaults to the keystore password.                 |

Reuse the same [Android app signing key](https://developer.android.com/studio/publish/app-signing)
for every update. If this is the first distribution and no key exists, generate
one on a trusted machine outside the checkout. For example, with a JDK installed,
run the following command and enter the password at the prompt.

```sh
keytool -genkeypair -keystore nais3-release.p12 -storetype PKCS12 \
  -alias nais3 -keyalg RSA -keysize 3072 -validity 10000
```

For this example the alias is `nais3`. Use `openssl base64 -A -in nais3-release.p12`
in a private terminal to obtain the first secret. Anyone with the Base64 string
can recover the keystore file. Keep an encrypted backup of the key and credentials
outside the repository. Never commit them or include them in logs or release notes.

## Prepare

1. Merge the intended fixes and update `package.json` plus `release-notes/v<version>.md`.
   Include `NAIS3-<version>-android-beta.apk` in the Android beta download instructions.
2. Verify author and committer identity, a clean worktree, CI results, and the exact
   commit SHA to tag. Local uncommitted fixes are not included in a tag build.
3. Run `pnpm test` (including real SQLite integration tests) and `pnpm run build`.
4. Tag only the reviewed commit and push only that tag.

## Automated draft checks

The tag workflow checks the tag/app version and release notes, and refuses to
modify an already published release. Desktop builds run separately on Windows x64,
Mac ARM64, Mac Intel x64, and Linux x64. Each runs tests and typechecking, packages
with `--publish never`, and exercises the shipped SQLite/sharp dependencies with
the packaged Electron executable in Node mode.

Mac builds additionally verify native module architecture. Android runs typechecking
and Vitest, builds the web app, and produces an unsigned release APK. A separate
`sign-android` job aligns, signs and verifies it with Android SDK tools. Missing
required secrets or a signing failure blocks the entire draft. The release job
downloads only `dist-*` artifacts, excluding screenshots and the unsigned APK.
The final aggregation must contain exactly these ten files:

- `latest.yml`
- `nais3-<version>-setup.exe`
- `nais3-<version>-setup.exe.blockmap`
- `nais3-<version>-arm64.dmg`
- `nais3-<version>-arm64-mac.zip`
- `nais3-<version>-x64.dmg`
- `nais3-<version>-x64-mac.zip`
- `latest-linux.yml`
- `nais3-<version>-x86_64.AppImage`
- `NAIS3-<version>-android-beta.apk`

The validator checks Windows and Linux update metadata version, file paths, sizes,
and SHA-512, the AppImage header, Mac ZIP bundle paths, identifiers and versions,
and the Android manifest and app code in the APK. The Linux build also extracts
the AppImage and repeats the packaged-app smoke test on its
contents. Run the validator locally against the downloaded draft files with
`node scripts/verify-release.mjs assets all <directory>`.

To exercise the builds before tagging, run the Release workflow manually (Actions →
Release → Run workflow) on the branch to test. A manual run builds and validates every
platform and keeps the files as workflow artifacts, but skips the tag checks and never
creates or modifies a release. This dry run uses a one-off key for the Android
preview (`-testkey.apk`) and skips production signing. It cannot validate the
`android-release` secrets.

## Review and publish

Download and test the **draft's actual artifacts** before publishing. Check clean
installation and upgrade from the previous version on each supported platform,
including stored language, account access, database migration/backup, and restart.
Use a copy of an existing workspace when testing migration.

For Android, compare the SHA-256 certificate fingerprint from
`apksigner verify --print-certs <apk>` with the trusted signing certificate
(`keytool -list -v -keystore nais3-release.p12 -alias nais3` for the example above).
Test an in-place upgrade from the previous release when available. A preview
signed with a different key requires uninstalling first, so export a backup
before removing it.

Publishing as the latest stable release is a separate, explicit action. Once public,
check `/releases/latest`, public asset downloads, and the old application's update
detection/download/restart. Development mode does not exercise the updater, and old
apps cannot discover a private draft through the public update feed.

After publication, do not replace binaries or move the tag. If a defect is found,
stop further distribution and ship a higher-version compatible fix. Schema v18
cannot be opened by apps supporting only v17. Restoring a pre-migration database is
a separate recovery action and does not retain work performed after the snapshot.

## Nightly builds

Nightly builds are the one exception to the rules above. The Nightly workflow
(`.github/workflows/nightly.yml`) publishes a single public prerelease under the
`nightly` tag. On each run it replaces that release's binaries and moves the tag to
the new commit, which is what the "do not replace binaries or move the tag" rule
forbids for stable releases. Every other release, its tag and its files stay as
published.

The workflow runs every day around 09:00 KST, and only when `main` has new commits
since the last nightly build. It can also be run by hand from Actions → Nightly, but
only on `main`; a run on any other branch builds nothing. This way every nightly
binary comes from a reviewed commit that stays in the public history, as the GPL
requires. The `force` input rebuilds the current commit.

A nightly build is versioned as the next patch release's prerelease, for example
`1.0.35-nightly.20261203.42` when `package.json` says `1.0.34`. Only this build
carries that version; the commit keeps its stable version. The release is marked
as a prerelease and never as latest, so `/releases/latest` and the stable update
channel never see it.

Nightlies use the same desktop build workflow and validate the nine desktop
files with `node scripts/verify-release.mjs assets desktop <directory>`. They
skip Android builds and signing. The publish job uploads the new installers
beside the old ones, then the update feeds, and only then moves the tag and
deletes the old files. If an upload fails, the tag stays where it was and the
next scheduled run builds again.

Apps on the nightly channel back up the database before each update, including the
update that takes them from a nightly build to a newer stable release. The updater
never installs an older version on either channel: someone who switches back to
stable keeps their nightly build until a stable release newer than it is published.
That release contains every migration the nightly build ran, unless one was reverted
before the release; the backup taken before that update keeps the nightly-era data
for that case.

Before a stable release, nothing nightly-specific needs to happen. Nightly users
receive the stable release once it is published as latest, because it is newer than
any nightly build of that version.
