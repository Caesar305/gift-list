FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 DB_PATH=/data/gifts.db
WORKDIR /srv
RUN apt-get update && apt-get install -y --no-install-recommends curl && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app/ app/
RUN useradd -r -u 10001 gifts && mkdir -p /data && chown gifts /data
USER gifts
VOLUME ["/data"]
EXPOSE 8000
CMD ["hypercorn", "app.app:app", "--bind", "0.0.0.0:8000", "--workers", "1", "--access-logfile", "-"]
