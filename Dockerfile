# One-command run: the app plus a virtual display, so its browser (login, recording, Claude exploring)
# can be watched and used from the web page through noVNC.
FROM node:24-bookworm

RUN apt-get update \
 && apt-get install -y --no-install-recommends xvfb x11vnc novnc websockify fluxbox \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY package.json package-lock.json ./
RUN npm ci
RUN npx playwright install --with-deps chromium && chmod -R a+rx /ms-playwright
COPY . .
RUN npm run build

# BIND_HOST=0.0.0.0 inside the container only: compose publishes the ports on the host's 127.0.0.1.
ENV BIND_HOST=0.0.0.0 \
    DISPLAY=:99 \
    HOME=/tmp \
    VIEWER_URL="http://127.0.0.1:6080/vnc.html?autoconnect=1&resize=scale"
EXPOSE 5174 6080
ENTRYPOINT ["/app/docker/entrypoint.sh"]
