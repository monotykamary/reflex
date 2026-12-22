# reflex.farm: static website, Sparkle appcast, and first-party TestFlight waitlist API.
# Built by Railway from the repo root (RAILWAY_DOCKERFILE_PATH=deploy/site.Dockerfile).
FROM caddy:2.8.4-alpine

RUN apk add --no-cache nodejs && mkdir -p /app /data

COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY deploy/waitlist-server.mjs /app/waitlist-server.mjs
COPY deploy/start-site.sh /app/start-site.sh
RUN chmod +x /app/start-site.sh

COPY site/ /srv/
# The launch film plays live on the site: its page and its clock, no video file.
COPY film/launch.html film/grid.js /srv/film/

ENV WAITLIST_DATA_DIR=/data
ENV WAITLIST_HOST=127.0.0.1
ENV WAITLIST_PORT=8787

CMD ["/app/start-site.sh"]
