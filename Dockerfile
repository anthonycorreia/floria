# Floria : serveur Python sans dépendance externe
FROM python:3.13-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

# Utilisateur sans privilèges ; /app/data appartient à cet utilisateur
RUN useradd --create-home --uid 1000 floria \
 && mkdir -p /app/data \
 && chown floria:floria /app/data

WORKDIR /app
COPY --chown=floria:floria server.py ./
COPY --chown=floria:floria web ./web

USER floria
VOLUME ["/app/data"]
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python3 -c "import os,urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\",\"8000\")}/api/status', timeout=4)"

CMD ["python3", "server.py"]
