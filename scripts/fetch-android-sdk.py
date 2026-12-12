"""Fetch a pinned Android 35/AOSP build-tool subset and an integrity-checked ECJ compiler."""
import base64
import hashlib
import json
import pathlib
import sys
import tarfile
import io
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
SDK = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / 'build/android-sdk').resolve()
REF = '3af7c93524be6f51e092b87b17f009f13ee98b43'
API = f'https://api.github.com/repos/msft-mirror-aosp/platform.prebuilts.sdk'
FILES = {
    '35/public/android.jar': ('platforms/android-35/android.jar', '1c91b02611ddcf9aba606e01e28b0cdab9c57af1', 27_100_040),
    'tools/linux/bin/aapt2': ('build-tools/linux/bin/aapt2', 'adee4602e5a2041e647431b4ba4925f90d0b511e', 6_456_944),
    'tools/linux/bin/zipalign': ('build-tools/linux/bin/zipalign', 'bd4691c0888152e0461c2ef8e38cafc7e1dce81d', 271_248),
    'tools/linux/lib/apksigner.jar': ('build-tools/apksigner.jar', '222614191f2cc4131dbe0241e3f8687103ef7de9', 1_074_052),
    'tools/linux/lib/d8.jar': ('build-tools/d8.jar', '615d83895cf8f13970a80489fdad979642e31de2', 16_614_938),
    'tools/linux/lib64/libc++.so': ('build-tools/lib64/libc++.so', 'ddc0bb60a119a0c651e3923e41a393559ef3fd54', 1_405_904),
}


def request(url, accept='application/vnd.github+json'):
    req = urllib.request.Request(url, headers={'User-Agent': 'MukkeStudio reproducible Android builder', 'Accept': accept})
    return urllib.request.urlopen(req, timeout=120).read()


def git_blob(data):
    return hashlib.sha1(b'blob ' + str(len(data)).encode() + b'\0' + data).hexdigest()


def ensure_github(path, destination, pinned_sha, size):
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.is_file() and destination.stat().st_size == size and git_blob(destination.read_bytes()) == pinned_sha:
        print(f'Geprüft: {destination.relative_to(SDK)}')
        return
    metadata = json.loads(request(f'{API}/contents/{path}?ref={REF}'))
    if metadata.get('sha') != pinned_sha or int(metadata.get('size', -1)) != size:
        raise SystemExit(f'Pinned Git-Blob stimmt nicht: {path}')
    raw = request(f'{API}/git/blobs/{pinned_sha}', 'application/vnd.github.raw+json')
    if raw[:1] == b'{':
        raw = base64.b64decode(json.loads(raw)['content'])
    if len(raw) != size or git_blob(raw) != pinned_sha:
        raise SystemExit(f'Git-Blob-Prüfung fehlgeschlagen: {path}')
    destination.write_bytes(raw)
    if path.endswith('/bin/aapt2') or path.endswith('/bin/zipalign'):
        destination.chmod(0o755)
    print(f'Heruntergeladen und Git-Blob geprüft: {destination.relative_to(SDK)}')


for remote, (relative, sha, size) in FILES.items():
    ensure_github(remote, SDK / relative, sha, size)

# eclipse-jdt-core compiler from the exact, npm-integrity-pinned EPL-2.0 build tool.
compiler = SDK / 'build-tools/ecj.jar'
compiler_sha = 'c8f5e66787ea6e4e0394ba3051c86a4edc50683ce9850f71739646529a99a2d7'
if compiler.is_file() and hashlib.sha256(compiler.read_bytes()).hexdigest() == compiler_sha:
    print('Geprüft: Eclipse-JDT-Batch-Compiler 3.45.0 (SHA-256).')
else:
    package_version = '0.1.2'
    archive_url = 'https://registry.npmjs.org/@vscjava/java-language-server/-/java-language-server-0.1.2.tgz'
    expected = base64.b64decode('5PrYFqYmqFbPuhXqFIiyIQWvyFisZ7KUZV0B4F0DaDvlxDSrwP2nTbNE2pmsjSApT5S3BX0VrMkeKKzX5SMAfA==')
    archive = request(archive_url, 'application/octet-stream')
    if hashlib.sha512(archive).digest() != expected:
        raise SystemExit('npm-JDT-Compiler-Archiv hat eine falsche SHA-512-Integrität.')
    with tarfile.open(fileobj=io.BytesIO(archive), mode='r:gz') as tf:
        member = next((name for name in tf.getnames()
                       if name.startswith('package/server/plugins/org.eclipse.jdt.core.compiler.batch_')
                       and name.endswith('.jar')), None)
        if not member:
            raise SystemExit('Eclipse ECJ Batch-Compiler im Archiv nicht gefunden.')
        src = tf.extractfile(member)
        if src is None:
            raise SystemExit('Eclipse-Compiler konnte nicht gelesen werden.')
        jar = src.read()
    if not jar.startswith(b'PK') or len(jar) < 1_000_000 or hashlib.sha256(jar).hexdigest() != compiler_sha:
        raise SystemExit('Eclipse-Compiler-JAR-SHA-256 fehlgeschlagen.')
    compiler.parent.mkdir(parents=True, exist_ok=True)
    compiler.write_bytes(jar)
    print(f'ECJ heruntergeladen: Eclipse-JDT {package_version}, SHA-512+JAR-SHA-256 geprüft, {len(jar):,} Bytes')
