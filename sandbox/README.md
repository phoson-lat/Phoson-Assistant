# Sandbox

A small internal HTTP service that runs agent commands and moves files in an isolated
container. It has no internet access (it is only on the `sandbox_internal` network) and
answers only requests carrying `SANDBOX_INTERNAL_SECRET`. It is not a security boundary
against kernel or container escapes.

## Tooling

The image ships git, ripgrep, fd (`fdfind`), jq, sqlite3, ffmpeg, ImageMagick, and archive
tools, plus the Python packages pinned in `requirements.txt` (numpy, pandas, matplotlib,
pillow). With no internet, the agent cannot install anything else; add packages there and
rebuild the image. matplotlib falls back to its headless Agg backend.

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
