# syntax=docker/dockerfile:1
# Object detector sidecar (ADR-0016). CPU only, one thread; the compose
# file caps its CPU and memory.

# 1. Export YOLO26n to ONNX at 640x352 (the substream's 16:9, no padding). Ultralytics + PyTorch exist only in this stage;
#    the weights are AGPL-3.0 (ADR-0016) and are never committed.
# Python packages come from requirements*.txt (made from the .in files),
# every file pinned by hash (--require-hashes): a changed or swapped wheel
# on either index fails the build.
FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016 AS export
COPY requirements-export.txt /tmp/
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends libgl1 libglib2.0-0 libxcb1 >/dev/null \
 && pip install --no-cache-dir --root-user-action ignore --require-hashes --no-deps \
      --extra-index-url https://download.pytorch.org/whl/cpu -r /tmp/requirements-export.txt
ADD --checksum=sha256:9b09cc8bf347f0fc8a5f7657480587f25db09b34bf33b0652110fb03a8ad4fef \
    https://github.com/ultralytics/assets/releases/download/v8.4.0/yolo26n.pt /export/yolo26n.pt
RUN cd /export && YOLO_OFFLINE=1 python -c "from ultralytics import YOLO; YOLO('yolo26n.pt').export(format='onnx', imgsz=[352, 640], opset=17, simplify=True, dynamic=False)" \
 && python -c "import onnxruntime as o; s = o.InferenceSession('/export/yolo26n.onnx'); assert s.get_outputs()[0].shape == [1, 84, 4620], s.get_outputs()[0].shape"

# 2. Runtime: ONNX Runtime + PyAV (bundled FFmpeg for RTSP/HEVC) + numpy.
FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 OMP_NUM_THREADS=1
# Debian security fixes published after the pinned base image.
RUN apt-get update -qq && apt-get upgrade -y -qq >/dev/null && rm -rf /var/lib/apt/lists/*
# sympy/mpmath are only used by onnxruntime's optional tooling, not inference.
COPY requirements.txt /tmp/
RUN pip install --no-cache-dir --root-user-action ignore --require-hashes --no-deps -r /tmp/requirements.txt \
 && rm /tmp/requirements.txt \
 && pip uninstall -y -q --root-user-action ignore sympy mpmath \
 && find /usr/local/lib/python3.12 -name tests -type d -prune -exec rm -rf {} + \
 && python -c "import onnxruntime, av, numpy"
COPY --from=export /export/yolo26n.onnx /opt/detector/model.onnx
COPY detector.py test_detector.py /opt/detector/
RUN chmod 0644 /opt/detector/* && cd /opt/detector && python -m unittest -q test_detector && rm test_detector.py
USER 1000:1000
CMD ["python", "/opt/detector/detector.py"]
