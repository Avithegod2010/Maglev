#!/usr/bin/env python3
"""Drop files nothing at runtime reads from youtubedl-android's Python runtime (libpython.zip.so).

The library ships its Python 3.12 runtime as one zip named libpython.zip.so inside the AAR's jniLibs. On first use it
unzips that file into the app's storage and runs yt-dlp with it. Some of what the zip carries can never run there: a
static archive, terminal and readline libraries, documentation tools and CPython's own test modules.

  rewrite <file>  Rewrites the zip in place without the entries in REMOVE. Runs from the app's Gradle build (see
                  plugins/withSizeReduction.js) after the native libraries are merged and before they are packaged.
                  Fails when a rule matches nothing (the library changed shape), when something that stays still needs
                  a removed library, or when a symlink would dangle. A zip it already rewrote is only checked.
  check <file>    Checks a zip (the build's or one taken out of an APK): every removed entry is gone, the entries yt-dlp
                  needs are there, and nothing dangles. Used by CI on the built APKs.

Run it with `python3 -I`. Standard library only, so it needs nothing installed on a build machine.
"""
import fnmatch
import os
import struct
import sys
import tempfile
import zipfile

# Marks a zip this script already rewrote, so a second pass (an up-to-date Gradle task, a rebuild) only checks it.
MARK = b"maglev-slim-python:1"

# Entry names are matched with fnmatch against the path inside the zip. A rule must match at least one entry on the
# first pass; a rule that matches nothing means the library changed its layout and the list needs a fresh look.
#
# Why each is safe (youtubedl-android 0.18.1 runs `libpython.so yt-dlp ...` with PYTHONHOME=<unzipped>/usr, and yt-dlp
# 2025.11.12's own imports, read module by module, never touch any of these; the only importers inside the standard
# library are interactive or `if __name__ == "__main__"` paths, or sit inside try/except ImportError):
REMOVE = [
    # yt-dlp runs the JavaScript engine as a separate program: `--js-runtimes quickjs:<nativeLibraryDir>/libqjs.so`
    # (YoutubeDL.kt) and yt_dlp/extractor/youtube/jsc/_builtin/quickjs.py runs that path with Popen. This static
    # archive (.a, link-time only) is never opened by anything, and Android cannot load a .a at all.
    ("quickjs static archive", ["usr/lib/quickjs/*"]),
    # ncurses and its companions (form, menu, panel, tinfo, tic, termcap, curses names are symlinks to ncursesw). Only
    # the `curses` package and its two extension modules load them. yt-dlp prints with plain write calls.
    ("ncurses libraries", [
        "usr/lib/libncurses*.so*", "usr/lib/libcurses.so*", "usr/lib/libtinfo.so*", "usr/lib/libtic.so*",
        "usr/lib/libtermcap.so*", "usr/lib/libform*.so*", "usr/lib/libmenu*.so*", "usr/lib/libpanel*.so*",
    ]),
    ("curses module", ["usr/lib/python3.*/curses/*", "usr/lib/python3.*/lib-dynload/_curses*.so"]),
    # readline and history: the `readline` extension module only. cmd, code, pdb, rlcompleter and site import it for an
    # interactive prompt, always inside try/except ImportError or in interactive-only code. inputrc is its config.
    ("readline libraries", ["usr/lib/libreadline.so*", "usr/lib/libhistory.so*", "usr/etc/inputrc"]),
    ("readline module", ["usr/lib/python3.*/lib-dynload/readline.cpython-*.so"]),
    # gdbm and dbm: only shelve and the dbm package use them, and nothing here opens a database file.
    ("gdbm libraries", ["usr/lib/libgdbm*.so*"]),
    ("dbm modules", [
        "usr/lib/python3.*/dbm/*", "usr/lib/python3.*/lib-dynload/_gdbm.cpython-*.so",
        "usr/lib/python3.*/lib-dynload/_dbm.cpython-*.so",
    ]),
    # Python-2 conversion tool, interactive help and doctest runner. The standard library imports pydoc only from
    # help(), pdb, cgitb and xmlrpc.server, and doctest only from `_test()` helpers run as a script.
    ("lib2to3", ["usr/lib/python3.*/lib2to3/*"]),
    ("pydoc and doctest", ["usr/lib/python3.*/pydoc.py", "usr/lib/python3.*/pydoc_data/*", "usr/lib/python3.*/doctest.py"]),
    # A second copy of the C++ runtime. No ELF file in the zip lists it as needed (checked again on every rewrite), and
    # the app already ships its own libc++_shared.so in lib/<abi>/.
    ("duplicate libc++_shared", ["usr/lib/libc++_shared.so"]),
    # Extension modules CPython builds for its own test suite. The `test` package that imports them is not in the zip.
    ("CPython test modules", [
        "usr/lib/python3.*/lib-dynload/_test*.so", "usr/lib/python3.*/lib-dynload/_ctypes_test.*.so",
        "usr/lib/python3.*/lib-dynload/_xxtestfuzz.*.so", "usr/lib/python3.*/lib-dynload/xxlimited*.so",
        "usr/lib/python3.*/lib-dynload/xxsubtype.*.so",
    ]),
]

# What must still be in the zip: the interpreter's shared library, the codecs and import machinery, TLS, and the
# modules yt-dlp loads. A rewrite that lost one of these would ship a broken downloader.
REQUIRED = [
    "usr/lib/libpython3.*.so*", "usr/lib/libandroid-support.so", "usr/lib/libz.so*", "usr/lib/libssl.so*",
    "usr/lib/libcrypto.so*", "usr/lib/libsqlite3.so*", "usr/etc/tls/cert.pem",
    "usr/lib/python3.*/encodings/__init__.py", "usr/lib/python3.*/zipimport.py", "usr/lib/python3.*/subprocess.py",
    "usr/lib/python3.*/lib-dynload/_ssl.cpython-*.so", "usr/lib/python3.*/lib-dynload/_socket.cpython-*.so",
    "usr/lib/python3.*/lib-dynload/_hashlib.cpython-*.so", "usr/lib/python3.*/lib-dynload/zlib.cpython-*.so",
    "usr/lib/python3.*/lib-dynload/select.cpython-*.so", "usr/lib/python3.*/lib-dynload/_json.cpython-*.so",
    "usr/lib/python3.*/site-packages/Cryptodome/__init__.py",
]


def log(msg):
    print("slim-python: " + msg, flush=True)


def matching(names, patterns):
    return [n for n in names if any(fnmatch.fnmatchcase(n, p) for p in patterns)]


def is_symlink(info):
    return (info.external_attr >> 16) & 0o170000 == 0o120000


def elf_needed(data):
    """DT_NEEDED names of a 64-bit little-endian ELF file, or [] for anything else."""
    if data[:4] != b"\x7fELF" or data[4] != 2 or data[5] != 1:
        return []
    phoff, = struct.unpack_from("<Q", data, 0x20)
    phentsize, phnum = struct.unpack_from("<HH", data, 0x36)
    loads, dyn = [], None
    for i in range(phnum):
        p_type, _, p_offset, p_vaddr, _, p_filesz, _, _ = struct.unpack_from("<IIQQQQQQ", data, phoff + i * phentsize)
        if p_type == 1:
            loads.append((p_vaddr, p_offset, p_filesz))
        elif p_type == 2:
            dyn = (p_offset, p_filesz)
    if dyn is None:
        return []

    def to_offset(vaddr):
        for va, off, size in loads:
            if va <= vaddr < va + size:
                return off + vaddr - va
        raise ValueError("address outside every segment")

    needed, strtab = [], None
    for pos in range(dyn[0], dyn[0] + dyn[1], 16):
        tag, val = struct.unpack_from("<qQ", data, pos)
        if tag == 0:
            break
        if tag == 1:
            needed.append(val)
        elif tag == 5:
            strtab = to_offset(val)
    if strtab is None:
        return []
    names = []
    for off in needed:
        end = data.index(b"\0", strtab + off)
        names.append(data[strtab + off:end].decode("ascii"))
    return names


def problems(zf, names):
    """Everything wrong with the entries that stay: a symlink to nothing, a needed library that is gone."""
    found = []
    have = set(names)
    lib_names = {os.path.basename(n) for n in names}
    for info in zf.infolist():
        if info.filename not in have:
            continue
        if is_symlink(info):
            target = os.path.normpath(os.path.join(os.path.dirname(info.filename), zf.read(info).decode()))
            if target not in have:
                found.append("%s is a symlink to %s, which is not in the zip" % (info.filename, target))
        elif ".so" in os.path.basename(info.filename):
            for need in elf_needed(zf.read(info)):
                # Names like libc.so, libm.so and libdl.so come from Android itself; the rest must ship in the zip.
                if need in ("libc.so", "libm.so", "libdl.so", "liblog.so", "libandroid.so"):
                    continue
                if need not in lib_names:
                    found.append("%s needs %s, which is not in the zip" % (info.filename, need))
    return found


def check(path):
    with zipfile.ZipFile(path) as zf:
        names = zf.namelist()
        errors = ["still has %s (%s)" % (n, why) for why, pats in REMOVE for n in matching(names, pats)]
        errors += ["lost the required entry %s" % p for p in REQUIRED if not matching(names, [p])]
        errors += problems(zf, names)
    if errors:
        raise SystemExit("slim-python: %s failed:\n  %s" % (path, "\n  ".join(errors)))
    log("%s: ok (%d entries, %d bytes)" % (path, len(names), os.path.getsize(path)))


def rewrite(path):
    if not os.path.isfile(path):
        raise SystemExit("slim-python: %s is not a file" % path)
    before = os.path.getsize(path)
    with zipfile.ZipFile(path) as zf:
        if zf.comment == MARK:
            log("%s was already rewritten, checking it only" % path)
            check(path)
            return
        names = zf.namelist()
        drop = set()
        for why, pats in REMOVE:
            hit = matching(names, pats)
            if not hit:
                raise SystemExit("slim-python: no entry matches the rule '%s' %s; the runtime changed shape, "
                                 "review REMOVE in scripts/slim-python-runtime.py" % (why, pats))
            drop.update(hit)
        keep = [n for n in names if n not in drop]
        errors = problems(zf, keep)
        if errors:
            raise SystemExit("slim-python: removing these would break what stays:\n  " + "\n  ".join(errors))
        fd, tmp = tempfile.mkstemp(prefix=".slim-", suffix=".zip", dir=os.path.dirname(os.path.abspath(path)))
        os.close(fd)
        try:
            # Same entry order, timestamps, permissions and symlink flags as the input, so the output depends only on
            # the input. Deflated entries are recompressed at level 9; stored ones (symlinks, empty directories) stay.
            with zipfile.ZipFile(tmp, "w") as out:
                for info in zf.infolist():
                    if info.filename in drop:
                        continue
                    data = zf.read(info)
                    new = zipfile.ZipInfo(info.filename, info.date_time)
                    new.external_attr = info.external_attr
                    new.create_system = info.create_system
                    new.compress_type = info.compress_type
                    out.writestr(new, data, compress_type=info.compress_type,
                                 compresslevel=9 if info.compress_type == zipfile.ZIP_DEFLATED else None)
                out.comment = MARK
            os.chmod(tmp, os.stat(path).st_mode & 0o7777)
            check(tmp)
            os.replace(tmp, path)
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)
    after = os.path.getsize(path)
    log("%s: %d -> %d bytes (-%d, %d entries removed)" % (path, before, after, before - after, len(drop)))


def main(argv):
    if len(argv) != 3 or argv[1] not in ("rewrite", "check"):
        raise SystemExit(__doc__)
    (rewrite if argv[1] == "rewrite" else check)(argv[2])


if __name__ == "__main__":
    main(sys.argv)
