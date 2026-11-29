ARG BASE_IMAGE=docker.m.daocloud.io/library/python:3.11-slim
FROM ${BASE_IMAGE}

WORKDIR /app
COPY bank_server.py /app/bank_server.py

ENV BANK_DB=/data/bank.db \
    BANK_PORT=8799 \
    PYTHONUNBUFFERED=1

EXPOSE 8799

CMD ["python", "-u", "bank_server.py"]
