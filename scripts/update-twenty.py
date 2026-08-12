#!/usr/bin/env python3
"""Resolve and apply one coordinated Twenty image upgrade.

With no version argument, the newest stable GitHub release that also has a
published multi-architecture Docker image is selected. ``--check`` validates
the image already pinned in the repository without changing files.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import subprocess
from typing import NoReturn
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parents[1]
SERVER_DOCKERFILE = ROOT / "services/server/Dockerfile"
WORKER_DOCKERFILE = ROOT / "services/worker/Dockerfile"
UPDATE_FILES = (
    ROOT / "README.md",
    ROOT / "docs/ai-provider.md",
    ROOT / "docs/bootstrap.md",
    ROOT / "docs/email-delivery.md",
    ROOT / "docs/environment.md",
    ROOT / "docs/google-connection.md",
    ROOT / "scripts/verify.sh",
    SERVER_DOCKERFILE,
    WORKER_DOCKERFILE,
)
IMAGE_RE = re.compile(
    r"^FROM twentycrm/twenty:(v\d+\.\d+\.\d+)@sha256:([0-9a-f]{64})$",
)
VERSION_RE = re.compile(r"^(?:twenty/)?v?(\d+)\.(\d+)\.(\d+)$")
MANIFEST_ACCEPT = ", ".join(
    (
        "application/vnd.oci.image.index.v1+json",
        "application/vnd.docker.distribution.manifest.list.v2+json",
    ),
)


class ImageUnavailable(Exception):
    pass


def fail(message: str) -> NoReturn:
    raise SystemExit(f"update-twenty: {message}")


def request_json(url: str, *, headers: dict[str, str] | None = None) -> tuple[object, object]:
    request_headers = {"User-Agent": "rizvanolli-crm-updater"}
    if headers:
        request_headers.update(headers)
    request = Request(url, headers=request_headers)
    with urlopen(request, timeout=30) as response:
        return json.load(response), response.headers


def normalize_version(raw: str) -> str:
    match = VERSION_RE.fullmatch(raw.strip())
    if match is None:
        fail(f"invalid stable version: {raw!r}")
    return f"v{match.group(1)}.{match.group(2)}.{match.group(3)}"


def version_key(version: str) -> tuple[int, int, int]:
    match = VERSION_RE.fullmatch(version)
    if match is None:
        fail(f"invalid version returned by GitHub: {version!r}")
    return tuple(int(part) for part in match.groups())


def stable_tags() -> list[str]:
    versions: set[str] = set()
    result = subprocess.run(
        [
            "git",
            "ls-remote",
            "--tags",
            "https://github.com/twentyhq/twenty.git",
            "refs/tags/twenty/v*",
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    for line in result.stdout.splitlines():
        _, reference = line.split(maxsplit=1)
        tag = reference.removeprefix("refs/tags/").removesuffix("^{}")
        if VERSION_RE.fullmatch(tag):
            versions.add(normalize_version(tag))
    if not versions:
        fail("GitHub returned no stable Twenty tags")
    return sorted(versions, key=version_key, reverse=True)


def registry_token() -> str:
    token_response, _ = request_json(
        "https://auth.docker.io/token?"
        + urlencode(
            {
                "service": "registry.docker.io",
                "scope": "repository:twentycrm/twenty:pull",
            },
        ),
    )
    if not isinstance(token_response, dict) or not isinstance(token_response.get("token"), str):
        fail("Docker Hub returned no pull token")
    return token_response["token"]


def resolve_image(version: str, token: str) -> str:
    url = f"https://registry-1.docker.io/v2/twentycrm/twenty/manifests/{quote(version)}"
    try:
        manifest, headers = request_json(
            url,
            headers={"Authorization": f"Bearer {token}", "Accept": MANIFEST_ACCEPT},
        )
    except HTTPError as error:
        if error.code == 404:
            raise ImageUnavailable(version) from error
        raise

    digest = headers.get("Docker-Content-Digest")
    if not isinstance(digest, str) or re.fullmatch(r"sha256:[0-9a-f]{64}", digest) is None:
        fail(f"Docker Hub returned no immutable digest for {version}")
    if not isinstance(manifest, dict) or not isinstance(manifest.get("manifests"), list):
        fail(f"{version} is not a multi-architecture image index")

    platforms = {
        (entry.get("platform", {}).get("os"), entry.get("platform", {}).get("architecture"))
        for entry in manifest["manifests"]
        if isinstance(entry, dict) and isinstance(entry.get("platform"), dict)
    }
    required = {("linux", "amd64"), ("linux", "arm64")}
    missing = required - platforms
    if missing:
        rendered = ", ".join(f"{os_name}/{arch}" for os_name, arch in sorted(missing))
        fail(f"{version} is missing required platform(s): {rendered}")

    return f"twentycrm/twenty:{version}@{digest}"


def current_image() -> tuple[str, str]:
    references: list[tuple[str, str]] = []
    for dockerfile in (SERVER_DOCKERFILE, WORKER_DOCKERFILE):
        first_line = dockerfile.read_text().splitlines()[0]
        match = IMAGE_RE.fullmatch(first_line)
        if match is None:
            fail(f"invalid Twenty image reference in {dockerfile.relative_to(ROOT)}")
        references.append((match.group(1), f"twentycrm/twenty:{match.group(1)}@sha256:{match.group(2)}"))
    if references[0] != references[1]:
        fail("server and worker image references differ")
    return references[0]


def choose_target(requested: str | None, token: str) -> tuple[str, str]:
    if requested:
        version = normalize_version(requested)
        try:
            return version, resolve_image(version, token)
        except ImageUnavailable:
            fail(f"Docker image is not published for {version}")

    for version in stable_tags():
        try:
            return version, resolve_image(version, token)
        except ImageUnavailable:
            continue
    fail("no stable GitHub release has a published Docker image")


def apply_update(old_version: str, old_image: str, new_version: str, new_image: str) -> None:
    old_digest = old_image.rsplit("@sha256:", 1)[1]
    new_digest = new_image.rsplit("@sha256:", 1)[1]
    changed: list[str] = []

    for path in UPDATE_FILES:
        original = path.read_text()
        updated = original.replace(old_version, new_version).replace(old_digest, new_digest)
        if updated != original:
            path.write_text(updated)
            changed.append(str(path.relative_to(ROOT)))

    if SERVER_DOCKERFILE.read_text().splitlines()[0] != f"FROM {new_image}":
        fail("server Dockerfile did not receive the resolved image")
    if WORKER_DOCKERFILE.read_text().splitlines()[0] != f"FROM {new_image}":
        fail("worker Dockerfile did not receive the resolved image")
    if not changed:
        fail("target differs but no files changed")

    print(f"update-twenty: {old_version} -> {new_version}")
    print(f"update-twenty: pinned {new_image}")
    print("update-twenty: updated " + ", ".join(changed))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("version", nargs="?", help="target stable version (defaults to newest deployable)")
    parser.add_argument("--check", action="store_true", help="validate the current pin without writing")
    args = parser.parse_args()

    if args.check and args.version:
        fail("--check does not accept a target version")

    current_version, pinned_image = current_image()
    token = registry_token()

    if args.check:
        resolved_image = resolve_image(current_version, token)
        if resolved_image != pinned_image:
            fail(f"pinned digest does not match Docker Hub: expected {resolved_image}")
        print(f"update-twenty: verified {pinned_image} for linux/amd64 and linux/arm64")
        return

    target_version, target_image = choose_target(args.version, token)
    if version_key(target_version) < version_key(current_version):
        fail(f"refusing downgrade from {current_version} to {target_version}")
    if target_image == pinned_image:
        print(f"update-twenty: {pinned_image} is already the newest deployable release")
        return
    apply_update(current_version, pinned_image, target_version, target_image)


if __name__ == "__main__":
    try:
        main()
    except HTTPError as error:
        fail(f"HTTP {error.code} while reading {error.url}")
    except (OSError, subprocess.CalledProcessError) as error:
        fail(str(error))
