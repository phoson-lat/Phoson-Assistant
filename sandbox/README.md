# Sandbox

Internal command runner used by the opt-in `sandbox_exec` agent tool. It is a
practical isolation aid (separate container, internal network, read-only
rootfs, `cap_drop: ALL`), not a security boundary against kernel or container
escapes. It is only started under the experimental `sandbox-experimental`
Compose profile; the default stack does not enable it.

## Image contents

`python:3.12-slim` plus a deliberately small working set for agent tasks:
`git`, `curl`, `jq`, `ripgrep` (`rg`), `fd-find` (`fdfind`), `tree`, `file`,
archive tools (`zip`, `unzip`, `xz-utils`), `sqlite3`, `procps`, `less`, and
media tooling (`ffmpeg`/`ffprobe`, ImageMagick) for image and video work.
Packages are installed at build time; adding compilers or runtimes (Node, Go,
gcc) is a conscious image-size decision, not a runtime `apt install`. The
CLI-compatible file tools ride the same authenticated execute channel, so
write payloads are capped there (1.1 MB argv / 2.2 MB request); outputs stay
bounded at 256 KB per stream.

## Users and root execution

The image creates the unprivileged user `phos` (uid 10001) with home
`/home/phos`, persisted by the `sandbox_home` volume. The server process
starts as root *only* so it can drop privileges per command:

- Default: every command runs as `phos`.
- `as_root: true` in an `/v1/execute` payload runs as root, but only when the
  administrator set `SANDBOX_ALLOW_ROOT=true` on the sandbox service;
  otherwise the request is rejected. When the server itself is not running as
  root (local development and tests), `as_root` is likewise rejected.

Root inside this container is still constrained by `cap_drop: ALL`,
`no-new-privileges`, a read-only rootfs (writes go to the home volume and
`/tmp` tmpfs), memory/PID limits, and an internal network with no egress, so
runtime package installation also needs an explicit egress decision. Requests
already require the `SANDBOX_INTERNAL_SECRET` bearer token; never reuse that
secret outside the worker→sandbox hop.

## Running the tests

```sh
python3 -m unittest discover -s sandbox -v
```
