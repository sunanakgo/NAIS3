# Release procedure

Production releases use a stable version such as `1.0.26` in `package.json` and
the matching tag `v1.0.26`. The Release workflow builds **drafts only**.

## Prepare

1. Merge the intended fixes and update `package.json` plus `release-notes/v<version>.md`.
2. Verify author and committer identity, a clean worktree, CI results, and the exact
   commit SHA to tag. Local uncommitted fixes are not included in a tag build.
3. Run `pnpm test` (including real SQLite integration tests) and `pnpm run build`.
4. Tag only the reviewed commit and push only that tag.

## Automated draft checks

The tag workflow checks the tag/app version and release notes, and refuses to
modify an already published release. Builds run separately on Windows x64,
Mac ARM64, Mac Intel x64, and Linux x64. Every platform runs tests and typechecking, packages
with `--publish never`, and exercises the shipped SQLite/sharp dependencies with
the packaged Electron executable in Node mode.

Mac builds additionally verify native module architecture. Each platform validates
its assets; the final aggregation must contain exactly these nine files:

- `latest.yml`
- `nais3-<version>-setup.exe`
- `nais3-<version>-setup.exe.blockmap`
- `nais3-<version>-arm64.dmg`
- `nais3-<version>-arm64-mac.zip`
- `nais3-<version>-x64.dmg`
- `nais3-<version>-x64-mac.zip`
- `latest-linux.yml`
- `nais3-<version>-x86_64.AppImage`

The validator checks Windows and Linux update metadata version, file paths, sizes,
and SHA-512, the AppImage header, and Mac ZIP bundle paths, identifiers, and versions. The
Linux build also extracts the AppImage and repeats the packaged-app smoke test on its
contents. Run the validator locally against the downloaded draft files with
`node scripts/verify-release.mjs assets all <directory>`.

To exercise the builds before tagging, run the Release workflow manually (Actions →
Release → Run workflow) on the branch to test. A manual run builds and validates every
platform and keeps the files as workflow artifacts, but skips the tag checks and never
creates or modifies a release.

## Review and publish

Download and test the **draft's actual artifacts** before publishing. Check clean
installation and upgrade from the previous version on each supported platform,
including stored language, account access, database migration/backup, and restart.
Use a copy of an existing workspace when testing migration.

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

The same build workflow as for stable releases builds, tests and checks every
platform. The publish job uploads the new installers beside the old ones, then the
update feeds, and only then moves the tag and deletes the old files. If an upload
fails, the tag stays where it was and the next scheduled run builds again.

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
