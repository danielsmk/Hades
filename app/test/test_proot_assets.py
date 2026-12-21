from __future__ import annotations

import io
import struct
import sys
import tarfile
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import package_proot_shell_assets as package_assets
import prepare_proot_shell_assets as assets


def minimal_proot_elf(needed: tuple[str, ...] = ("libtalloc.so.2",)) -> bytes:
    data = bytearray(0x400)
    data[:4] = b"\x7fELF"
    data[4:8] = bytes((2, 1, 1, 0))
    struct.pack_into("<HHI", data, 16, 3, 183, 1)
    struct.pack_into("<Q", data, 32, 64)
    struct.pack_into("<HHH", data, 52, 64, 56, 2)
    struct.pack_into("<IIQQQQQQ", data, 64, 1, 5, 0, 0, 0, len(data), len(data), 0x1000)
    struct.pack_into("<IIQQQQQQ", data, 120, 2, 6, 0x100, 0x100, 0x100, 64, 64, 8)

    strings = bytearray(b"\0")
    needed_offsets: list[int] = []
    for name in needed:
        needed_offsets.append(len(strings))
        strings.extend(name.encode("ascii") + b"\0")
    data[0x200 : 0x200 + len(strings)] = strings
    struct.pack_into("<qQ", data, 0x100, 5, 0x200)
    struct.pack_into("<qQ", data, 0x110, 10, 0x100)
    for index, offset in enumerate(needed_offsets):
        struct.pack_into("<qQ", data, 0x120 + 16 * index, 1, offset)
    struct.pack_into("<qQ", data, 0x120 + 16 * len(needed_offsets), 0, 0)
    return bytes(data)


def make_tar(files: dict[str, bytes | tuple[str, str]]) -> bytes:
    output = io.BytesIO()
    with tarfile.open(fileobj=output, mode="w") as archive:
        for name, value in files.items():
            info = tarfile.TarInfo(name)
            if isinstance(value, tuple):
                info.type = tarfile.SYMTYPE
                info.linkname = value[1]
                archive.addfile(info)
            else:
                info.size = len(value)
                archive.addfile(info, io.BytesIO(value))
    return output.getvalue()


class ElfPreparationTests(unittest.TestCase):
    def test_patch_rewrites_only_the_needed_library_name(self) -> None:
        patched = assets.patch_talloc_needed(minimal_proot_elf())
        _offset, _size, needed = assets.elf64_needed_offsets(patched)
        self.assertEqual([name for _at, name in needed], ["libtalloc.so"])
        self.assertNotIn(b"libtalloc.so.2", patched)

    def test_patch_rejects_ambiguous_needed_entries(self) -> None:
        with self.assertRaises(assets.AssetError):
            assets.patch_talloc_needed(minimal_proot_elf(("libtalloc.so.2", "libtalloc.so.2")))

    def test_elf_validation_rejects_wrong_machine(self) -> None:
        with self.assertRaises(assets.AssetError):
            assets.validate_elf_bytes(minimal_proot_elf(), 2, 40, 20, "test.so")


class PackageArchiveTests(unittest.TestCase):
    def test_safe_package_symlink_resolves_to_expected_regular_file(self) -> None:
        package = make_tar({"target": b"runtime", "lib/link": ("symlink", "../target")})
        with tarfile.open(fileobj=io.BytesIO(package), mode="r:") as archive:
            self.assertEqual(assets.read_package_file(archive, "lib/link"), b"runtime")

    def test_package_symlink_escape_is_rejected(self) -> None:
        package = make_tar({"lib/link": ("symlink", "../../outside")})
        with tarfile.open(fileobj=io.BytesIO(package), mode="r:") as archive:
            with self.assertRaises(assets.AssetError):
                assets.read_package_file(archive, "lib/link")

    def test_normalized_members_reject_parent_traversal(self) -> None:
        archive = tarfile.TarFile(fileobj=io.BytesIO(), mode="w")
        try:
            archive.members = [tarfile.TarInfo("../../outside")]
            with self.assertRaises(assets.AssetError):
                assets.normalized_tar_members(archive)
        finally:
            archive.close()

    def test_payloads_are_added_uncompressed_and_duplicates_are_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp = Path(temp_dir)
            apk = temp / "unsigned.apk"
            with zipfile.ZipFile(apk, "w") as output:
                output.writestr("AndroidManifest.xml", b"manifest")
            payload = temp / "payload.so"
            payload.write_bytes(b"ELF test payload")
            with patch.object(package_assets, "PAYLOADS", {"lib/arm64-v8a/libtest.so": payload}), patch.object(
                package_assets.assets,
                "verify_generated_outputs",
                return_value={"payloads": {"assets/alpine-minirootfs.tar.gz": "test-sha256"}},
            ):
                package_assets.append_payloads(apk)
                with zipfile.ZipFile(apk) as result:
                    entry = result.getinfo("lib/arm64-v8a/libtest.so")
                    self.assertEqual(entry.compress_type, zipfile.ZIP_STORED)
                    self.assertEqual(result.read(entry), b"ELF test payload")
                with self.assertRaises(assets.AssetError):
                    package_assets.append_payloads(apk)


if __name__ == "__main__":
    unittest.main()
