#!/usr/bin/env python3
"""Append validated PRoot native payloads and Alpine rootfs to the unsigned APK."""
from __future__ import annotations

import argparse
import sys
import zipfile
from pathlib import Path

import prepare_proot_shell_assets as assets

PAYLOADS = {
    "assets/third-party-notices.txt": assets.ROOT / "THIRD_PARTY_NOTICES.txt",
    **{
        f"assets/licenses/{path.name}": path
        for path in sorted((assets.ROOT / "third_party" / "licenses").glob("*.txt"))
    },
    "assets/alpine-minirootfs.tar.gz": assets.RUNTIME / "assets" / "alpine-minirootfs.tar.gz",
    "lib/arm64-v8a/libproot.so": assets.RUNTIME / "lib/arm64-v8a/libproot.so",
    "lib/arm64-v8a/libproot-loader.so": assets.RUNTIME / "lib/arm64-v8a/libproot-loader.so",
    "lib/arm64-v8a/libproot-loader32.so": assets.RUNTIME / "lib/arm64-v8a/libproot-loader32.so",
    "lib/arm64-v8a/libandroid-shmem.so": assets.RUNTIME / "lib/arm64-v8a/libandroid-shmem.so",
    "lib/arm64-v8a/libtalloc.so": assets.RUNTIME / "lib/arm64-v8a/libtalloc.so",
}


def append_payloads(apk_path: Path) -> None:
    if not apk_path.is_file():
        raise assets.AssetError(f"APK unsigned nu există: {apk_path}")
    lock = assets.verify_generated_outputs()
    with zipfile.ZipFile(apk_path, "r") as source:
        existing = {entry.filename for entry in source.infolist()}
        bad = [name for name in PAYLOADS if name in existing]
        if bad:
            raise assets.AssetError("APK-ul conține deja căi runtime: " + ", ".join(bad))
    with zipfile.ZipFile(apk_path, "a", compression=zipfile.ZIP_STORED) as output:
        for archive_name, source_path in PAYLOADS.items():
            info = zipfile.ZipInfo(archive_name)
            info.compress_type = zipfile.ZIP_STORED
            info.create_system = 3
            mode = 0o755 if archive_name.startswith("lib/") else 0o644
            info.external_attr = (0o100000 | mode) << 16
            output.writestr(info, source_path.read_bytes())
    with zipfile.ZipFile(apk_path, "r") as result:
        for name in PAYLOADS:
            info = result.getinfo(name)
            if info.compress_type != zipfile.ZIP_STORED:
                raise assets.AssetError(f"Payloadul trebuie să rămână stored pentru Android: {name}")
    print(f"Adăugate payload-uri PRoot/Alpine în {apk_path}")
    print(f"Checksum rootfs: {lock['payloads']['assets/alpine-minirootfs.tar.gz']}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("unsigned_apk", type=Path, help="APK-ul generat de aapt2, înainte de zipalign")
    args = parser.parse_args()
    try:
        append_payloads(args.unsigned_apk)
        return 0
    except (assets.AssetError, OSError, zipfile.BadZipFile) as exc:
        print(f"Eroare pachetare PRoot Shell: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
