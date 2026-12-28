# Sandbox

A small internal HTTP service that runs agent commands and moves files in an isolated
container. It answers only requests carrying `SANDBOX_INTERNAL_SECRET`, which come from the
worker over the `sandbox_internal` network. It is not a security boundary against kernel or
container escapes.

## Network

In both Compose files the sandbox is on `sandbox_internal`, shared only with the worker, and
on `sandbox_egress`, which no other service joins, so the agent's commands reach the internet
but not the database or server. Set
`SANDBOX_OFFLINE=true` to make that network internal: the sandbox then has no internet, and
`GET /v1/status` reports `"internet": false` so the agent is told. Commands still reach
whatever the host or its local network exposes; production needs an egress policy (block
private ranges and cloud metadata addresses, or an allowlisting proxy) before this is safe.

## Tooling

The image ships git, ripgrep, fd (`fdfind`), jq, sqlite3, ffmpeg, ImageMagick, and archive
tools, plus the Python packages pinned in `requirements.txt` (numpy, pandas, matplotlib,
pillow). With internet, the agent can add packages for its user (`pip install --user`, kept in
the persistent home and on `PATH`); offline, add them there and rebuild the image. matplotlib falls back to its headless Agg backend.

## Browser

`browser.py` drives a headless Chromium for the agent: a background process, started by the
first request, keeps one isolated context per conversation (no sign-ins, no downloads),
numbers the elements a person could use, and captures each step so it can be turned into an
MP4. Chromium's only way out is a proxy inside the script that resolves every host itself and
refuses addresses that are not public, so redirects, scripts and WebSockets cannot reach the
compose services, loopback or cloud metadata. That protects the browser, not the other
commands run here, which share its user and could read its pages and captures. It refuses to
type into password and card fields, recognised by their attributes and labels. Captures stay
in `/tmp` for two hours. `GET /v1/status` reports its path only in the container, online and
with Playwright installed: never on a host sandbox.

## Endpoints

| Method and path | Purpose |
|---|---|
| `POST /v1/execute` | Run an argv with an optional `stdin`, `cwd` (inside the home), `timeout` (≤ 120 s), and `as_root`. |
| `POST /v1/files/write` | Write a base64 file into the home (≤ 10 MiB). |
| `GET /v1/files/download?path=` | Download a file from the home (≤ 16 MiB). |
| `GET /v1/files/list?path=` | List a directory recursively (≤ 500 entries). |
| `GET /v1/status` | Whether root execution is available, and the home path. |

## Users and root

Everything runs as the unprivileged `phos` user (uid 10001), whose home `/home/phos`
persists in the `sandbox_home` volume.

Root execution is off by default and needs two settings together:

- `SANDBOX_USER=0:0`, so the server starts as root and can drop each command to `phos`;
- `SANDBOX_ALLOW_ROOT=true`, so a request may ask for `as_root`.

Even then, the backend asks the user to approve every root command, whatever the
`bash` tool's policy. File transfers always run as `phos` in a child process, so a symlink
planted by the agent cannot make the root server read or write files outside the home or
files `phos` cannot access. The container keeps `cap_drop: ALL` (adding back only
`SETUID`, `SETGID`, and `KILL`), a read-only root filesystem, and `no-new-privileges`, so
root inside the sandbox cannot install packages or change the image.

## Known limitation

In the default unprivileged mode the server and the agent's commands share the `phos`
user, so a command can read the server's environment, including
`SANDBOX_INTERNAL_SECRET`. That secret only grants the same sandbox access the agent
already has. In root mode the server's environment belongs to root and `phos` cannot
read it.

## Tests

```sh
python3 -m unittest discover -s sandbox -v
```
