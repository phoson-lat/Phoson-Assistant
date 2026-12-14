FROM python:3.12-slim

# Essential tooling for agent work with files, data, images and video.
# Installed at build time; note fd-find installs the binary as `fdfind`.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        fd-find \
        ffmpeg \
        file \
        git \
        imagemagick \
        jq \
        less \
        procps \
        ripgrep \
        sqlite3 \
        tree \
        unzip \
        xz-utils \
        zip \
    && rm -rf /var/lib/apt/lists/*

RUN useradd --create-home --uid 10001 phos && chmod 755 /home/phos

WORKDIR /app

COPY server.py /app/server.py

# The server starts as root only so it can drop privileges to phos (uid 10001)
# per command. Executing as root additionally requires the runtime opt-in
# SANDBOX_ALLOW_ROOT=true (see server.py).
USER root

ENV HOME=/home/phos SANDBOX_HOME=/home/phos SANDBOX_ALLOW_ROOT=false PYTHONDONTWRITEBYTECODE=1

EXPOSE 8765

CMD ["python", "/app/server.py"]
