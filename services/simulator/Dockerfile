FROM nvidia/cuda:12.6.3-runtime-ubuntu22.04
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HOME=/home/qrouter
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements-gpu.txt .
RUN python3 -m pip install --no-cache-dir -r requirements-gpu.txt
COPY app.py source_guard.py ./
RUN useradd --create-home --uid 10001 qrouter \
    && mkdir -p /var/lib/qrouter \
    && chown -R qrouter:qrouter /app /var/lib/qrouter
USER qrouter
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/health')"
CMD ["python3", "-m", "uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8080"]
