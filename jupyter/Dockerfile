FROM python:3.12-slim
RUN pip install --no-cache-dir \
      jupyterlab==4.4.10 \
      psutil==6.1.1 \
      numpy==2.2.3 \
    && pip install --no-cache-dir \
      --index-url https://download.pytorch.org/whl/cpu \
      torch==2.6.0+cpu \
    && useradd -m -u 1000 estudiante
WORKDIR /home/estudiante/cuadernos
COPY --chown=estudiante:estudiante recursos.ipynb training_ai_model.ipynb ./
RUN chown estudiante:estudiante /home/estudiante/cuadernos
USER estudiante
EXPOSE 8888
CMD ["jupyter","lab","--ip=0.0.0.0","--port=8888","--no-browser"]
