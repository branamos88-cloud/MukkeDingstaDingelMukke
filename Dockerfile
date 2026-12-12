# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS browser
WORKDIR /build
COPY package*.json ./
COPY scripts/vendor.mjs scripts/
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm run build

FROM python:3.11-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg libsndfile1 fonts-dejavu-core git \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -m -u 1000 user && mkdir /app && chown user:user /app
USER user
ENV PATH="/home/user/.local/bin:$PATH" PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    HF_HUB_DISABLE_TELEMETRY=1 STUDIO_DATA_DIR=/home/user/studio-data
WORKDIR /app
COPY --chown=user:user requirements*.txt ./
ARG INSTALL_AUDIO=false
RUN pip install --no-cache-dir --user -r requirements.txt && \
    if [ "$INSTALL_AUDIO" = true ]; then pip install --no-cache-dir --user -r requirements-audio.txt; fi
COPY --chown=user:user backend/ backend/
COPY --chown=user:user frontend/ frontend/
COPY --from=browser --chown=user:user /build/frontend/vendor/ frontend/vendor/
COPY --chown=user:user verify_e2e.py ./
RUN python verify_e2e.py
EXPOSE 7860
CMD ["uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "7860", "--workers", "1"]
