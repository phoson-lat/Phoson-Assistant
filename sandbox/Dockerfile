FROM python:3.12-slim

RUN useradd --create-home --uid 10001 phos

WORKDIR /app

COPY server.py /app/server.py

USER 10001:10001

ENV HOME=/home/phos SANDBOX_HOME=/home/phos PYTHONDONTWRITEBYTECODE=1

EXPOSE 8765

CMD ["python", "/app/server.py"]
