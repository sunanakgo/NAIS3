import { describe, expect, it } from 'vitest'
import {
  NIGHTLY_TAG,
  channelOffers,
  compareVersions,
  isNewerVersion,
  isPrereleaseVersion,
  nightlyChannelFeed,
  pickMacUpdate,
  repoFromUpdateConfig,
  resolveUpdateChannel,
  versionFromUpdateFeed,
  type GithubRelease
} from '../src/shared/app-version'

const nightly = (date: string, run: number, base = '1.0.30'): string =>
  `${base}-nightly.${date}.${run}`

function release(tag: string, extra: Partial<GithubRelease> = {}): GithubRelease {
  const version = tag.replace(/^v/, '')
  return {
    tag_name: tag,
    prerelease: version.includes('-'),
    assets: ['arm64', 'x64'].map((arch) => ({
      name: `nais3-${version}-${arch}-mac.zip`,
      browser_download_url: `https://example.invalid/${version}-${arch}.zip`,
      size: 1
    })),
    ...extra
  }
}

describe('version comparison', () => {
  it('orders stable versions numerically instead of as text', () => {
    expect(compareVersions('1.0.10', '1.0.9')).toBeGreaterThan(0)
    expect(compareVersions('1.1.0', '1.0.99')).toBeGreaterThan(0)
    expect(compareVersions('2.0.0', '10.0.0')).toBeLessThan(0)
    expect(compareVersions('v1.0.29', '1.0.29')).toBe(0)
  })

  it('parses nightly versions instead of treating them as NaN', () => {
    expect(isNewerVersion(nightly('20261101', 3), nightly('20261031', 2))).toBe(true)
    expect(isNewerVersion(nightly('20261031', 10), nightly('20261031', 9))).toBe(true)
    expect(isNewerVersion(nightly('20261031', 2), nightly('20261031', 2))).toBe(false)
    expect(isNewerVersion(nightly('20261030', 7), nightly('20261031', 2))).toBe(false)
    // The next patch's nightly outranks the stable release it follows.
    expect(isNewerVersion(nightly('20261031', 2), '1.0.29')).toBe(true)
  })

  it('ranks a release above its own prereleases', () => {
    expect(isNewerVersion('1.0.30', nightly('20261031', 2))).toBe(true)
    expect(isNewerVersion(nightly('20261231', 99), '1.0.30')).toBe(false)
    expect(compareVersions('1.0.30-nightly.1', '1.0.30-nightly.1.1')).toBeLessThan(0)
    expect(compareVersions('1.0.30-alpha', '1.0.30-nightly')).toBeLessThan(0)
    expect(compareVersions('1.0.30-nightly.2', '1.0.30-nightly.x')).toBeLessThan(0)
  })

  it('never reports an unparsable tag as newer', () => {
    for (const tag of ['', 'latest', '1.0', '1.0.30.1', 'v1.0.x', '01.0.30']) {
      expect(isNewerVersion(tag, '1.0.0')).toBe(false)
    }
  })
})

describe('update channel', () => {
  it('uses the stored channel, else the one the running build came from', () => {
    expect(resolveUpdateChannel(null, '1.0.29')).toBe('stable')
    expect(resolveUpdateChannel(null, nightly('20261031', 2))).toBe('nightly')
    expect(resolveUpdateChannel('nightly', '1.0.29')).toBe('nightly')
    expect(resolveUpdateChannel('stable', nightly('20261031', 2))).toBe('stable')
    expect(resolveUpdateChannel('canary', '1.0.29')).toBe('stable')
    expect(isPrereleaseVersion('1.0.29+build.7')).toBe(false)
  })

  it('offers newer nightly builds on the nightly channel', () => {
    expect(channelOffers('nightly', nightly('20261101', 3), '1.0.29')).toBe(true)
    expect(channelOffers('nightly', nightly('20261101', 3), nightly('20261031', 2))).toBe(true)
    expect(channelOffers('nightly', nightly('20261031', 2), nightly('20261031', 2))).toBe(false)
    expect(channelOffers('nightly', nightly('20261030', 1), nightly('20261031', 2))).toBe(false)
    expect(channelOffers('nightly', 'latest', '1.0.29')).toBe(false)
  })

  it('offers a stable release on the nightly channel once it overtakes the running build', () => {
    // 1.0.30 was released in the afternoon, after the morning's 1.0.30 nightly build.
    expect(channelOffers('nightly', '1.0.30', nightly('20261031', 2))).toBe(true)
    expect(channelOffers('nightly', '1.0.30', '1.0.29')).toBe(true)
    // Never back to the stable release the nightly build follows.
    expect(channelOffers('nightly', '1.0.29', nightly('20261031', 2))).toBe(false)
    expect(channelOffers('nightly', '1.0.30', nightly('20261101', 1, '1.0.31'))).toBe(false)
    expect(channelOffers('nightly', '1.0.30', '1.0.30')).toBe(false)
  })

  it('offers newer stable releases on the stable channel', () => {
    expect(channelOffers('stable', '1.0.30', '1.0.29')).toBe(true)
    expect(channelOffers('stable', '1.0.29', '1.0.29')).toBe(false)
    expect(channelOffers('stable', '1.0.28', '1.0.29')).toBe(false)
    expect(channelOffers('stable', nightly('20261101', 3), '1.0.29')).toBe(false)
  })

  it('keeps a nightly build on the stable channel until a newer stable release', () => {
    const current = nightly('20261031', 2)
    // The nightly is the next patch's prerelease. The stable release it follows is older and may
    // not open the database the nightly build migrated, so it is never offered.
    expect(channelOffers('stable', '1.0.29', current)).toBe(false)
    expect(channelOffers('stable', 'v1.0.29', current)).toBe(false)
    expect(channelOffers('stable', '1.0.30', current)).toBe(true)
    expect(channelOffers('stable', 'v1.0.30', current)).toBe(true)
    expect(channelOffers('stable', nightly('20261101', 3), current)).toBe(false)
  })
})

describe('macOS update selection', () => {
  const current = nightly('20261031', 2)

  it('picks the newest nightly for the running architecture, whatever the list order', () => {
    const releases = [
      release(`v${nightly('20261101', 3)}`),
      release(`v${nightly('20261102', 4)}`),
      release(`v${current}`),
      release(`v${nightly('20261030', 1)}`)
    ]
    const update = pickMacUpdate(releases, current, 'arm64', 'nightly')
    expect(update?.version).toBe(nightly('20261102', 4))
    expect(update?.asset.name).toBe(`nais3-${nightly('20261102', 4)}-arm64-mac.zip`)
    expect(pickMacUpdate(releases, current, 'x64', 'nightly')?.asset.name).toContain('-x64-mac.zip')
  })

  it('gives the nightly channel a stable release only when it is the newest', () => {
    expect(pickMacUpdate([release('v1.0.29')], current, 'arm64', 'nightly')).toBeNull()
    expect(
      pickMacUpdate([release('v1.0.30'), release('v1.0.29')], current, 'arm64', 'nightly')?.version
    ).toBe('1.0.30')
    expect(
      pickMacUpdate(
        [release('v1.0.30'), release(`v${nightly('20261101', 3, '1.0.31')}`)],
        current,
        'arm64',
        'nightly'
      )?.version
    ).toBe(nightly('20261101', 3, '1.0.31'))
  })

  it('keeps the stable channel on stable releases', () => {
    expect(pickMacUpdate([release('v1.0.30')], '1.0.29', 'arm64', 'stable')?.version).toBe('1.0.30')
    expect(pickMacUpdate([release('v1.0.29')], '1.0.29', 'arm64', 'stable')).toBeNull()
    expect(
      pickMacUpdate([release(`v${nightly('20261101', 3)}`)], '1.0.29', 'arm64', 'stable')
    ).toBeNull()
  })

  it('keeps a nightly build on the stable channel until a newer stable release', () => {
    expect(pickMacUpdate([release('v1.0.29')], current, 'arm64', 'stable')).toBeNull()
    expect(pickMacUpdate([release('v1.0.30')], current, 'arm64', 'stable')?.version).toBe('1.0.30')
  })

  it('reads the nightly release version from its ZIP names', () => {
    const next = nightly('20261101', 3)
    const rolling = (...versions: string[]): GithubRelease => ({
      tag_name: NIGHTLY_TAG,
      prerelease: true,
      assets: versions.flatMap((version) =>
        ['arm64', 'x64'].map((arch) => ({
          name: `nais3-${version}-${arch}-mac.zip`,
          browser_download_url: `https://example.invalid/${version}-${arch}.zip`,
          size: 1
        }))
      )
    })
    const update = pickMacUpdate([rolling(next)], current, 'arm64', 'nightly')
    expect(update?.version).toBe(next)
    expect(update?.asset.name).toBe(`nais3-${next}-arm64-mac.zip`)
    expect(pickMacUpdate([rolling(current)], current, 'arm64', 'nightly')).toBeNull()
    // Mid-replacement the release holds both builds; the newer one is picked either way.
    expect(pickMacUpdate([rolling(current, next)], current, 'x64', 'nightly')?.asset.name).toBe(
      `nais3-${next}-x64-mac.zip`
    )
    expect(pickMacUpdate([rolling(next, current)], current, 'x64', 'nightly')?.version).toBe(next)
    // A stable app reaches the nightly release only once the nightly channel is chosen.
    expect(pickMacUpdate([rolling(next)], '1.0.29', 'arm64', 'stable')).toBeNull()
    expect(pickMacUpdate([rolling(next)], '1.0.29', 'arm64', 'nightly')?.version).toBe(next)
  })

  it('skips drafts, releases without a matching ZIP, and malformed tags', () => {
    const newer = `v${nightly('20261101', 3)}`
    expect(pickMacUpdate([release(newer, { draft: true })], current, 'arm64', 'nightly')).toBeNull()
    expect(pickMacUpdate([release(newer, { assets: [] })], current, 'arm64', 'nightly')).toBeNull()
    expect(pickMacUpdate([release(newer)], current, 'universal', 'nightly')).toBeNull()
    expect(
      pickMacUpdate([{ tag_name: undefined }, release('latest')], current, 'arm64', 'nightly')
    ).toBeNull()
  })
})

describe('nightly channel feed on Windows and Linux', () => {
  it('reads the version an update feed announces', () => {
    const feed = [
      `version: ${nightly('20261101', 3)}`,
      'files:',
      `  - url: nais3-${nightly('20261101', 3)}-setup.exe`,
      "releaseDate: '2026-11-01T00:07:00.000Z'",
      ''
    ].join('\n')
    expect(versionFromUpdateFeed(feed)).toBe(nightly('20261101', 3))
    expect(versionFromUpdateFeed("version: '1.0.30'\n")).toBe('1.0.30')
    expect(versionFromUpdateFeed('version: latest\n')).toBeNull()
    expect(versionFromUpdateFeed('<html>Not Found</html>')).toBeNull()
  })

  it('reads the stable feed only when its release is newer than the nightly build', () => {
    expect(nightlyChannelFeed(nightly('20261101', 3), '1.0.29')).toBe('nightly')
    expect(nightlyChannelFeed(nightly('20261101', 3), '1.0.30')).toBe('stable')
    expect(nightlyChannelFeed(nightly('20261102', 4, '1.0.31'), '1.0.30')).toBe('nightly')
    expect(nightlyChannelFeed(null, '1.0.30')).toBe('stable')
    expect(nightlyChannelFeed(nightly('20261101', 3), null)).toBe('nightly')
    expect(nightlyChannelFeed(null, null)).toBe('nightly')
  })
})

describe('update repository from app-update.yml', () => {
  it('reads the repository electron-builder wrote for the build', () => {
    const config = [
      'owner: SameDesu123',
      'repo: NAIS3',
      'provider: github',
      'updaterCacheDirName: nais3-updater',
      ''
    ].join('\n')
    expect(repoFromUpdateConfig(config)).toBe('SameDesu123/NAIS3')
    expect(repoFromUpdateConfig('provider: \'github\'\nowner: "a.b-c"\nrepo: d_e\n')).toBe(
      'a.b-c/d_e'
    )
  })

  it('rejects other providers and incomplete or unsafe values', () => {
    expect(repoFromUpdateConfig('provider: generic\nowner: a\nrepo: b\n')).toBeNull()
    expect(repoFromUpdateConfig('provider: github\nowner: a\n')).toBeNull()
    expect(repoFromUpdateConfig('provider: github\nowner: a/../b\nrepo: c\n')).toBeNull()
    expect(repoFromUpdateConfig('')).toBeNull()
  })
})
