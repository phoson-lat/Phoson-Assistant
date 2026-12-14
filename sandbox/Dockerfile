FROM python:3.12-slim
RUN useradd --create-home --uid 10001 sandbox
WORKDIR /app
COPY server.py /app/server.py
USER 10001:10001
ENV HOME=/home/sandbox SANDBOX_HOME=/home/sandbox PYTHONDONTWRITEBYTECODE=1
EXPOSE 8765
CMD ["python", "/app/server.py"]
