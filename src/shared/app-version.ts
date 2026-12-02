/**
 * App versions and update channels.
 *
 * Stable and nightly builds are the same app with the same workspace. The update channel picks
 * which releases the updater offers: the stable channel reads the latest release, the nightly
 * channel reads the one rolling nightly release (.github/workflows/nightly.yml).
 */

export type UpdateChannel = 'stable' | 'nightly'

/** Settings key for the chosen channel */
export const UPDATE_CHANNEL_KEY = 'update_channel'

interface ParsedVersion {
  core: [number, number, number]
  pre: string[]
}

const VERSION =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/

function parseVersion(version: string): ParsedVersion | null {
  const m = VERSION.exec(version.trim())
  if (!m) return null
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] }
}

export function isPrereleaseVersion(version: string): boolean {
  return (parseVersion(version)?.pre.length ?? 0) > 0
}

/**
 * The channel stored in settings, or the one the running build came from: a nightly build
 * someone installed by hand keeps following nightly builds until they choose the stable channel.
 */
export function resolveUpdateChannel(stored: string | null, version: string): UpdateChannel {
  if (stored === 'stable' || stored === 'nightly') return stored
  return isPrereleaseVersion(version) ? 'nightly' : 'stable'
}

/**
 * Whether the channel should offer `candidate` to an app running `current`. The nightly
 * channel offers any newer version: newer nightly builds, and a stable release that has
 * overtaken the installed nightly, so a release published after the morning build reaches
 * nightly users that day (electron-builder's beta channel also takes "latest" releases). The
 * stable channel offers newer stable releases only.
 *
 * Neither channel ever offers an older version. A nightly build of 1.0.31 sorts below 1.0.31, so
 * someone who switches back to stable keeps their nightly build until 1.0.31 is released. That
 * release is cut from a main branch that already holds every migration the nightly build ran, so
 * it opens the database as the nightly build left it. Going back to an older stable release
 * instead could land on an app that predates the downgrade restore (findDowngradeBackup) and
 * cannot open the database at all.
 */
export function channelOffers(channel: UpdateChannel, candidate: string, current: string): boolean {
  if (channel === 'stable' && isPrereleaseVersion(candidate)) return false
  return isNewerVersion(candidate, current)
}

/** Semver precedence: negative when a < b. Unparsable versions sort below every valid one. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  if (!pa || !pb) return (pa ? 1 : 0) - (pb ? 1 : 0)
  for (let i = 0; i < 3; i++) {
    if (pa.core[i] !== pb.core[i]) return pa.core[i] - pb.core[i]
  }
  // A release outranks its own prereleases: 1.0.30 > 1.0.30-nightly.1
  if (!pa.pre.length || !pb.pre.length) return pb.pre.length - pa.pre.length
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i]
    const y = pb.pre[i]
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1
    if (x === y) continue
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny) return Number(x) - Number(y)
    if (nx !== ny) return nx ? -1 : 1
    return x < y ? -1 : 1
  }
  return 0
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return parseVersion(candidate) !== null && compareVersions(candidate, current) > 0
}

export interface ReleaseAsset {
  name: string
  browser_download_url: string
  size: number
}

export interface GithubRelease {
  tag_name?: string
  draft?: boolean
  prerelease?: boolean
  assets?: ReleaseAsset[]
}

/**
 * The tag of the one nightly release. The nightly workflow (.github/workflows/nightly.yml) moves
 * it to each new build and replaces the release's files, so nightly builds read their updates
 * from it.
 */
export const NIGHTLY_TAG = 'nightly'

/**
 * The release a Mac app should update to on `channel`, or null (see channelOffers).
 * A versioned tag gives the release's version; the nightly release's tag (NIGHTLY_TAG) does not,
 * so its ZIP name (nais3-<version>-<arch>-mac.zip) does.
 */
export function pickMacUpdate(
  releases: GithubRelease[],
  currentVersion: string,
  arch: string,
  channel: UpdateChannel
): { version: string; asset: ReleaseAsset } | null {
  let best: { version: string; asset: ReleaseAsset } | null = null
  for (const release of releases) {
    if (release.draft) continue
    const tagVersion = String(release.tag_name ?? '').replace(/^v/, '')
    const tagged = parseVersion(tagVersion) !== null
    // 아키텍처에 맞는 mac zip (예: nais3-1.0.1-arm64-mac.zip). While the nightly release is being
    // replaced it holds two builds' ZIPs; the newer one wins.
    for (const asset of release.assets ?? []) {
      if (!asset.name.endsWith(`${arch}-mac.zip`)) continue
      const version = tagged
        ? tagVersion
        : (asset.name.match(/^nais3-(.+)-[^-]+-mac\.zip$/)?.[1] ?? '')
      if (!channelOffers(channel, version, currentVersion)) continue
      if (best && compareVersions(version, best.version) <= 0) continue
      best = { version, asset }
    }
  }
  return best
}

/** The `version` an electron-builder update feed (latest.yml, latest-linux.yml) announces, or null. */
export function versionFromUpdateFeed(yaml: string): string | null {
  const version = /^version:\s*['"]?([^'"\s]+)['"]?\s*$/m.exec(yaml)?.[1]
  return version && parseVersion(version) !== null ? version : null
}

/**
 * Which feed electron-updater should read on the nightly channel: the nightly release's, unless
 * the latest stable release is newer than the nightly build it holds. A feed that could not be
 * read is null and loses to one that could.
 */
export function nightlyChannelFeed(
  nightlyVersion: string | null,
  stableVersion: string | null
): UpdateChannel {
  if (stableVersion === null || parseVersion(stableVersion) === null) return 'nightly'
  if (nightlyVersion === null || parseVersion(nightlyVersion) === null) return 'stable'
  return compareVersions(stableVersion, nightlyVersion) > 0 ? 'stable' : 'nightly'
}

/** `owner/repo` from electron-builder's app-update.yml, which a nightly build points at the repository that built it. */
export function repoFromUpdateConfig(yaml: string): string | null {
  const field = (key: string): string | undefined =>
    new RegExp(`^${key}:\\s*['"]?([A-Za-z0-9._-]+)['"]?\\s*$`, 'm').exec(yaml)?.[1]
  if (field('provider') !== 'github') return null
  const owner = field('owner')
  const repo = field('repo')
  return owner && repo ? `${owner}/${repo}` : null
}
