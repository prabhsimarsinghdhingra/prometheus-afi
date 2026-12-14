FROM python:3.12-slim
WORKDIR /app
COPY python/requirements.txt python/requirements.txt
RUN pip install --no-cache-dir -r python/requirements.txt
COPY python python
COPY deployments deployments
ENV PYTHONPATH=/app/python PYTHONUNBUFFERED=1
# usage: docker run --env-file .env -v $PWD/config.json:/app/config.json prometheus keeper --chain sepolia
ENTRYPOINT ["python", "-m", "prometheus.cli"]
CMD ["--help"]
