FROM python:3.12-slim

# Tooling for agent work with code, data, images and video. fd-find installs as `fdfind`.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates curl fd-find ffmpeg file git imagemagick jq less procps ripgrep \
        sqlite3 tree unzip xz-utils zip \
    && rm -rf /var/lib/apt/lists/*

# The agent's Python data stack, available even when the sandbox runs offline.
COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --root-user-action=ignore -r /tmp/requirements.txt && rm /tmp/requirements.txt

# Headless Chromium and the system libraries and fonts it needs.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN playwright install --with-deps --only-shell chromium \
    && rm -rf /var/lib/apt/lists/*

RUN useradd --create-home --uid 10001 phos && chmod 755 /home/phos

WORKDIR /app
COPY server.py browser.py /app/

# Unprivileged by default. Root execution needs the container started as root
# (user: "0:0") and SANDBOX_ALLOW_ROOT=true; see sandbox/README.md.
USER 10001:10001
ENV HOME=/home/phos SANDBOX_HOME=/home/phos SANDBOX_ALLOW_ROOT=false PYTHONDONTWRITEBYTECODE=1
EXPOSE 8765
CMD ["python", "/app/server.py"]
