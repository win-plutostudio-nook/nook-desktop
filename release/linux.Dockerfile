FROM rust:1-bookworm AS build
ENV NOOK_LOCAL_LINUX=1 CARGO_BUILD_JOBS=3
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=3 update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      libwebkit2gtk-4.1-dev libayatana-appindicator3-dev libxdo-dev librsvg2-dev patchelf rpm python3-venv libpython3.11 libpulse0
WORKDIR /work
COPY . .
RUN bash release/build-unix.sh

FROM scratch
COPY --from=build /work/artifacts/ /
