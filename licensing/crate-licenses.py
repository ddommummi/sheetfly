# cargo metadata(표준 입력) + `cargo tree -f '{p}'` 목록(인자) → crate마다 이름·버전·라이선스와 그 crate의 라이선스 파일 원문.
# licensing/third-party-gridcraft.sh가 부른다(THIRD_PARTY_LICENSES 11절).
import json, os, re, sys

meta = json.load(sys.stdin)
want = set()
for line in sys.argv[1].splitlines():
    m = re.match(r"(\S+) v(\S+)", line)
    if m:
        want.add((m.group(1), m.group(2)))
pk = sorted((p for p in meta["packages"] if (p["name"], p["version"]) in want and p["name"] != "xlsx-calc"), key=lambda p: (p["name"], p["version"]))
prefer = ["LICENSE-MIT", "LICENSE-MIT.md", "LICENSE-MIT.txt", "MIT-LICENSE", "LICENSE", "LICENSE.md", "LICENSE.txt", "COPYING",
          "LICENSE-ZLIB", "LICENSE-ZLIB.md", "LICENSE-APACHE", "LICENSE-APACHE.md", "UNLICENSE"]
for p in pk:
    d = os.path.dirname(p["manifest_path"])
    lic = p.get("license") or "(see file)"
    print(f"--- {p['name']} {p['version']} - {lic} ---")
    if p.get("repository"):
        print(p["repository"])
    text = None
    for n in prefer:
        f = os.path.join(d, n)
        if os.path.isfile(f):
            text = open(f, encoding="utf-8", errors="replace").read()
            break
    if text is None:
        if "storytold" in (p.get("source") or ""):
            print("(license files at the repository root; see section 10)")
        else:
            print(f"(the package ships no license file; license expression: {lic})")
    else:
        print(text.rstrip())
    print()
