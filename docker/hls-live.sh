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
  for f in "$STATE_DIR"/*.pid; do
    [ -f "$f" ] && kill "$(cat "$f")" 2>/dev/null || true
  done
  exit 0
}
trap shutdown_all INT TERM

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
  fi
  sleep "$POLL_SECONDS"
done
