FROM python:3.12-slim

# Tooling for agent work with code, data, images and video. fd-find installs as `fdfind`.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates curl fd-find ffmpeg file git imagemagick jq less procps ripgrep \
        sqlite3 tree unzip xz-utils zip \
    && rm -rf /var/lib/apt/lists/*

# The agent's Python data stack: it has no internet to install anything later.
COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --root-user-action=ignore -r /tmp/requirements.txt && rm /tmp/requirements.txt

RUN useradd --create-home --uid 10001 phos && chmod 755 /home/phos

WORKDIR /app
COPY server.py /app/server.py

# Unprivileged by default. Root execution needs the container started as root
# (user: "0:0") and SANDBOX_ALLOW_ROOT=true; see sandbox/README.md.
USER 10001:10001
ENV HOME=/home/phos SANDBOX_HOME=/home/phos SANDBOX_ALLOW_ROOT=false PYTHONDONTWRITEBYTECODE=1
EXPOSE 8765
CMD ["python", "/app/server.py"]
