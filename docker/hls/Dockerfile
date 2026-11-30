FROM jrottenberg/ffmpeg:6.1-alpine
COPY docker/hls/hls-live.sh /usr/local/bin/hls-live.sh
RUN chmod +x /usr/local/bin/hls-live.sh
ENTRYPOINT ["/bin/sh", "/usr/local/bin/hls-live.sh"]
CMD []
