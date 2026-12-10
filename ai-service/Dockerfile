FROM python:3.12-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libglib2.0-0 && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
# For YOLO inference build with: --build-arg ML=1  (installs requirements-ml.txt: torch + ultralytics)
ARG ML=0
COPY requirements-ml.txt .
RUN if [ "$ML" = "1" ]; then pip install --no-cache-dir -r requirements-ml.txt; fi
COPY app ./app
COPY evaluate.py .
RUN useradd -m svc && chown -R svc /app
USER svc
EXPOSE 8000
CMD ["uvicorn", "app.main:app_factory", "--factory", "--host", "0.0.0.0", "--port", "8000"]
