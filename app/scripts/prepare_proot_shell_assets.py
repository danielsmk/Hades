#!/usr/bin/env python3
"""Fetch and validate the pinned Android PRoot + Alpine runtime for Hades."""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import posixpath
import struct
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = ROOT / "proot-shell-runtime"
LIB_DIR = RUNTIME / "lib" / "arm64-v8a"
ASSET_DIR = RUNTIME / "assets"
LOCK_FILE = RUNTIME / "asset-lock.json"
TERMUX_BASE = "https://packages.termux.dev/apt/termux-main"

PACKAGES = {
    "proot": {
        "filename": "proot_5.1.107.105_aarch64.deb",
        "path": "pool/main/p/proot/proot_5.1.107.105_aarch64.deb",
        "sha256": "da329490a50b9708d3be17357013cb3cd1c20b84c1849b51d437cb19ea2b1439",
    },
    "libandroid-shmem": {
        "filename": "libandroid-shmem_0.7_aarch64.deb",
        "path": "pool/main/liba/libandroid-shmem/libandroid-shmem_0.7_aarch64.deb",
        "sha256": "0da3a24d558b93c92bcf8d611e0826a99ff96e396b148e6cdf33b47c47c57ff6",
    },
    "libtalloc": {
        "filename": "libtalloc_2.6.0_aarch64.deb",
        "path": "pool/main/libt/libtalloc/libtalloc_2.6.0_aarch64.deb",
        "sha256": "9e1a28ccd53d96cf3f45ee51275f006f642cada4ee551dc38a1a96d4978d753d",
    },
}
ROOTFS = {
    "filename": "alpine-minirootfs-3.25.1-aarch64.tar.gz",
    "url": "https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/aarch64/alpine-minirootfs-3.25.1-aarch64.tar.gz",
    "sha256": "ec3045bc27d4fdb0a6f4405f7f8a71058477832225c03f853f062e949d442964",
}
ROOTFS_ASSET = "alpine-minirootfs.tar.gz"
OUTPUTS = {
    "lib/arm64-v8a/libproot.so": ("proot", "data/data/com.termux/files/usr/bin/proot", 2, 183, 100_000),
    "lib/arm64-v8a/libproot-loader.so": ("proot", "data/data/com.termux/files/usr/libexec/proot/loader", 2, 183, 4_000),
    "lib/arm64-v8a/libproot-loader32.so": ("proot", "data/data/com.termux/files/usr/libexec/proot/loader32", 1, 40, 2_000),
    "lib/arm64-v8a/libandroid-shmem.so": (
        "libandroid-shmem", "data/data/com.termux/files/usr/lib/libandroid-shmem.so", 2, 183, 1_000
    ),
    "lib/arm64-v8a/libtalloc.so": (
        "libtalloc", "data/data/com.termux/files/usr/lib/libtalloc.so.2", 2, 183, 1_000
    ),
    "assets/alpine-minirootfs.tar.gz": (None, None, 0, 0, 1_000_000),
}
MAX_PACKAGE_BYTES = 32 * 1024 * 1024
MAX_ROOTFS_BYTES = 64 * 1024 * 1024


class AssetError(RuntimeError):
    pass


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def fetch_checked(url: str, destination: Path, expected_sha256: str, max_bytes: int) -> None:
    request = urllib.request.Request(url, headers={"User-Agent": "Hades-PRoot-Shell-build/0.20"})
    digest = hashlib.sha256()
    total = 0
    destination.parent.mkdir(parents=True, exist_ok=True)
    try:
        with urllib.request.urlopen(request, timeout=45) as response, destination.open("wb") as output:
            while True:
                block = response.read(128 * 1024)
                if not block:
                    break
                total += len(block)
                if total > max_bytes:
                    raise AssetError(f"Descărcarea depășește limita permisă: {url}")
                digest.update(block)
                output.write(block)
    except Exception:
        destination.unlink(missing_ok=True)
        raise
    actual = digest.hexdigest()
    if actual != expected_sha256:
        destination.unlink(missing_ok=True)
        raise AssetError(f"SHA-256 greșit pentru {url}: {actual}")


def ar_data_member(deb_bytes: bytes) -> bytes:
    if not deb_bytes.startswith(b"!<arch>\n"):
        raise AssetError("Pachetul descărcat nu este un arhivă Debian ar validă")
    offset = 8
    while offset < len(deb_bytes):
        header = deb_bytes[offset : offset + 60]
        if len(header) != 60 or header[58:60] != b"`\n":
            raise AssetError("Antet ar invalid în pachetul Debian")
        name = header[:16].decode("ascii", "strict").strip().rstrip("/")
        try:
            size = int(header[48:58].decode("ascii").strip())
        except ValueError as exc:
            raise AssetError("Mărime ar invalidă în pachetul Debian") from exc
        start = offset + 60
        end = start + size
        if end > len(deb_bytes):
            raise AssetError("Pachet Debian trunchiat")
        if name in ("data.tar.xz", "data.tar.gz", "data.tar.bz2"):
            return deb_bytes[start:end]
        offset = end + (size & 1)
    raise AssetError("Pachet Debian fără arhivă data.tar.*")


def normalized_tar_members(archive: tarfile.TarFile) -> dict[str, tarfile.TarInfo]:
    result: dict[str, tarfile.TarInfo] = {}
    for member in archive.getmembers():
        name = member.name
        while name.startswith("./"):
            name = name[2:]
        if name.startswith("/"):
            name = name.lstrip("/")
        name = posixpath.normpath(name)
        if name in ("", "."):
            continue
        if name == ".." or name.startswith("../"):
            raise AssetError(f"Cale de arhivă nesigură: {member.name}")
        result[name] = member
    return result


def read_package_file(archive: tarfile.TarFile, member_name: str) -> bytes:
    members = normalized_tar_members(archive)
    current = posixpath.normpath(member_name)
    for _ in range(8):
        member = members.get(current)
        if member is None:
            raise AssetError(f"Lipsește fișierul runtime din pachet: {member_name}")
        if member.isfile():
            stream = archive.extractfile(member)
            if stream is None:
                raise AssetError(f"Nu se poate citi fișierul runtime: {member_name}")
            return stream.read()
        if member.issym():
            target = member.linkname
            current = posixpath.normpath(
                target.lstrip("/") if target.startswith("/") else posixpath.join(posixpath.dirname(current), target)
            )
        elif member.islnk():
            current = posixpath.normpath(member.linkname.lstrip("/"))
        else:
            raise AssetError(f"Calea runtime nu este fișier sau legătură: {member_name}")
        if current == ".." or current.startswith("../"):
            raise AssetError(f"Legătură de pachet ieșită din rădăcină: {member_name}")
    raise AssetError(f"Prea multe legături în pachet pentru: {member_name}")


def validate_elf_bytes(data: bytes, elf_class: int, machine: int, min_size: int, name: str) -> None:
    if len(data) < max(min_size, 20) or data[:4] != b"\x7fELF":
        raise AssetError(f"Fișier ELF lipsă, trunchiat sau prea mic: {name}")
    if data[4] != elf_class or data[5] not in (1, 2):
        raise AssetError(f"Clasă ELF neașteptată pentru {name}")
    byte_order = "little" if data[5] == 1 else "big"
    actual_machine = int.from_bytes(data[18:20], byte_order)
    if actual_machine != machine:
        raise AssetError(f"Arhitectură ELF neașteptată pentru {name}: e_machine={actual_machine}")


def elf64_needed_offsets(data: bytes) -> tuple[int, int, list[tuple[int, str]]]:
    """Return the file offset/size of DT_STRTAB and all DT_NEEDED names."""
    validate_elf_bytes(data, 2, 183, 20, "libproot.so")
    if data[5] != 1:
        raise AssetError("PRoot-ul Termux așteptat trebuie să fie little-endian")
    phoff = struct.unpack_from("<Q", data, 32)[0]
    phentsize = struct.unpack_from("<H", data, 54)[0]
    phnum = struct.unpack_from("<H", data, 56)[0]
    if phentsize < 56 or phoff + phentsize * phnum > len(data):
        raise AssetError("Program headers ELF invalide în PRoot")
    loads: list[tuple[int, int, int]] = []
    dynamic: tuple[int, int] | None = None
    for index in range(phnum):
        pos = phoff + index * phentsize
        p_type = struct.unpack_from("<I", data, pos)[0]
        p_offset = struct.unpack_from("<Q", data, pos + 8)[0]
        p_vaddr = struct.unpack_from("<Q", data, pos + 16)[0]
        p_filesz = struct.unpack_from("<Q", data, pos + 32)[0]
        if p_offset + p_filesz > len(data):
            raise AssetError("Segment ELF iese din fișierul PRoot")
        if p_type == 1:  # PT_LOAD
            loads.append((p_vaddr, p_filesz, p_offset))
        elif p_type == 2:  # PT_DYNAMIC
            dynamic = (p_offset, p_filesz)
    if dynamic is None:
        raise AssetError("Lipsește PT_DYNAMIC din PRoot")
    tags: list[tuple[int, int]] = []
    for pos in range(dynamic[0], dynamic[0] + dynamic[1], 16):
        if pos + 16 > len(data):
            raise AssetError("Tabel DT_DYNAMIC trunchiat în PRoot")
        tag, value = struct.unpack_from("<qQ", data, pos)
        if tag == 0:
            break
        tags.append((tag, value))
    strtab_vaddr = next((value for tag, value in tags if tag == 5), None)  # DT_STRTAB
    strtab_size = next((value for tag, value in tags if tag == 10), None)  # DT_STRSZ
    if strtab_vaddr is None or strtab_size is None:
        raise AssetError("Lipsește DT_STRTAB/DT_STRSZ din PRoot")
    strtab_offset = None
    for vaddr, filesz, offset in loads:
        if vaddr <= strtab_vaddr < vaddr + filesz:
            strtab_offset = offset + (strtab_vaddr - vaddr)
            break
    if strtab_offset is None or strtab_offset + strtab_size > len(data):
        raise AssetError("DT_STRTAB invalid în PRoot")
    needed: list[tuple[int, str]] = []
    for tag, value in tags:
        if tag != 1:  # DT_NEEDED
            continue
        if value >= strtab_size:
            raise AssetError("DT_NEEDED indică în afara DT_STRTAB")
        start = strtab_offset + value
        end = data.find(b"\0", start, strtab_offset + strtab_size)
        if end < 0:
            raise AssetError("Numele DT_NEEDED nu este terminat în PRoot")
        needed.append((start, data[start:end].decode("ascii", "strict")))
    return strtab_offset, strtab_size, needed


def patch_talloc_needed(data: bytes) -> bytes:
    """Rename only PRoot's DT_NEEDED string to Android's extractable .so name."""
    _strtab_offset, _strtab_size, needed = elf64_needed_offsets(data)
    matches = [(offset, name) for offset, name in needed if name == "libtalloc.so.2"]
    if len(matches) != 1:
        raise AssetError(f"Așteptam exact un DT_NEEDED libtalloc.so.2, găsite: {len(matches)}")
    offset, old_name = matches[0]
    replacement = b"libtalloc.so"
    if len(replacement) > len(old_name):
        raise AssetError("Noul nume libtalloc nu încape în intrarea ELF existentă")
    patched = bytearray(data)
    patched[offset : offset + len(old_name) + 1] = replacement + b"\0" * (len(old_name) + 1 - len(replacement))
    _new_offset, _new_size, new_needed = elf64_needed_offsets(bytes(patched))
    if sum(name == "libtalloc.so" for _at, name in new_needed) != 1:
        raise AssetError("Nu am putut valida numele libtalloc.so patch-uit")
    if any(name == "libtalloc.so.2" for _at, name in new_needed):
        raise AssetError("Numele vechi libtalloc.so.2 a rămas în DT_NEEDED")
    return bytes(patched)


def expected_manifest_sources() -> dict[str, dict[str, str]]:
    return {
        key: {"filename": value["filename"], "sha256": value["sha256"]}
        for key, value in PACKAGES.items()
    } | {"alpine-rootfs": {"filename": ROOTFS["filename"], "sha256": ROOTFS["sha256"]}}


def verify_generated_outputs() -> dict[str, object]:
    if not LOCK_FILE.is_file():
        raise AssetError("Lipsește proot-shell-runtime/asset-lock.json; rulează scripts/prepare_proot_shell_assets.py")
    try:
        lock = json.loads(LOCK_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise AssetError(f"Manifest runtime invalid: {exc}") from exc
    if lock.get("format") != 1 or lock.get("sources") != expected_manifest_sources():
        raise AssetError("Versiunile/sursele din asset-lock.json nu corespund versiunilor fixate în script")
    payloads = lock.get("payloads")
    if not isinstance(payloads, dict) or set(payloads) != set(OUTPUTS):
        raise AssetError("Manifestul nu enumeră exact payload-urile PRoot așteptate")
    for rel_path, (package, _member, elf_class, machine, min_size) in OUTPUTS.items():
        path = RUNTIME / rel_path
        if not path.is_file():
            raise AssetError(f"Lipsește payload-ul runtime: {path}")
        actual_sha = sha256_file(path)
        if actual_sha != payloads[rel_path]:
            raise AssetError(f"SHA-256 payload diferit pentru {rel_path}: {actual_sha}")
        if package is not None:
            data = path.read_bytes()
            validate_elf_bytes(data, elf_class, machine, min_size, rel_path)
            if rel_path == "lib/arm64-v8a/libproot.so":
                _offset, _size, needed = elf64_needed_offsets(data)
                names = {name for _at, name in needed}
                if names != {"libtalloc.so", "libandroid-shmem.so", "libc.so"}:
                    raise AssetError(f"Dependențe ELF neașteptate în PRoot: {sorted(names)}")
        elif actual_sha != ROOTFS["sha256"]:
            raise AssetError(f"SHA-256 Alpine diferit: {actual_sha}")
    return lock


def prepare() -> dict[str, object]:
    RUNTIME.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".prepare-", dir=RUNTIME) as temp_dir:
        temp = Path(temp_dir)
        package_archives: dict[str, tarfile.TarFile] = {}
        package_bytes: dict[str, bytes] = {}
        for key, package in PACKAGES.items():
            archive_path = temp / package["filename"]
            fetch_checked(
                f"{TERMUX_BASE}/{package['path']}", archive_path, package["sha256"], MAX_PACKAGE_BYTES
            )
            package_data = archive_path.read_bytes()
            try:
                data_tar = ar_data_member(package_data)
                package_archives[key] = tarfile.open(fileobj=io.BytesIO(data_tar), mode="r:*")
            except (tarfile.TarError, OSError) as exc:
                raise AssetError(f"Nu pot deschide conținutul pachetului {package['filename']}: {exc}") from exc
            package_bytes[key] = package_data

        rootfs_path = temp / ROOTFS["filename"]
        fetch_checked(ROOTFS["url"], rootfs_path, ROOTFS["sha256"], MAX_ROOTFS_BYTES)

        stage_lib = temp / "lib" / "arm64-v8a"
        stage_assets = temp / "assets"
        stage_lib.mkdir(parents=True)
        stage_assets.mkdir(parents=True)
        payload_hashes: dict[str, str] = {}
        try:
            for rel_path, (package_key, member_name, elf_class, machine, min_size) in OUTPUTS.items():
                target = (temp / rel_path) if rel_path.startswith("assets/") else (stage_lib / Path(rel_path).name)
                target.parent.mkdir(parents=True, exist_ok=True)
                if package_key is None:
                    data = rootfs_path.read_bytes()
                else:
                    data = read_package_file(package_archives[package_key], member_name)
                    validate_elf_bytes(data, elf_class, machine, min_size, rel_path)
                if rel_path == "lib/arm64-v8a/libproot.so":
                    data = patch_talloc_needed(data)
                target.write_bytes(data)
                target.chmod(0o755 if rel_path.startswith("lib/") else 0o644)
                payload_hashes[rel_path] = hashlib.sha256(data).hexdigest()
        finally:
            for archive in package_archives.values():
                archive.close()

        if payload_hashes["assets/alpine-minirootfs.tar.gz"] != ROOTFS["sha256"]:
            raise AssetError("Fișierul Alpine nu corespunde checksum-ului oficial fixat")

        lock: dict[str, object] = {
            "format": 1,
            "sources": expected_manifest_sources(),
            "payloads": payload_hashes,
        }
        for rel_path in OUTPUTS:
            if rel_path.startswith("assets/"):
                source = temp / rel_path
                destination = ASSET_DIR / source.name
            else:
                source = stage_lib / Path(rel_path).name
                destination = LIB_DIR / source.name
            destination.parent.mkdir(parents=True, exist_ok=True)
            os.replace(source, destination)
        LOCK_FILE.write_text(json.dumps(lock, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return verify_generated_outputs()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verifică payload-urile existente fără rețea")
    args = parser.parse_args()
    try:
        if args.check:
            lock = verify_generated_outputs()
        else:
            try:
                lock = verify_generated_outputs()
                print("Payload-urile PRoot/Alpine sunt deja pregătite și verificate.")
            except AssetError:
                lock = prepare()
        print(f"Runtime verificat: {len(lock['payloads'])} fișiere")
        for name in sorted(lock["payloads"]):
            print(f"  {name}: {lock['payloads'][name]}")
        return 0
    except (AssetError, OSError, urllib.error.URLError, tarfile.TarError, ValueError) as exc:
        print(f"Eroare pregătire PRoot Shell: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
