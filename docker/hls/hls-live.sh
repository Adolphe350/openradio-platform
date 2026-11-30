#!/bin/sh
# OpenRadio HLS packager — one ffmpeg per live Icecast mount.
#
# Polls Icecast's status JSON and keeps an HLS packager running for every mount
# that is on air, so every station (not just one hard-coded station) gets a
# playable /hls/<slug>/index.m3u8. The slug matches getPublicHlsStreamUrl():
# the mount path without the leading "/" and without a trailing ".mp3".
set -u

ICECAST_BASE="${HLS_ICECAST_BASE:-http://icecast:8000}"
STATUS_URL="${ICECAST_BASE}/status-json.xsl"
HLS_ROOT="${HLS_ROOT:-/hls}"
STATE_DIR="/tmp/hls-packagers"
POLL_SECONDS="${HLS_POLL_SECONDS:-5}"

log() {
  printf '%s %s\n' "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "$*"
}

rm -rf "$STATE_DIR"
mkdir -p "$STATE_DIR" "$HLS_ROOT"

is_alive() {
  [ -n "${1:-}" ] && kill -0 "$1" 2>/dev/null
}

slug_for_mount() {
  printf '%s' "$1" | sed -E 's#^/+##; s#\.[mM][pP]3$##; s#[^A-Za-z0-9._-]#_#g'
}

start_packager() {
  mount="$1"
  slug="$2"
  out="${HLS_ROOT}/${slug}"
  mkdir -p "$out"
  # never serve stale segments from a previous run
  rm -f "$out/index.m3u8" "$out"/segment_*.ts 2>/dev/null || true
  log "Starting HLS packaging ${ICECAST_BASE}${mount} -> ${out}/index.m3u8"
  ffmpeg -hide_banner -nostdin -loglevel warning \
    -reconnect 1 -reconnect_streamed 1 -reconnect_on_network_error 1 -reconnect_delay_max 5 \
    -i "${ICECAST_BASE}${mount}" \
    -vn -c:a aac -b:a 128k -ac 2 -ar 44100 \
    -f hls -hls_time 4 -hls_list_size 6 \
    -hls_flags delete_segments+independent_segments+temp_file \
    -hls_delete_threshold 2 -hls_allow_cache 0 \
    -hls_segment_filename "${out}/segment_%06d.ts" \
    "${out}/index.m3u8" &
  echo "$!" > "$STATE_DIR/$slug.pid"
}

stop_packager() {
  slug="$1"
  pid="$(cat "$STATE_DIR/$slug.pid" 2>/dev/null || true)"
  if is_alive "$pid"; then
    log "Mount for ${slug} is off air — stopping its packager"
    kill "$pid" 2>/dev/null || true
  fi
  rm -f "$STATE_DIR/$slug.pid"
}

shutdown_all() {
  for f in "$STATE_DIR"/*.pid "$STATE_DIR"/restream/*.pid; do
    [ -f "$f" ] && kill "$(cat "$f")" 2>/dev/null || true
  done
  exit 0
}
trap shutdown_all INT TERM

# ── Restream (TikTok / YouTube / Facebook Live) ────────────────────────────
# The app writes /restream/<stationId>.conf (MOUNT=/x.mp3, URL=rtmp://...)
# when a creator turns on "Also stream to TikTok". Those platforms need video,
# so we send a vertical 720x1280 picture with a moving sound wave + the audio.
RESTREAM_DIR="${RESTREAM_DIR:-/restream}"
RS_STATE="${STATE_DIR}/restream"
mkdir -p "$RS_STATE"

conf_value() {
  # KEY=value lines; read literally (never sourced — values come from users)
  sed -n "s/^$2=//p" "$1" | head -n 1
}

start_restream() {
  id="$1"; mount="$2"; url="$3"
  log "Restream ${id}: ${mount} -> $(printf '%s' "$url" | sed -E 's#(rtmps?://[^/]+/).*#\1***#')"
  ffmpeg -hide_banner -nostdin -loglevel error \
    -reconnect 1 -reconnect_streamed 1 -reconnect_on_network_error 1 -reconnect_delay_max 5 \
    -i "${ICECAST_BASE}${mount}" \
    -filter_complex "color=c=0x14161c:s=720x1280:r=15[bg];[0:a]showwaves=s=720x420:mode=cline:rate=15:colors=0xff4d4d,format=yuva420p[w];[bg][w]overlay=0:430:shortest=1,format=yuv420p[v]" \
    -map "[v]" -map 0:a \
    -c:v libx264 -preset veryfast -tune zerolatency -b:v 1000k -maxrate 1000k -bufsize 2000k -g 30 -keyint_min 30 \
    -c:a aac -b:a 128k -ar 44100 -ac 2 \
    -f flv "$url" &
  echo "$!" > "$RS_STATE/$id.pid"
}

stop_restream() {
  id="$1"
  pid="$(cat "$RS_STATE/$id.pid" 2>/dev/null || true)"
  if is_alive "$pid"; then
    log "Restream ${id}: stopping"
    kill "$pid" 2>/dev/null || true
  fi
  rm -f "$RS_STATE/$id.pid" "$RS_STATE/$id.sum"
}

supervise_restreams() {
  for conf in "$RESTREAM_DIR"/*.conf; do
    [ -f "$conf" ] || continue
    id="$(basename "$conf" .conf)"
    mount="$(conf_value "$conf" MOUNT)"
    url="$(conf_value "$conf" URL)"
    slug="$(slug_for_mount "$mount")"
    sum="$(cksum < "$conf")"
    pid="$(cat "$RS_STATE/$id.pid" 2>/dev/null || true)"
    if [ -z "$url" ] || ! grep -qx "$slug" "$STATE_DIR/active"; then
      stop_restream "$id"          # station off air or no target
    elif ! is_alive "$pid"; then
      # back off 30s after a failed attempt (wrong/expired key) instead of
      # hammering the platform every poll
      last="$(cat "$RS_STATE/$id.started" 2>/dev/null || echo 0)"
      now="$(date +%s)"
      if [ $((now - last)) -ge 30 ]; then
        start_restream "$id" "$mount" "$url"
        echo "$now" > "$RS_STATE/$id.started"
        echo "$sum" > "$RS_STATE/$id.sum"
      fi
    elif [ "$sum" != "$(cat "$RS_STATE/$id.sum" 2>/dev/null)" ]; then
      stop_restream "$id"
      start_restream "$id" "$mount" "$url"
      echo "$sum" > "$RS_STATE/$id.sum"
    fi
  done
  for pid_file in "$RS_STATE"/*.pid; do
    [ -f "$pid_file" ] || continue
    id="$(basename "$pid_file" .pid)"
    [ -f "$RESTREAM_DIR/$id.conf" ] || stop_restream "$id"
  done
}

log "HLS packager supervisor watching ${STATUS_URL}"
while :; do
  status="$(wget -qO- -T 5 "$STATUS_URL" 2>/dev/null || true)"
  # Only act on a successful status read, otherwise an Icecast hiccup would
  # stop every packager.
  if [ -n "$status" ]; then
    mounts="$(printf '%s' "$status" \
      | grep -o '"listenurl":"[^"]*"' \
      | sed -E 's#^"listenurl":"https?://[^/]*##; s#"$##')"

    : > "$STATE_DIR/active"
    for mount in $mounts; do
      slug="$(slug_for_mount "$mount")"
      [ -n "$slug" ] || continue
      echo "$slug" >> "$STATE_DIR/active"
      pid="$(cat "$STATE_DIR/$slug.pid" 2>/dev/null || true)"
      if ! is_alive "$pid"; then
        start_packager "$mount" "$slug"
      fi
    done

    for pid_file in "$STATE_DIR"/*.pid; do
      [ -f "$pid_file" ] || continue
      slug="$(basename "$pid_file" .pid)"
      grep -qx "$slug" "$STATE_DIR/active" || stop_packager "$slug"
    done

    supervise_restreams
  fi
  sleep "$POLL_SECONDS"
done
