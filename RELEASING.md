# Releasing

`rtorrent-webui` uses **CalVer**: `YYYY.0M.MICRO`

- `YYYY.0M` — release year and zero-padded month (e.g. `2026.06`).
- `MICRO` — the Nth release *within that month*, starting at **0** (resets monthly).

Examples: `2026.06.0`, `2026.06.1`, … then `2026.07.0`.

**Git tags are the source of truth.** The version is baked into the binary at build
time (`-ldflags -X github.com/mlamp/rtorrent-webui/internal/api.Version=<v>`, via the
Dockerfile `VERSION` arg) and used for the image tag, so the **git tag, image tag, and
`/api/version` always agree**. Never hand-pick a version — the release script derives it.

> History note: tags `0.1.0…0.2.6` were the pre-CalVer semver line. CalVer (`2026.06.x`)
> supersedes it; `2026.x` sorts above `0.x`, and `:latest` tracks the newest CalVer build.

## Cut a release

```sh
mise run release          # or: scripts/release.sh
```

The script:
1. computes the next `YYYY.0M.MICRO` from existing git tags,
2. refuses to run on a dirty tree, an existing tag, or a commit that is not on `main`,
3. creates the annotated git tag `<version>` and pushes it.

Override the version explicitly if needed: `scripts/release.sh 2026.06.4`.

The tag starts the [Release workflow](.github/workflows/release.yml). After the
`release` environment is approved, it:
1. builds **multi-arch** (`linux/amd64,linux/arm64`) with the version baked in,
2. pushes `ghcr.io/mlamp/rtorrent-webui:<version>` **and** `:latest`,
3. signs a build provenance attestation for the pushed digest (separate job, `actions/attest`).

Images are published only by this workflow. Never push one by hand: deployments
reject any image without the workflow's attestation. The workflow fails if the tag
already exists in ghcr without one; cut a new tag instead.

## Verify a release

Run it as one block: it stops at the first failed step, so `gh` only runs for a
commit on `main`.

```sh
( set -euo pipefail
  v=<version>
  git fetch --tags origin main
  commit=$(git rev-parse --verify "refs/tags/${v}^{commit}")
  git merge-base --is-ancestor "$commit" refs/remotes/origin/main
  digest=$(docker buildx imagetools inspect "ghcr.io/mlamp/rtorrent-webui:${v}" --format '{{json .Manifest}}' | jq -er .digest)
  gh attestation verify "oci://ghcr.io/mlamp/rtorrent-webui@${digest}" \
    --repo mlamp/rtorrent-webui \
    --cert-identity "https://github.com/mlamp/rtorrent-webui/.github/workflows/release.yml@refs/tags/${v}" \
    --source-ref "refs/tags/${v}" --source-digest "$commit" --signer-digest "$commit" \
    --deny-self-hosted-runners
  echo "verified: ${v} ${digest} from ${commit} on main" )
```

## Check the current version

```sh
mise run version          # git describe --tags --always --dirty
```
