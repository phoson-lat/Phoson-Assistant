#!/usr/bin/env bash
# Interactive installer for Phoson Assistant (Docker Compose + Caddy TLS on port 443).
set -euo pipefail

# ── Palette (matches Phoson-Web/frontend/lib/pieces/phoson.ts) ───────────────
USE_COLOR=0
if [[ -z "${NO_COLOR:-}" ]]; then
  if [[ -n "${FORCE_COLOR:-}" ]] || [[ -t 1 ]]; then
    USE_COLOR=1
  fi
fi

if [[ "$USE_COLOR" -eq 1 ]]; then
  C_OUTLINE=$'\033[38;2;138;118;201m'   # #8a76c9
  C_CHORDS=$'\033[38;2;168;146;230m'    # #a892e6
  C_CORE=$'\033[38;2;212;198;247m'      # #d4c6f7
  C_CORE_B=$'\033[1;38;2;212;198;247m'
  C_CHORDS_B=$'\033[1;38;2;168;146;230m'
  C_MUTED=$'\033[38;2;154;144;184m'     # #9a90b8
  C_OK=$'\033[1;38;2;74;222;128m'       # #4ade80
  C_WARN=$'\033[1;38;2;251;191;36m'     # #fbbf24
  C_ERR=$'\033[1;38;2;248;113;113m'     # #f87171
  C_RST=$'\033[0m'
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
  if [[ "$USE_COLOR" -eq 1 ]]; then
    python3 - <<'PY' || return 0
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
  local bytes="$1"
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

prompt_value() {
  local var_name="$1" label="$2" default_val="${3:-}" reply=""
  if [[ -n "$default_val" ]]; then
    read -r -p "  ${C_CORE}${label}${C_RST} ${C_MUTED}[${default_val}]${C_RST}: " reply
    reply="${reply:-$default_val}"
  else
    read -r -p "  ${C_CORE}${label}${C_RST}: " reply
  fi
  printf -v "$var_name" "%s" "$reply"
}

prompt_yn() {
  local label="$1" default_ans="${2:-N}" hint="y/N" reply=""
  [[ "$default_ans" =~ ^[Yy]$ ]] && hint="Y/n"
  read -r -p "  ${C_CORE}${label}${C_RST} ${C_MUTED}[${hint}]${C_RST}: " reply
  reply="${reply:-$default_ans}"
  [[ "$reply" =~ ^[Yy]$ ]]
}

# ── Main ─────────────────────────────────────────────────────────────────────
print_banner

if [[ "${1:-}" == "--banner-only" ]]; then
  exit 0
fi

step "Checking prerequisites"
command -v docker >/dev/null 2>&1 || fail "Docker is not installed. Install Docker Engine first."
docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 plugin is required."
command -v python3 >/dev/null 2>&1 || fail "python3 is required."
ok "Docker Engine and Docker Compose v2 found"
ok "python3 found"

[[ -f "compose.yaml" ]] || fail "Run this script from the Phoson-Assistant repository root."

WRITE_ENV=1
if [[ -f ".env" ]]; then
  warn "An existing .env file was found."
  if ! prompt_yn "Overwrite .env with new values?" "N"; then
    info "Keeping existing .env file."
    WRITE_ENV=0
  fi
fi

HOST_SANDBOX=0
PHOSON_DOMAIN=""
if [[ "$WRITE_ENV" -eq 1 ]]; then
  step "Configuration"
  while [[ -z "$PHOSON_DOMAIN" ]]; do
    prompt_value PHOSON_DOMAIN "Public domain (for automatic TLS on port 443)" ""
    [[ -n "$PHOSON_DOMAIN" ]] || warn "A domain name is required (e.g. assistant.example.com)."
  done

  if prompt_yn "Run the agent directly on this host instead of the sandbox container?" "N"; then
    HOST_SANDBOX=1
    SANDBOX_URL="http://host.docker.internal:8765"
    warn "Host mode lets the agent run commands on this machine."
  else
    SANDBOX_URL="http://sandbox:8765"
  fi

  SANDBOX_ALLOW_ROOT="false"
  if prompt_yn "Allow root execution inside the sandbox (always asks approval)?" "N"; then
    SANDBOX_ALLOW_ROOT="true"
  fi

  step "Generating secrets & writing .env"
  POSTGRES_PASSWORD="$(gen_hex 24)"
  PHOSON_CREDENTIAL_KEY="$(gen_fernet_key)"
  SANDBOX_SECRET="$(gen_hex 32)"

  umask 077
  cat > .env <<EOF
# Generated by install.sh
PHOSON_DOMAIN=${PHOSON_DOMAIN}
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
  # Read domain and sandbox URL from existing .env for final instructions.
  PHOSON_DOMAIN="$(grep -E '^PHOSON_DOMAIN=' .env | head -n1 | cut -d= -f2- || true)"
  SANDBOX_URL="$(grep -E '^SANDBOX_URL=' .env | head -n1 | cut -d= -f2- || true)"
  [[ "$SANDBOX_URL" == *"host.docker.internal"* ]] && HOST_SANDBOX=1
fi

step "Starting Phoson Assistant"
if [[ "$HOST_SANDBOX" -eq 1 ]]; then
  docker compose up -d --build proxy migrate server worker web db
  docker compose stop sandbox >/dev/null 2>&1 || true
else
  docker compose up -d --build
fi
ok "Stack started (migrations ran automatically)"

step "Issuing one-time setup code"
SETUP_CODE=""
for _ in $(seq 1 15); do
  if SETUP_CODE="$(docker compose exec -T server python -m backend.cli --raw 2>/dev/null)"; then
    break
  fi
  sleep 2
done

printf "\n%s\n" "$RULE"
if [[ -n "$SETUP_CODE" ]]; then
  printf "  %s✓%s %sOne-time setup code%s\n\n" "$C_OK" "$C_RST" "$C_CHORDS_B" "$C_RST"
  printf "    %s%s%s\n\n" "$C_CORE_B" "$SETUP_CODE" "$C_RST"
else
  warn "Could not issue a setup code automatically (setup may already be completed)."
  info "Run manually: docker compose exec server python -m backend.cli"
fi

if [[ -n "$PHOSON_DOMAIN" ]]; then
  info "Open https://${PHOSON_DOMAIN} to finish initial setup."
fi

if [[ "$HOST_SANDBOX" -eq 1 ]]; then
  printf "\n"
  warn "Host-sandbox mode is enabled. Start the host runner with:"
  info "  SANDBOX_HOME=/path/to/agent-home SANDBOX_INTERNAL_SECRET=<SANDBOX_SECRET from .env> \\"
  info "    SANDBOX_HOST_MODE=true SANDBOX_BIND_HOST=0.0.0.0 SANDBOX_PORT=8765 \\"
  info "    python3 sandbox/server.py"
fi

printf "%s\n\n" "$RULE"
