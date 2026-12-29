#!/bin/sh
# Interactive installer for Phoson Assistant (Docker Compose + Caddy TLS on port 443).
# Works directly via: curl -fsSL https://phoson.lat/assistant | sh
set -eu

REPO_URL="${PHOSON_REPO_URL:-https://github.com/phoson-lat/Phoson-Assistant.git}"
INSTALL_DIR="${PHOSON_INSTALL_DIR:-Phoson-Assistant}"

# ── Palette (matches Phoson-Web/frontend/lib/pieces/phoson.ts) ───────────────
USE_COLOR=0
if [ -z "${NO_COLOR:-}" ]; then
  if [ -n "${FORCE_COLOR:-}" ] || [ -t 1 ]; then
    USE_COLOR=1
  fi
fi

if [ "$USE_COLOR" -eq 1 ]; then
  ESC="$(printf '\033')"
  C_OUTLINE="${ESC}[38;2;138;118;201m"   # #8a76c9
  C_CHORDS="${ESC}[38;2;168;146;230m"    # #a892e6
  C_CORE="${ESC}[38;2;212;198;247m"      # #d4c6f7
  C_CORE_B="${ESC}[1;38;2;212;198;247m"
  C_CHORDS_B="${ESC}[1;38;2;168;146;230m"
  C_MUTED="${ESC}[38;2;154;144;184m"     # #9a90b8
  C_OK="${ESC}[1;38;2;74;222;128m"       # #4ade80
  C_WARN="${ESC}[1;38;2;251;191;36m"     # #fbbf24
  C_ERR="${ESC}[1;38;2;248;113;113m"     # #f87171
  C_RST="${ESC}[0m"
else
  C_OUTLINE="" C_CHORDS="" C_CORE="" C_CORE_B="" C_CHORDS_B=""
  C_MUTED="" C_OK="" C_WARN="" C_ERR="" C_RST=""
fi

RULE="${C_OUTLINE}──────────────────────────────────────────────────────────${C_RST}"

step()  { printf "\n%s▸ %s%s\n" "$C_CHORDS_B" "$1" "$C_RST"; }
ok()    { printf "  %s✓%s %s\n" "$C_OK" "$C_RST" "$1"; }
warn()  { printf "  %s!%s %s\n" "$C_WARN" "$C_RST" "$1"; }
fail()  { printf "  %s✗%s %s\n" "$C_ERR" "$C_RST" "$1" >&2; exit 1; }
info()  { printf "  %s%s%s\n" "$C_MUTED" "$1" "$C_RST"; }

print_banner() {
  if [ "$USE_COLOR" -eq 1 ] && command -v python3 >/dev/null 2>&1; then
    python3 - <<'PY' || true
OUTLINE = "\033[38;2;138;118;201m"
CHORDS  = "\033[38;2;168;146;230m"
CORE    = "\033[38;2;212;198;247m"
RST     = "\033[0m"
BLANK   = "\u2800"
ART = (
    "⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⣀⣀⣀⣀⣀⣀⣀⡀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⣀⣤⠴⠖⠒⠛⠋⠉⠉⠀⠀⠀⠀⠈⠉⠙⠛⠒⠲⠦⣤⣀⡀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣠⣴⠖⠋⠉⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠉⠙⠳⣦⣄⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⡴⠟⠉⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠉⠻⢦⣀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠀⢀⣠⠞⠋⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠙⠳⣄⡀⠀⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⣠⠞⠁⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⠄⠂⡂⠄⠄⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠈⠳⣄⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⢀⡼⠋⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⡠⠐⠈⠀⠀⠀⡂⠀⠈⠈⠠⠠⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠙⢧⡀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⣠⡟⠁⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⠄⠂⠁⠀⠀⠀⠀⠀⠐⡀⠀⠀⠀⠀⠀⠁⠨⠠⠀⡀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠈⢻⣄⠀⠀⠀⠀",
    "⠀⠀⠀⣰⠟⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⡀⠔⠈⠀⠀⠀⠀⠀⣠⣤⣤⣦⣆⢢⣦⣦⢤⣄⠀⠀⠀⠀⠀⠐⠠⢀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠻⣆⠀⠀⠀",
    "⠀⠀⢰⡏⠀⠀⠀⠀⠀⠀⠀⠀⢀⠠⠐⠁⠀⠀⠀⠀⢀⣰⡶⣿⣿⣿⣿⣿⣇⢿⣿⣿⣿⣿⣿⣶⣄⣀⠀⠀⠀⠀⠈⠐⠠⠀⠀⠀⠀⠀⠀⠀⠀⠀⢹⡆⠀⠀",
    "⠀⢀⡟⠀⠀⠀⠀⠀⠀⠀⠀⢀⠁⠄⡀⠀⠀⠀⢀⢶⣿⣻⣿⣿⣿⣿⣽⣾⡷⣽⣿⣿⣿⣿⣾⣿⣿⣻⣖⡄⠀⠀⠀⡀⠐⠈⠂⠀⠀⠀⠀⠀⠀⠀⠀⢻⡀⠀",
    "⠀⢸⠁⠀⠀⠀⠀⠀⠀⠀⠀⢀⠀⠀⠀⠁⠐⡐⠾⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣽⣿⣿⣿⡿⣿⣿⣽⣿⣯⢷⠠⠀⠁⠀⠀⠀⠅⠀⠀⠀⠀⠀⠀⠀⠀⠈⣧⠀",
    "⠀⡿⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⠀⠀⠀⠀⣠⣿⣿⣮⣝⢿⣾⣿⣯⣿⣿⣿⣷⣿⣿⣿⣿⣿⣿⣿⢟⣏⣮⣾⣿⣄⠀⠀⠀⠀⠂⠀⠀⠀⠀⠀⠀⠀⠀⠀⢿⡀",
    "⢸⡇⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⠀⠀⠀⠀⣿⡿⣟⣿⣿⣿⣾⣽⣿⢿⣿⣿⣿⣽⣿⣿⣿⣻⣽⣾⣿⣿⣿⣿⣿⣯⠀⠀⠀⠀⡁⠀⠀⠀⠀⠀⠀⠀⠀⠀⢸⡇",
    "⢸⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⠀⠀⠀⠨⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⡿⣯⣿⢿⣿⣾⣿⣿⣿⣿⣿⣿⣿⣿⣽⠂⠀⠀⠀⠄⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⡇",
    "⢸⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⠀⠀⠀⢐⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣟⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣟⣯⣿⠁⠀⠀⠀⠂⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⡇",
    "⢸⡆⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⠀⠀⠀⠀⣿⣷⣿⣿⣿⡿⣟⣯⣿⣾⣿⣿⡿⣿⣿⣿⣷⣿⣻⢿⢿⣿⣷⣿⣿⣻⠁⠀⠀⠀⡁⠀⠀⠀⠀⠀⠀⠀⠀⠀⢸⡇",
    "⠈⣷⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⠀⠀⠀⠀⠙⣾⡿⣛⣽⣾⣿⣿⣿⣿⣿⣿⡿⣿⣿⣿⣿⣿⣿⣿⣷⣝⡻⢿⣯⠋⠀⠀⠀⠀⡀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣾⠁",
    "⠀⢸⡀⠀⠀⠀⠀⠀⠀⠀⠀⢀⠀⠀⠀⢀⠀⠢⢾⣿⣽⣷⣿⣿⣿⣿⣿⣿⡿⣽⣿⣿⣿⣽⣿⣿⢿⣿⢿⡷⠐⢀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⡟⠀",
    "⠀⠈⣧⠀⠀⠀⠀⠀⠀⠀⠀⢀⠠⠐⠈⠀⠀⠀⠘⠳⣿⣻⣿⣿⣻⣽⣾⣿⡯⣾⣿⣿⣿⢿⣟⣿⣟⡿⡏⠁⠀⠀⠀⠁⠄⠄⡁⠀⠀⠀⠀⠀⠀⠀⠀⣼⠁⠀",
    "⠀⠀⠸⣇⠀⠀⠀⠀⠀⠀⠀⠀⠈⠐⢀⠀⠀⠀⠀⠀⠈⠙⠿⣽⣿⣿⣿⣿⡏⢾⣿⢿⣾⣿⢿⠿⠙⠁⠀⠀⠀⠀⢀⠠⠐⠀⠀⠀⠀⠀⠀⠀⠀⠀⣸⠇⠀⠀",
    "⠀⠀⠀⠹⣦⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠈⠐⠠⡀⠀⠀⠀⠀⠀⠙⠓⠛⠝⠇⠝⠛⠛⠙⠃⠁⠀⠀⠀⠀⢀⠐⠈⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣴⠏⠀⠀⠀",
    "⠀⠀⠀⠀⠙⣧⡀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠁⠡⠠⠀⠀⠀⠀⠀⠀⠀⠅⠀⠀⠀⠀⠀⠀⡠⠐⠈⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⣼⠋⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠈⢳⣄⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠁⠡⠠⠀⠀⠀⠈⠄⠀⠀⡀⠄⠂⠁⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢠⡞⠁⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠙⢦⡀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠈⠈⠠⠠⠡⠐⠈⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⡴⠋⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠀⠈⠙⢦⣄⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣠⡴⠋⠁⠀⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠉⠳⣦⣀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⣴⠞⠉⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠙⠻⠦⣄⣀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⣠⡴⠟⠋⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠈⠉⠛⠲⠦⣤⣤⣄⣀⣀⠀⠀⠀⠀⣀⣀⣠⣤⣤⠴⠖⠛⠉⠁⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠈⠉⠉⠉⠉⠉⠉⠉⠉⠁⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀",
)
for row in ART:
    out, cur, buf = [], None, []
    for ch in row:
        c = ord(ch)
        col = None
        if 0x2800 <= c <= 0x28FF and ch != BLANK:
            dots = (c - 0x2800).bit_count()
            col = OUTLINE if dots <= 2 else CHORDS if dots <= 5 else CORE
        if col != cur:
            if buf:
                s = "".join(buf)
                out.append(f"{cur}{s}{RST}" if cur else s)
                buf = []
            cur = col
        buf.append(ch)
    if buf:
        s = "".join(buf)
        out.append(f"{cur}{s}{RST}" if cur else s)
    print("".join(out))
PY
  else
    printf "  Phoson Assistant\n"
  fi
  printf "\n  %sPhoson Assistant%s  ·  %sSelf-hosted installer%s\n" "$C_CORE_B" "$C_RST" "$C_MUTED" "$C_RST"
  printf "%s\n" "$RULE"
}

gen_hex() {
  bytes="$1"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  else
    python3 -c "import secrets; print(secrets.token_hex($bytes))"
  fi
}

gen_fernet_key() {
  if python3 -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())" 2>/dev/null; then
    return 0
  fi
  python3 -c "import base64, secrets; print(base64.urlsafe_b64encode(secrets.token_bytes(32)).decode())"
}

# Read from /dev/tty when piped through `curl ... | sh`.
read_tty() {
  if [ -t 0 ]; then
    IFS= read -r "$1"
  elif [ -r /dev/tty ]; then
    IFS= read -r "$1" < /dev/tty
  else
    fail "Interactive input requires a TTY. Run this script in a terminal."
  fi
}

prompt_value() {
  var_name="$1"
  label="$2"
  default_val="${3:-}"
  reply=""
  if [ -n "$default_val" ]; then
    printf "  %s%s%s %s[%s]%s: " "$C_CORE" "$label" "$C_RST" "$C_MUTED" "$default_val" "$C_RST" >&2
    read_tty reply
    reply="${reply:-$default_val}"
  else
    printf "  %s%s%s: " "$C_CORE" "$label" "$C_RST" >&2
    read_tty reply
  fi
  eval "$var_name=\$reply"
}

prompt_yn() {
  label="$1"
  default_ans="${2:-N}"
  case "$default_ans" in
    [Yy]*) hint="Y/n" ;;
    *)     hint="y/N" ;;
  esac
  printf "  %s%s%s %s[%s]%s: " "$C_CORE" "$label" "$C_RST" "$C_MUTED" "$hint" "$C_RST" >&2
  read_tty reply
  reply="${reply:-$default_ans}"
  case "$reply" in
    [Yy]*) return 0 ;;
    *)     return 1 ;;
  esac
}

# Add or replace one variable of .env, keeping the file's owner and permissions.
set_env() {
  updated="$(grep -v "^$1=" .env || true)"
  printf '%s\n%s=%s\n' "$updated" "$1" "$2" > .env
}

start_host_sandbox() {
  repo_dir="$1"
  secret="$2"
  allow_root="$3"
  sandbox_home="$4"
  sandbox_port="${SANDBOX_PORT:-8765}"
  python_bin="$(command -v python3)"
  run_user="$(id -un)"

  mkdir -p "$sandbox_home"

  step "Starting host sandbox runner"
  # Prefer systemd when available so the runner survives reboots.
  if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
    sudo_prefix=""
    if [ "$(id -u)" -ne 0 ]; then
      if command -v sudo >/dev/null 2>&1; then
        sudo_prefix="sudo"
      fi
    fi

    unit_path="/etc/systemd/system/phoson-sandbox.service"
    env_path="${repo_dir}/.sandbox.env"
    umask 077
    cat > "$env_path" <<EOF
SANDBOX_HOME=${sandbox_home}
SANDBOX_INTERNAL_SECRET=${secret}
SANDBOX_HOST_MODE=true
SANDBOX_BIND_HOST=0.0.0.0
SANDBOX_PORT=${sandbox_port}
SANDBOX_ALLOW_ROOT=${allow_root}
EOF
    chmod 600 "$env_path"

    if [ "$(id -u)" -eq 0 ] || [ -n "$sudo_prefix" ]; then
      $sudo_prefix tee "$unit_path" >/dev/null <<EOF
[Unit]
Description=Phoson Assistant Host Sandbox Runner
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${run_user}
WorkingDirectory=${repo_dir}
EnvironmentFile=${env_path}
ExecStart=${python_bin} ${repo_dir}/sandbox/server.py
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
      $sudo_prefix systemctl daemon-reload
      $sudo_prefix systemctl enable phoson-sandbox.service
      $sudo_prefix systemctl restart phoson-sandbox.service
      ok "Started and enabled phoson-sandbox.service (home: ${sandbox_home})"
      return 0
    fi
    warn "No root/sudo privileges to install systemd unit; falling back to background process."
  fi

  # Fallback: launch in background with nohup and track PID.
  pid_file="${repo_dir}/.sandbox.pid"
  log_file="${repo_dir}/sandbox.log"
  if [ -f "$pid_file" ]; then
    old_pid="$(cat "$pid_file" 2>/dev/null || true)"
    if [ -n "$old_pid" ] && kill -0 "$old_pid" 2>/dev/null; then
      kill "$old_pid" 2>/dev/null || true
      sleep 1
    fi
  fi

  SANDBOX_HOME="$sandbox_home" \
  SANDBOX_INTERNAL_SECRET="$secret" \
  SANDBOX_HOST_MODE=true \
  SANDBOX_BIND_HOST=0.0.0.0 \
  SANDBOX_PORT="$sandbox_port" \
  SANDBOX_ALLOW_ROOT="$allow_root" \
    nohup "$python_bin" "${repo_dir}/sandbox/server.py" >> "$log_file" 2>&1 < /dev/null &
  echo "$!" > "$pid_file"
  sleep 1
  if kill -0 "$(cat "$pid_file")" 2>/dev/null; then
    ok "Started host sandbox runner in background (pid: $(cat "$pid_file"), log: ${log_file})"
  else
    warn "Host sandbox runner exited early. Check ${log_file}."
  fi
}

# ── Main ─────────────────────────────────────────────────────────────────────
print_banner

if [ "${1:-}" = "--banner-only" ]; then
  exit 0
fi

step "Checking prerequisites"
command -v docker >/dev/null 2>&1 || fail "Docker is not installed. Install Docker Engine first."
command -v python3 >/dev/null 2>&1 || fail "python3 is required."

# Use sudo automatically if the current user cannot access the Docker socket directly.
if docker info >/dev/null 2>&1; then
  DOCKER_COMPOSE="docker compose"
elif [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1 && sudo docker info >/dev/null 2>&1; then
  DOCKER_COMPOSE="sudo docker compose"
  warn "Current user lacks Docker socket access; using sudo for docker compose."
else
  fail "Cannot connect to Docker daemon. Add your user to the docker group or run with sudo."
fi
$DOCKER_COMPOSE version >/dev/null 2>&1 || fail "Docker Compose v2 plugin is required."
ok "Docker Engine and Docker Compose v2 found"
ok "python3 found"

# Clone automatically when run via `curl -fsSL https://phoson.lat/assistant | sh` outside a checkout.
if [ ! -f "compose.yaml" ]; then
  if [ -f "${INSTALL_DIR}/compose.yaml" ]; then
    info "Using existing checkout in ./${INSTALL_DIR}"
    cd "$INSTALL_DIR"
    if command -v git >/dev/null 2>&1 && [ -d ".git" ]; then
      if git pull --ff-only >/dev/null 2>&1; then
        ok "Updated checkout to latest main"
      else
        warn "Could not fast-forward ./${INSTALL_DIR}; continuing with existing files."
      fi
    fi
  else
    command -v git >/dev/null 2>&1 || fail "git is required to clone Phoson-Assistant."
    step "Downloading Phoson Assistant"
    info "Cloning ${REPO_URL} into ./${INSTALL_DIR}..."
    git clone --depth 1 "$REPO_URL" "$INSTALL_DIR"
    cd "$INSTALL_DIR"
    ok "Repository cloned to $(pwd)"
  fi
fi

REPO_DIR="$(pwd)"
DEFAULT_SANDBOX_HOME="${HOME}/phoson-home"

WRITE_ENV=1
if [ -f ".env" ]; then
  warn "An existing .env file was found."
  if ! prompt_yn "Overwrite .env with new values?" "N"; then
    info "Keeping existing .env file."
    WRITE_ENV=0
  fi
fi

HOST_SANDBOX=0
IP_MODE=0
PHOSON_DOMAIN=""
PHOSON_SITE_ADDRESS=""
PHOSON_HTTP_PORT="443"
PHOSON_CONTAINER_PORT="443"
SANDBOX_SECRET=""
SANDBOX_ALLOW_ROOT="false"
SANDBOX_HOME_DIR="$DEFAULT_SANDBOX_HOME"
if [ "$WRITE_ENV" -eq 1 ]; then
  step "Configuration"
  if prompt_yn "Do you have a public domain for automatic HTTPS (port 443)?" "Y"; then
    while [ -z "$PHOSON_DOMAIN" ]; do
      prompt_value PHOSON_DOMAIN "Public domain (e.g. assistant.example.com)" ""
      [ -n "$PHOSON_DOMAIN" ] || warn "A domain name is required."
    done
    PHOSON_SITE_ADDRESS="$PHOSON_DOMAIN"
    PHOSON_HTTP_PORT="443"
    PHOSON_CONTAINER_PORT="443"
  else
    IP_MODE=1
    PHOSON_SITE_ADDRESS=":80"
    PHOSON_CONTAINER_PORT="80"
    prompt_value PHOSON_HTTP_PORT "Port to expose on this server (HTTP only)" "8080"
    case "$PHOSON_HTTP_PORT" in
      ''|*[!0-9]*) fail "Port must be a number (e.g. 8080)." ;;
    esac
    warn "IP:PORT mode serves plain HTTP (no TLS). Avoid exposing credentials on untrusted networks."
  fi

  if prompt_yn "Run the agent directly on this host instead of the sandbox container?" "N"; then
    HOST_SANDBOX=1
    SANDBOX_URL="http://host.docker.internal:8765"
    prompt_value SANDBOX_HOME_DIR "Host directory for agent workspace" "$DEFAULT_SANDBOX_HOME"
    warn "Host mode lets the agent run commands on this machine."
  else
    SANDBOX_URL="http://sandbox:8765"
  fi

  if prompt_yn "Allow root execution inside the sandbox (always asks approval)?" "N"; then
    SANDBOX_ALLOW_ROOT="true"
  fi

  step "Generating secrets & writing .env"
  # Reuse existing POSTGRES_PASSWORD when overwriting .env so an already-initialized
  # postgres_data volume keeps accepting connections.
  EXISTING_PG_PASSWORD=""
  if [ -f ".env" ]; then
    EXISTING_PG_PASSWORD="$(grep -E '^POSTGRES_PASSWORD=' .env | head -n1 | cut -d= -f2- || true)"
  fi
  if [ -n "$EXISTING_PG_PASSWORD" ]; then
    POSTGRES_PASSWORD="$EXISTING_PG_PASSWORD"
    info "Preserved existing POSTGRES_PASSWORD so the database volume stays accessible."
  else
    POSTGRES_PASSWORD="$(gen_hex 24)"
  fi
  PHOSON_CREDENTIAL_KEY="$(gen_fernet_key)"
  SANDBOX_SECRET="$(gen_hex 32)"

  umask 077
  cat > .env <<EOF
# Generated by install.sh
PHOSON_DOMAIN=${PHOSON_DOMAIN}
PHOSON_SITE_ADDRESS=${PHOSON_SITE_ADDRESS}
PHOSON_HTTP_PORT=${PHOSON_HTTP_PORT}
PHOSON_CONTAINER_PORT=${PHOSON_CONTAINER_PORT}
POSTGRES_USER=phoson
POSTGRES_DB=phoson
POSTGRES_PASSWORD=${POSTGRES_PASSWORD}
PHOSON_CREDENTIAL_KEY=${PHOSON_CREDENTIAL_KEY}
SANDBOX_ENABLED=true
SANDBOX_URL=${SANDBOX_URL}
SANDBOX_SECRET=${SANDBOX_SECRET}
SANDBOX_ALLOW_ROOT=${SANDBOX_ALLOW_ROOT}
SANDBOX_OFFLINE=false
PHOSON_AGENT_MAX_ITERATIONS=0
PHOSON_AGENT_RUN_TIMEOUT=3600
EOF
  chmod 600 .env
  ok "Wrote .env (permissions 600)"
else
  PHOSON_DOMAIN="$(grep -E '^PHOSON_DOMAIN=' .env | head -n1 | cut -d= -f2- || true)"
  PHOSON_SITE_ADDRESS="$(grep -E '^PHOSON_SITE_ADDRESS=' .env | head -n1 | cut -d= -f2- || true)"
  PHOSON_HTTP_PORT="$(grep -E '^PHOSON_HTTP_PORT=' .env | head -n1 | cut -d= -f2- || true)"
  PHOSON_HTTP_PORT="${PHOSON_HTTP_PORT:-443}"
  [ "$PHOSON_SITE_ADDRESS" = ":80" ] && IP_MODE=1
  SANDBOX_URL="$(grep -E '^SANDBOX_URL=' .env | head -n1 | cut -d= -f2- || true)"
  SANDBOX_SECRET="$(grep -E '^SANDBOX_SECRET=' .env | head -n1 | cut -d= -f2- || true)"
  SANDBOX_ALLOW_ROOT="$(grep -E '^SANDBOX_ALLOW_ROOT=' .env | head -n1 | cut -d= -f2- || true)"
  SANDBOX_ALLOW_ROOT="${SANDBOX_ALLOW_ROOT:-false}"
  case "${SANDBOX_URL%%#*}" in
    *host.docker.internal*) HOST_SANDBOX=1 ;;
  esac
fi

if [ "$HOST_SANDBOX" -eq 1 ]; then
  [ -n "$SANDBOX_SECRET" ] || fail "SANDBOX_SECRET is missing in .env; cannot start host sandbox runner."
  start_host_sandbox "$REPO_DIR" "$SANDBOX_SECRET" "$SANDBOX_ALLOW_ROOT" "$SANDBOX_HOME_DIR"
fi

# A server behind no domain usually cannot be reached by GitHub. Asked once.
if [ "$IP_MODE" -eq 1 ] && ! grep -q '^COMPOSE_PROFILES=' .env; then
  info "Without a public address, GitHub cannot send events to this server."
  info "A free Cloudflare Quick Tunnel can forward only the webhooks to it (no account needed;"
  info "meant by Cloudflare for testing, with no uptime guarantee)."
  if prompt_yn "Receive GitHub events through a tunnel?" "N"; then
    set_env COMPOSE_PROFILES tunnel
  else
    set_env COMPOSE_PROFILES ""
  fi
fi

# The updater needs to know where the checkout is and which release it runs.
set_env PHOSON_DIR "$REPO_DIR"
set_env PHOSON_VERSION "$(sed -n 's/^version = "\(.*\)"/\1/p' backend/pyproject.toml | head -n1)"

step "Starting Phoson Assistant"
SERVICES=""
if [ "$HOST_SANDBOX" -eq 1 ]; then
  SERVICES="proxy migrate server worker telegram web db mcp-runner updater"
  if grep -q '^COMPOSE_PROFILES=.*tunnel' .env; then
    SERVICES="$SERVICES tunnel"
  fi
fi
# Published images when this version has them; otherwise build from the checkout.
# shellcheck disable=SC2086
if $DOCKER_COMPOSE pull $SERVICES; then
  $DOCKER_COMPOSE up -d --no-build $SERVICES
else
  info "No published images for this version; building them here."
  $DOCKER_COMPOSE up -d --build $SERVICES
fi
if [ "$HOST_SANDBOX" -eq 1 ]; then
  $DOCKER_COMPOSE stop sandbox >/dev/null 2>&1 || true
fi
ok "Stack started (migrations ran automatically)"

step "Issuing one-time setup code"
SETUP_CODE=""
i=0
while [ "$i" -lt 15 ]; do
  if SETUP_CODE="$($DOCKER_COMPOSE exec -T server python -m backend.cli --raw 2>/dev/null)"; then
    break
  fi
  i=$((i + 1))
  sleep 2
done

printf "\n%s\n" "$RULE"
if [ -n "$SETUP_CODE" ]; then
  printf "  %s✓%s %sOne-time setup code%s\n\n" "$C_OK" "$C_RST" "$C_CHORDS_B" "$C_RST"
  printf "    %s%s%s\n\n" "$C_CORE_B" "$SETUP_CODE" "$C_RST"
else
  warn "Could not issue a setup code automatically (setup may already be completed)."
  info "Run manually: ${DOCKER_COMPOSE} exec server python -m backend.cli"
fi

if [ "$IP_MODE" -eq 1 ]; then
  info "Open http://<server-ip>:${PHOSON_HTTP_PORT} to finish initial setup."
elif [ -n "$PHOSON_DOMAIN" ]; then
  info "Open https://${PHOSON_DOMAIN} to finish initial setup."
fi

if [ "$HOST_SANDBOX" -eq 1 ]; then
  printf "\n"
  info "Host-sandbox mode is active (restrict port ${SANDBOX_PORT:-8765} to localhost/Docker bridge in your firewall)."
fi

printf "%s\n\n" "$RULE"
