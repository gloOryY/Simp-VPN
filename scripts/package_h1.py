"""Create a deployable *test* archive from the Python server.

No .env, databases, Git metadata or Node dependencies are included. The
frontend is server-rendered in Python; no TypeScript/Next.js build is required.
The app is not ready for real VPN sales; review README before any hosting test.
"""
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "python_port" / "static"
OUTPUT = ROOT / "artifacts" / "h1cloud-test.zip"


def main():
    if not (STATIC / "app.css").is_file():
        raise SystemExit("Static assets missing: copy python_port/static (app.css, brand, media) before packaging")
    files = [ROOT / "h1cloud.py", ROOT / "requirements.txt"]
    files += sorted(p for p in (ROOT / "python_port").rglob("*")
                    if p.is_file() and not p.is_symlink() and "__pycache__" not in p.parts
                    and (p.suffix in (".py", ".md") or p.is_relative_to(STATIC)))
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(OUTPUT, "w", ZIP_DEFLATED) as archive:
        for path in files:
            archive.write(path, path.relative_to(ROOT).as_posix())
    print(f"Created {OUTPUT.relative_to(ROOT)}: {len(files)} files (test only).")


if __name__ == "__main__":
    main()
